//! # Feature: new sign-in alerts (flag `loginAlerts`, `src/server/login-alerts.test.ts`)
//!
//! After a successful sign-in (password, Google, or the two-factor code step), an email when the device (browser family,
//! system, network: IPv4 /24, IPv6 /64) hasn't signed in to the account in the last 90 days, read from the connection log.
//! Never for the first sign-in after sign-up, at most one per account per hour (rate limiter), sent after the answer, no
//! part of the address in it. Flag off (the default): the sign-in answers as before and nothing is written or sent.
//! Account deletion takes the hourly counter and the email log with it.
//!
//! ## How
//! Real requests through the identity router (`Ctx::call`) with a `User-Agent` and an `X-Forwarded-For`; the background
//! check is awaited with `platform::background::settle`; emails are captured in memory.

mod common;

use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use common::{req, settings, setup_with, Ctx, PASSWORD};
use identity::cookies::encode_uri_component;
use identity::login_alerts::{browser_family, check_new_device, device_key, device_network, device_of, os_family, LoginAlertOutcome, LOGIN_ALERT_WINDOW_DAYS};
use identity::totp::{base32_decode, totp};
use mail::mails::{login_alert, LoginAlertInfo};
use platform::connection_log::{record, Client};
use platform::Locale;
use serde_json::{json, Value};

const CHROME_WIN: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const CHROME_WIN_NEXT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36";
const FIREFOX_LINUX: &str = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const SAFARI_IPHONE: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const HOME: &str = "203.0.113.7";
const AWAY: &str = "198.51.100.23";
const KEY: &str = "q2Xh3QeH4Yb2m1kU7Qz8cS0pV9wL6nR5tA3dF1gJ8kE=";
const SUBJECT: &str = "New sign-in to your OnlyCase account";

/* ---------- the device, without a database ---------- */

/// Browser family and system without versions, most specific browser first (same table as `src/server/device.ts`).
#[test]
fn browser_family_and_system_without_versions() {
    let pair = |ua: &str| (browser_family(Some(ua)), os_family(Some(ua)));
    assert_eq!(pair(CHROME_WIN), (Some("Chrome"), Some("Windows")));
    assert_eq!(pair(FIREFOX_LINUX), (Some("Firefox"), Some("Linux")));
    assert_eq!(pair(SAFARI_IPHONE), (Some("Safari"), Some("iOS")));
    assert_eq!(
        pair("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"),
        (Some("Edge"), Some("macOS"))
    );
    assert_eq!(
        pair("Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36"),
        (Some("Samsung Internet"), Some("Android"))
    );
    assert_eq!(
        pair("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0"),
        (Some("Opera"), Some("ChromeOS"))
    );
    assert_eq!(pair("curl/8.5.0"), (None, None));
    assert_eq!((browser_family(None), os_family(Some(""))), (None, None));
}

/// Network: IPv4 /24, IPv6 /64, an IPv4-mapped address as its IPv4, anything else as it is.
#[test]
fn the_network_is_a_slash_24_or_a_slash_64() {
    assert_eq!(device_network("203.0.113.7"), "203.0.113.0/24");
    assert_eq!(device_network("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
    assert_eq!(device_network("::ffff:203.0.113.200"), "203.0.113.0/24");
    assert_eq!(device_network("local"), "local");
    assert_eq!(device_network("999.1.1.1"), "999.1.1.1");
}

/// An update, or a renumbered address in the same /24, is the same device; another browser, system or network is not.
#[test]
fn the_device_key() {
    let key = |ua: &str, ip: &str| device_key(&device_of(Some(ua), ip));
    assert_eq!(key(CHROME_WIN_NEXT, "203.0.113.99"), key(CHROME_WIN, HOME));
    assert_ne!(key(FIREFOX_LINUX, HOME), key(CHROME_WIN, HOME));
    assert_ne!(key(CHROME_WIN, "203.0.114.7"), key(CHROME_WIN, HOME));
    assert_eq!(device_key(&device_of(None, "local")), "?|?|local");
}

/// The email: date in Paris time (summer and winter), approximate device, method, the password-reset link; plain text,
/// no address; French with tutoiement, Spanish.
#[tokio::test]
async fn the_email() {
    let pool = sqlx::postgres::PgPoolOptions::new().connect_lazy("postgres://nobody@127.0.0.1:1/none").unwrap();
    let p = platform::Platform::for_tests(pool, settings());
    let at = |y, mo, d, h, mi| chrono::NaiveDate::from_ymd_opt(y, mo, d).unwrap().and_hms_opt(h, mi, 0).unwrap();
    let info = LoginAlertInfo { at: at(2026, 7, 1, 12, 5), browser: Some("Firefox".into()), os: Some("Linux".into()), method: "password".into(), two_factor: false };
    let m = login_alert(&p, "lea@test.local", &info, Locale::EN);
    assert_eq!((m.kind.as_str(), m.subject.as_str(), m.html.is_none()), ("LOGIN_ALERT", SUBJECT, true));
    assert_eq!(
        m.text,
        "Someone just signed in to your OnlyCase account from a device that hasn't been used on it in the last 90 days.\n\nDate: July 1, 2026 at 2:05 PM (Paris time)\nDevice (approximate): Firefox on Linux\nMethod: Email and password\n\nIf it was you, there is nothing to do.\n\nIf it wasn't you, change your password right away with this link:\nhttp://app.test/?forgot=1\nChanging it signs out every open session."
    );
    let winter = LoginAlertInfo { at: at(2026, 12, 3, 14, 5), browser: None, os: None, method: "google".into(), two_factor: true };
    let fr = login_alert(&p, "lea@test.local", &winter, Locale::FR);
    assert_eq!(fr.subject, "Nouvelle connexion à ton compte OnlyCase");
    assert!(fr.text.contains("Date : 3 décembre 2026 à 15:05 (heure de Paris)\nAppareil (approximatif) : Navigateur inconnu sur système inconnu\nMéthode : Compte Google, puis un code de double authentification\n"), "{}", fr.text);
    assert!(fr.text.contains("Si ce n'était pas toi, change ton mot de passe tout de suite avec ce lien :\nhttp://app.test/?forgot=1\n"));
    let es = login_alert(&p, "lea@test.local", &LoginAlertInfo { at: at(2026, 12, 3, 14, 5), ..info }, Locale::parse("es").unwrap());
    assert_eq!(es.subject, "Nuevo inicio de sesión en tu cuenta de OnlyCase");
    assert!(es.text.contains("Fecha: 3 de diciembre de 2026 a las 15:05 (hora de París)\nDispositivo (aproximado): Firefox en Linux\nMétodo: Correo electrónico y contraseña\n"), "{}", es.text);
}

/* ---------- routes ---------- */

async fn ctx() -> Ctx {
    let c = setup_with(settings().with("TWO_FACTOR_KEY", KEY)).await;
    c.member("lea", Some(PASSWORD)).await;
    c
}

async fn login(c: &Ctx, ua: &str, ip: &str) -> common::Res {
    let res = c.call(req("POST", "/api/auth/login").json(json!({ "email": "lea@test.local", "password": PASSWORD })).header("user-agent", ua).header("x-forwarded-for", ip)).await;
    platform::background::settle().await;
    res
}

fn alerts(c: &Ctx) -> Vec<platform::mail_transport::OutgoingMail> {
    c.with_subject(SUBJECT)
}

async fn last_log(c: &Ctx) -> String {
    sqlx::query_scalar(r#"SELECT "id" FROM "ConnectionLog" ORDER BY "createdAt" DESC LIMIT 1"#).fetch_one(c.pool()).await.unwrap()
}

async fn counters(c: &Ctx) -> i64 {
    c.count("RateLimitHit", r#""key" LIKE 'login-alert:%'"#).await
}

/// Flag off (the default): the sign-ins answer as before; nothing is counted, written or sent.
#[tokio::test]
async fn with_the_flag_off_nothing_changes() {
    let c = ctx().await;
    for (ua, ip) in [(CHROME_WIN, HOME), (FIREFOX_LINUX, AWAY), (SAFARI_IPHONE, "192.0.2.1")] {
        let res = login(&c, ua, ip).await;
        assert_eq!((res.status, res.text()), (StatusCode::OK, r#"{"ok":true}"#.to_string()));
    }
    assert_eq!(check_new_device(&c.p, &last_log(&c).await, false).await.unwrap(), LoginAlertOutcome::Off);
    assert_eq!(c.count("ConnectionLog", "TRUE").await, 3);
    assert_eq!(c.count("EmailLog", "TRUE").await, 0);
    assert_eq!(counters(&c).await, 0);
    assert!(c.sent().is_empty());
}

/// The first sign-in is skipped; a known device (updated browser, renumbered address) is quiet; a new one gets one email.
#[tokio::test]
async fn first_sign_in_skipped_known_device_quiet_new_device_alerted() {
    let c = ctx().await;
    c.set_flag("loginAlerts", true).await;
    assert_eq!(login(&c, CHROME_WIN, HOME).await.status, StatusCode::OK);
    login(&c, CHROME_WIN_NEXT, "203.0.113.42").await;
    assert!(alerts(&c).is_empty());
    login(&c, FIREFOX_LINUX, AWAY).await;
    let sent = alerts(&c);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].to, "lea@test.local");
    assert!(sent[0].text.contains("Device (approximate): Firefox on Linux\nMethod: Email and password\n"), "{}", sent[0].text);
    for part in [AWAY, "198.51.100", "203.0.113"] {
        assert!(!sent[0].text.contains(part));
    }
    assert_eq!(c.count("EmailLog", r#""kind" = 'LOGIN_ALERT' AND "status" = 'SENT'"#).await, 1);
}

/// An account created from an invitation (a register row only): its first password sign-in is skipped, and the device
/// it was created on counts as seen. Failed attempts and API tokens are no device.
#[tokio::test]
async fn register_rows_failures_and_tokens() {
    let c = ctx().await;
    c.set_flag("loginAlerts", true).await;
    let lea = c.user("lea@test.local").await.id;
    let client = |ua: &str, ip: &str| Client { ip: ip.into(), user_agent: Some(ua.into()) };
    record(&c.p, &client(SAFARI_IPHONE, AWAY), "register", true, Some(&lea), None).await;
    login(&c, CHROME_WIN, HOME).await;
    login(&c, SAFARI_IPHONE, AWAY).await;
    assert!(alerts(&c).is_empty());
    record(&c.p, &client(FIREFOX_LINUX, "192.0.2.1"), "password", false, Some(&lea), Some("INVALID_CREDENTIALS")).await;
    record(&c.p, &client(FIREFOX_LINUX, "192.0.2.1"), "token", true, Some(&lea), None).await;
    login(&c, FIREFOX_LINUX, "192.0.2.1").await;
    assert_eq!(alerts(&c).len(), 1);
}

/// A device last seen more than 90 days ago is new again; seen 89 days ago, it is known.
#[tokio::test]
async fn the_ninety_day_window() {
    let c = ctx().await;
    c.set_flag("loginAlerts", true).await;
    login(&c, CHROME_WIN, HOME).await;
    login(&c, FIREFOX_LINUX, AWAY).await;
    assert_eq!(alerts(&c).len(), 1);
    c.exec(&format!(r#"UPDATE "ConnectionLog" SET "createdAt" = now() - interval '{} days' WHERE "ip" = '{AWAY}'"#, LOGIN_ALERT_WINDOW_DAYS + 1)).await;
    c.exec(r#"DELETE FROM "RateLimitHit""#).await;
    login(&c, FIREFOX_LINUX, AWAY).await;
    assert_eq!(alerts(&c).len(), 2);
    c.exec(&format!(r#"UPDATE "ConnectionLog" SET "createdAt" = now() - interval '89 days' WHERE "ip" = '{AWAY}'"#)).await;
    c.exec(r#"DELETE FROM "RateLimitHit""#).await;
    login(&c, FIREFOX_LINUX, AWAY).await;
    assert_eq!(alerts(&c).len(), 2);
}

/// A burst of new devices: one email per account per hour.
#[tokio::test]
async fn one_email_per_hour() {
    let c = ctx().await;
    c.set_flag("loginAlerts", true).await;
    login(&c, CHROME_WIN, HOME).await;
    login(&c, FIREFOX_LINUX, AWAY).await;
    assert_eq!(login(&c, SAFARI_IPHONE, "192.0.2.1").await.status, StatusCode::OK);
    assert_eq!(check_new_device(&c.p, &last_log(&c).await, false).await.unwrap(), LoginAlertOutcome::Burst);
    assert_eq!((alerts(&c).len(), counters(&c).await), (1, 1));
    c.exec(r#"UPDATE "RateLimitHit" SET "at" = now() - interval '1 hour 1 second'"#).await;
    login(&c, SAFARI_IPHONE, "100.64.0.5").await;
    assert_eq!(alerts(&c).len(), 2);
}

/// Two-factor: the alert comes once the code step completes, and says so.
#[tokio::test]
async fn two_factor_completion() {
    let c = ctx().await;
    c.set_flag("loginAlerts", true).await;
    c.set_flag("twoFactor", true).await;
    let lea = c.user("lea@test.local").await.id;
    login(&c, CHROME_WIN, HOME).await;
    let session = c.session_for(&lea).await;
    let setup = c.call(req("POST", "/api/me/two-factor/setup").json(json!({ "password": PASSWORD })).session(&session)).await;
    let secret = base32_decode(setup.json()["secret"].as_str().unwrap()).unwrap();
    let enable = json!({ "code": totp(&secret, c.p.clock.now_millis()), "password": PASSWORD });
    assert_eq!(c.call(req("POST", "/api/me/two-factor/enable").json(enable).session(&session)).await.status, StatusCode::OK);
    let first = login(&c, FIREFOX_LINUX, AWAY).await;
    assert_eq!(first.json(), json!({ "twoFactor": true }));
    assert!(alerts(&c).is_empty());
    let token = first.set_cookies().iter().find_map(|k| k.strip_prefix("oc_2fa=").map(|v| v.split(';').next().unwrap().to_string())).unwrap();
    let code = totp(&secret, c.p.clock.now_millis() + 30_000);
    let res = c
        .call(req("POST", "/api/auth/two-factor").json(json!({ "code": code })).cookie(format!("oc_2fa={token}")).header("user-agent", FIREFOX_LINUX).header("x-forwarded-for", AWAY))
        .await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());
    platform::background::settle().await;
    let sent = alerts(&c);
    assert_eq!(sent.len(), 1);
    assert!(sent[0].text.contains("Method: Email and password, then a two-factor code\n"), "{}", sent[0].text);
}

/// Google: the first Google sign-in (the account's creation) is skipped, a new device gets the email with that method.
#[tokio::test]
async fn google_sign_in() {
    let info: Value = json!({ "sub": "g-1", "email": "new@test.local", "email_verified": true, "name": "New" });
    let app = Router::new().route("/token", post(|| async { Json(json!({ "access_token": "t" })) })).route("/userinfo", get(move || async move { Json(info) }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let c = setup_with(
        settings()
            .with("GOOGLE_CLIENT_ID", "cid")
            .with("GOOGLE_CLIENT_SECRET", "secret")
            .with("GOOGLE_TOKEN_URL", &format!("http://{addr}/token"))
            .with("GOOGLE_USERINFO_URL", &format!("http://{addr}/userinfo")),
    )
    .await;
    c.set_flag("beta", false).await;
    c.set_flag("loginAlerts", true).await;
    let oauth = |state: &str| format!("oc_oauth={}", encode_uri_component(&json!({ "state": state, "verifier": "v", "consent": true }).to_string()));
    let google = |state: &'static str, ua: &'static str, ip: &'static str| {
        req("GET", format!("/api/auth/google/callback?code=abc&state={state}")).cookie(oauth(state)).header("user-agent", ua).header("x-forwarded-for", ip)
    };
    assert_eq!(c.call(google("s1", CHROME_WIN, HOME)).await.location(), "http://app.test/");
    platform::background::settle().await;
    assert!(alerts(&c).is_empty());
    c.call(google("s2", SAFARI_IPHONE, AWAY)).await;
    platform::background::settle().await;
    let sent = alerts(&c);
    assert_eq!(sent.len(), 1);
    assert!(sent[0].text.contains("Device (approximate): Safari on iOS\nMethod: Google account\n"), "{}", sent[0].text);
}

/// An erased account gets nothing, and its hourly counter and email log go with it.
#[tokio::test]
async fn account_deletion() {
    let c = ctx().await;
    c.set_flag("loginAlerts", true).await;
    let lea = c.user("lea@test.local").await.id;
    login(&c, CHROME_WIN, HOME).await;
    login(&c, FIREFOX_LINUX, AWAY).await;
    assert_eq!((c.count("EmailLog", r#""kind" = 'LOGIN_ALERT'"#).await, counters(&c).await), (1, 1));
    identity::account_deletion::delete_account(&c.p, &lea, Some(PASSWORD)).await.unwrap();
    assert_eq!((c.count("EmailLog", r#""kind" = 'LOGIN_ALERT'"#).await, counters(&c).await), (0, 0));
    let id = record(&c.p, &Client { ip: "192.0.2.1".into(), user_agent: Some(SAFARI_IPHONE.into()) }, "password", true, Some(&lea), None).await.unwrap();
    assert_eq!(check_new_device(&c.p, &id, false).await.unwrap(), LoginAlertOutcome::Gone);
    assert_eq!(alerts(&c).len(), 1);
}
