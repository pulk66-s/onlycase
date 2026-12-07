//! New sign-in alerts (`src/server/login-alerts.ts` and `src/server/device.ts`, flag `loginAlerts`): after a successful
//! interactive sign-in (password, Google, or the two-factor code step that completes either), an email when the device
//! hasn't signed in to this account in the last 90 days.
//!
//! A device is the browser family, the operating system (from the User-Agent, without versions) and the network: an IPv6
//! address counts as its /64 (what an ISP hands each subscriber), an IPv4 address as its /24 (home boxes and mobile networks
//! renumber often; a whole address would email the member for nothing). Nothing new is stored: the devices seen are those
//! of the connection log's successful password, google and register rows. No email for the first sign-in after sign-up (no
//! earlier successful password or Google sign-in), for a known device, more than once per account per hour (the rate
//! limiter, key `login-alert:<userId>`, counted only when an email is due), or for an erased account. The check runs after
//! the answer ([`alert_if_new_device`] with `in_background`); while the flag is off, only the flag is read.

use chrono::NaiveDateTime;
use mail::mails::{login_alert, LoginAlertInfo};
use platform::background::in_background;
use platform::i18n::as_locale;
use platform::ratelimit::{ip_bucket, rate_limit};
use platform::{AppState, ErrorCode, Flag, Platform, Result};

pub const LOGIN_ALERT_WINDOW_DAYS: i64 = 90;
pub const LOGIN_ALERT_EVERY: std::time::Duration = std::time::Duration::from_secs(3600);

/// The approximate device of a sign-in (`Device`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Device {
    pub browser: Option<&'static str>,
    pub os: Option<&'static str>,
    pub network: String,
}

/// Browser family, most specific first (Edge, Opera and Samsung Internet also say "Chrome"; Chrome also says "Safari").
const BROWSERS: &[(&[&str], &str)] = &[
    (&["Edg/", "Edge/", "EdgA/", "EdgiOS/"], "Edge"),
    (&["OPR/", "Opera"], "Opera"),
    (&["SamsungBrowser/"], "Samsung Internet"),
    (&["Firefox/", "FxiOS/"], "Firefox"),
    (&["Chrome/", "CriOS/", "Chromium/"], "Chrome"),
];

/// Operating system, iOS before macOS (an iPhone says "like Mac OS X") and Android before Linux.
const SYSTEMS: &[(&[&str], &str)] = &[
    (&["Windows"], "Windows"),
    (&["iPhone", "iPad", "iPod"], "iOS"),
    (&["Android"], "Android"),
    (&["CrOS"], "ChromeOS"),
    (&["Macintosh", "Mac OS X"], "macOS"),
    (&["Linux"], "Linux"),
];

fn first(ua: &str, table: &[(&[&str], &'static str)]) -> Option<&'static str> {
    table.iter().find(|(marks, _)| marks.iter().any(|m| ua.contains(m))).map(|(_, name)| *name)
}

/// `browserFamily`.
pub fn browser_family(ua: Option<&str>) -> Option<&'static str> {
    let ua = ua.filter(|u| !u.is_empty())?;
    first(ua, BROWSERS).or_else(|| (ua.contains("Safari/") && ua.contains("Version/")).then_some("Safari"))
}

/// `osFamily`.
pub fn os_family(ua: Option<&str>) -> Option<&'static str> {
    ua.filter(|u| !u.is_empty()).and_then(|ua| first(ua, SYSTEMS))
}

/// `deviceNetwork`: IPv6 /64, IPv4 /24 (`a.b.c.0/24`); anything else ("local", malformed) as it is.
pub fn device_network(ip: &str) -> String {
    let bucket = ip_bucket(ip);
    let parts: Vec<&str> = bucket.split('.').collect();
    let dotted = parts.len() == 4 && parts.iter().all(|b| (1..=3).contains(&b.len()) && b.bytes().all(|c| c.is_ascii_digit()) && b.parse::<u32>().is_ok_and(|n| n <= 255));
    if dotted {
        format!("{}.{}.{}.0/24", parts[0], parts[1], parts[2])
    } else {
        bucket
    }
}

/// `deviceOf`.
pub fn device_of(user_agent: Option<&str>, ip: &str) -> Device {
    Device { browser: browser_family(user_agent), os: os_family(user_agent), network: device_network(ip) }
}

/// `deviceKey`: two sign-ins come from the same device when these keys are equal.
pub fn device_key(d: &Device) -> String {
    format!("{}|{}|{}", d.browser.unwrap_or("?"), d.os.unwrap_or("?"), d.network)
}

/// What the check decided (`LoginAlertOutcome`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginAlertOutcome {
    Off,
    Missing,
    Gone,
    First,
    Known,
    Burst,
    Sent,
}

/// `alertIfNewDevice`: starts the check for the sign-in logged as `log_id` (nothing when the row couldn't be written).
pub fn alert_if_new_device(p: &AppState, log_id: Option<String>, two_factor: bool) {
    let Some(log_id) = log_id else { return };
    let p = p.clone();
    in_background("login alert", async move { check_new_device(&p, &log_id, two_factor).await.map(|_| ()) });
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct LogRow {
    id: String,
    created_at: NaiveDateTime,
    user_id: Option<String>,
    ip: String,
    user_agent: Option<String>,
    method: String,
    success: bool,
}

/// `checkNewDevice`.
pub async fn check_new_device(p: &Platform, log_id: &str, two_factor: bool) -> Result<LoginAlertOutcome> {
    if !p.flags.is_enabled(Flag::LoginAlerts).await? {
        return Ok(LoginAlertOutcome::Off);
    }
    let row: Option<LogRow> =
        sqlx::query_as(r#"SELECT "id", "createdAt", "userId", "ip", "userAgent", "method", "success" FROM "ConnectionLog" WHERE "id" = $1"#).bind(log_id).fetch_optional(&p.pool).await?;
    let Some(row) = row.filter(|r| r.success && r.user_id.is_some() && (r.method == "password" || r.method == "google")) else {
        return Ok(LoginAlertOutcome::Missing);
    };
    let user_id = row.user_id.clone().expect("filtered");
    let user: Option<(String, String, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "email", "locale", "deletedAt" FROM "User" WHERE "id" = $1"#).bind(&user_id).fetch_optional(&p.pool).await?;
    let Some((email, locale, None)) = user else { return Ok(LoginAlertOutcome::Gone) };
    let earlier: Option<String> = sqlx::query_scalar(
        r#"SELECT "id" FROM "ConnectionLog" WHERE "userId" = $1 AND "success" AND "id" <> $2 AND "createdAt" <= $3 AND "method" IN ('password', 'google') LIMIT 1"#,
    )
    .bind(&user_id)
    .bind(&row.id)
    .bind(row.created_at)
    .fetch_optional(&p.pool)
    .await?;
    if earlier.is_none() {
        return Ok(LoginAlertOutcome::First);
    }
    let since = row.created_at - chrono::Duration::days(LOGIN_ALERT_WINDOW_DAYS);
    let seen: Vec<(String, Option<String>)> = sqlx::query_as(
        r#"SELECT DISTINCT "ip", "userAgent" FROM "ConnectionLog"
           WHERE "userId" = $1 AND "success" AND "id" <> $2 AND "createdAt" >= $3 AND "createdAt" <= $4 AND "method" IN ('password', 'google', 'register')"#,
    )
    .bind(&user_id)
    .bind(&row.id)
    .bind(since)
    .bind(row.created_at)
    .fetch_all(&p.pool)
    .await?;
    let device = device_of(row.user_agent.as_deref(), &row.ip);
    let key = device_key(&device);
    if seen.iter().any(|(ip, ua)| device_key(&device_of(ua.as_deref(), ip)) == key) {
        return Ok(LoginAlertOutcome::Known);
    }
    if let Err(e) = rate_limit(p, &format!("login-alert:{user_id}"), 1, LOGIN_ALERT_EVERY).await {
        if e.code() == Some(ErrorCode::RATE_LIMITED) {
            return Ok(LoginAlertOutcome::Burst);
        }
        return Err(e);
    }
    let info = LoginAlertInfo {
        at: row.created_at,
        browser: device.browser.map(str::to_string),
        os: device.os.map(str::to_string),
        method: if row.method == "google" { "google" } else { "password" }.to_string(),
        two_factor,
    };
    mail::send_mail(p, login_alert(p, &email, &info, as_locale(Some(&locale)))).await?;
    Ok(LoginAlertOutcome::Sent)
}
