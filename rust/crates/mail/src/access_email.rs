//! One-click decisions from the "new access request" email (`src/server/access-email.ts`).
//!
//! The links carry a signed, expiring token (HMAC with `EMAIL_ACTION_SECRET`) and only open a confirmation page: mail
//! scanners fetch every link they see, so nothing may change on GET. The decision itself is the POST of the page.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::NaiveDateTime;
use hmac::{Hmac, Mac};
use platform::i18n::t;
use platform::{Error, ErrorCode, Locale, Result, Settings};
use serde_json::{json, Value};
use sha2::Sha256;

use crate::intl::{date_time_long_short, Style};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AccessAction {
    Approve,
    Reject,
}

impl AccessAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Approve => "approve",
            Self::Reject => "reject",
        }
    }
}

pub const LINK_TTL_MS: i64 = 14 * 86_400_000;
const DEV_FALLBACK_SECRET: &str = "dev-only-email-action-secret";

fn secret(settings: &Settings) -> Option<String> {
    match settings.var("EMAIL_ACTION_SECRET").filter(|s| !s.is_empty()) {
        Some(s) => Some(s.to_string()),
        None if settings.production() => None,
        None => Some(DEV_FALLBACK_SECRET.to_string()),
    }
}

fn mac(key: &str, payload: &str) -> String {
    let mut m = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC accepts any key");
    m.update(payload.as_bytes());
    URL_SAFE_NO_PAD.encode(m.finalize().into_bytes())
}

/// `signAccessAction`: a signed token for this decision, valid 14 days from `now_ms`, or `None` when
/// `EMAIL_ACTION_SECRET` isn't configured in production (the email then only links to the panel).
pub fn sign_access_action(settings: &Settings, request_id: &str, action: AccessAction, now_ms: i64) -> Option<String> {
    let key = secret(settings)?;
    // JSON.stringify({ id, a, exp }): keys in this order.
    let json = format!("{{\"id\":{},\"a\":\"{}\",\"exp\":{}}}", Value::String(request_id.to_string()), action.as_str(), now_ms + LINK_TTL_MS);
    let payload = URL_SAFE_NO_PAD.encode(json.as_bytes());
    let sig = mac(&key, &payload);
    Some(format!("{payload}.{sig}"))
}

/// `Buffer.from(s, "base64url")`: lenient, characters outside the alphabet are skipped.
fn lenient_base64url(s: &str) -> Vec<u8> {
    let clean: String = s.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '+' || *c == '/').map(|c| match c {
        '+' => '-',
        '/' => '_',
        c => c,
    }).collect();
    // A trailing group of 1 character carries no full byte: Node drops it.
    let usable = if clean.len() % 4 == 1 { &clean[..clean.len() - 1] } else { &clean[..] };
    URL_SAFE_NO_PAD.decode(usable).unwrap_or_default()
}

/// `verifyAccessAction`: the request id and action of a valid, unexpired token, else `INVALID_TOKEN`.
pub fn verify_access_action(settings: &Settings, token: &str, now_ms: i64) -> Result<(String, AccessAction)> {
    let invalid = || Error::msg(ErrorCode::INVALID_TOKEN, "This link is invalid or has expired.");
    let key = secret(settings);
    // const [payload, sig] = token.split(".")
    let mut parts = token.split('.');
    let payload = parts.next().unwrap_or("");
    let sig = parts.next().unwrap_or("");
    let Some(key) = key else { return Err(invalid()) };
    if payload.is_empty() || sig.is_empty() {
        return Err(invalid());
    }
    let expected = mac(&key, payload);
    if expected.len() != sig.len() || !constant_time_eq(expected.as_bytes(), sig.as_bytes()) {
        return Err(invalid());
    }
    let text = String::from_utf8_lossy(&lenient_base64url(payload)).into_owned();
    let data: Value = serde_json::from_str(&text).map_err(|_| invalid())?;
    // `data.id` on `null` throws a TypeError in Node (not caught: a 500).
    if data.is_null() {
        return Err(Error::internal("Cannot read properties of null (reading 'id')"));
    }
    let id = data.get("id").and_then(Value::as_str);
    let action = match data.get("a").and_then(Value::as_str) {
        Some("approve") => Some(AccessAction::Approve),
        Some("reject") => Some(AccessAction::Reject),
        _ => None,
    };
    let exp = data.get("exp").and_then(Value::as_f64);
    match (id, action, exp) {
        (Some(id), Some(action), Some(exp)) if exp >= now_ms as f64 => Ok((id.to_string(), action)),
        _ => Err(invalid()),
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// `esc`: HTML escaping of `& < > " '`.
pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// "First Last" of an access request (`fullName`; the last name is empty on requests made before it was asked).
pub fn full_name(first: &str, last: &str) -> String {
    format!("{first} {last}").trim().to_string()
}

/// What the email and the decision page show of a request.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestInfo {
    pub email: String,
    pub first_name: String,
    pub last_name: String,
    /// Username the person would like, if they gave one.
    #[serde(default)]
    pub username: Option<String>,
    pub creator: bool,
    pub message: Option<String>,
    #[serde(default, with = "opt_millis")]
    pub created_at: Option<NaiveDateTime>,
    /// Username of the member whose referral link the person came through, if any.
    #[serde(default)]
    pub referrer: Option<String>,
}

impl RequestInfo {
    pub fn full_name(&self) -> String {
        full_name(&self.first_name, &self.last_name)
    }
}

/// Deserializes an optional date given in milliseconds (golden vectors and JSON inputs).
mod opt_millis {
    use chrono::NaiveDateTime;
    use serde::{Deserialize, Deserializer};

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<NaiveDateTime>, D::Error> {
        Ok(Option::<i64>::deserialize(d)?.map(platform::time::from_millis))
    }
}

/// The links of the notification email: the panel, and the signed one-click links (absent without a secret).
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct AccessLinks {
    pub panel: String,
    pub approve: Option<String>,
    pub reject: Option<String>,
}

fn button(href: &str, label: &str, color: &str) -> String {
    format!(
        r#"<a href="{}" style="display:inline-block;padding:12px 22px;margin:4px 8px 4px 0;border-radius:999px;background:{color};color:#fff;font-weight:700;text-decoration:none">{}</a>"#,
        esc(href),
        esc(label)
    )
}

fn info_rows(req: &RequestInfo, locale: Locale) -> String {
    let row = |k: &str, v: &str| {
        format!(r#"<tr><td style="padding:6px 12px 6px 0;color:#667;vertical-align:top;white-space:nowrap">{}</td><td style="padding:6px 0">{v}</td></tr>"#, esc(k))
    };
    let profile = if req.creator { t(locale, "Creator: wants to publish collections") } else { t(locale, "Collector") };
    let sent_on = match &req.created_at {
        Some(at) => {
            let style = if locale == Locale::Fr { Style::Fr } else { Style::EnGb };
            row(&t(locale, "Sent on"), &esc(&date_time_long_short(style, at, chrono_tz::Europe::Paris)))
        }
        None => String::new(),
    };
    let referrer = match &req.referrer {
        Some(r) if !r.is_empty() => row(&t(locale, "Referred by"), &esc(&format!("@{r}"))),
        _ => String::new(),
    };
    let username = match &req.username {
        Some(u) if !u.is_empty() => row(&t(locale, "Wished username"), &esc(&format!("@{u}"))),
        _ => String::new(),
    };
    let message = match &req.message {
        Some(m) if !m.is_empty() => esc(m).replace('\n', "<br>"),
        _ => format!(r#"<i style="color:#889">{}</i>"#, esc(&t(locale, "No message"))),
    };
    format!(
        "<table style=\"border-collapse:collapse;font-size:15px;margin:12px 0\">\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n</table>",
        row(&t(locale, "Name"), &esc(&req.full_name())),
        username,
        row(&t(locale, "Email"), &format!(r#"<a href="mailto:{}" style="color:#0a84c6">{}</a>"#, esc(&req.email), esc(&req.email))),
        row(&t(locale, "Profile"), &esc(&profile)),
        referrer,
        sent_on,
        row(&t(locale, "Message"), &message),
    )
}

/// `accessRequestedHtml`: HTML body of the notification email. Without signed links, only the panel link is shown.
pub fn access_requested_html(req: &RequestInfo, links: &AccessLinks, locale: Locale) -> String {
    let buttons = match (&links.approve, &links.reject) {
        (Some(approve), Some(reject)) if !approve.is_empty() && !reject.is_empty() => format!(
            "<p style=\"margin:20px 0 8px\">{}{}</p>\n<p style=\"font-size:12px;color:#889;margin:0 0 16px\">{}</p>",
            button(approve, &t(locale, "Accept"), "#16a34a"),
            button(reject, &t(locale, "Decline"), "#dc2626"),
            esc(&t(locale, "Each button opens a confirmation page. The links work for 14 days."))
        ),
        _ => String::new(),
    };
    format!(
        "<!doctype html><html lang=\"{lang}\"><body style=\"margin:0;padding:24px;background:#f4f6f8;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b2631\">
<div style=\"max-width:560px;margin:0 auto;background:#fff;border-radius:14px;padding:28px\">
<div style=\"font-size:22px;font-weight:900\">Only<span style=\"color:#00aff0\">Case</span></div>
<h1 style=\"font-size:19px;margin:18px 0 4px\">{title}</h1>
{rows}
{buttons}
<p style=\"font-size:13px;margin:8px 0 0\"><a href=\"{panel}\" style=\"color:#0a84c6\">{open}</a></p>
</div></body></html>",
        lang = locale.as_str(),
        title = esc(&t(locale, "New beta access request")),
        rows = info_rows(req, locale),
        panel = esc(&links.panel),
        open = esc(&t(locale, "Open the moderation panel")),
    )
}

/// The form of the confirmation page: the token and the decision it confirms.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct DecisionForm {
    pub token: String,
    pub action: AccessAction,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct DecisionPage {
    pub title: String,
    pub info: Option<RequestInfo>,
    pub note: Option<String>,
    pub form: Option<DecisionForm>,
    pub home: String,
}

/// `decisionPageHtml`: confirmation / result page served by /api/access-requests/decide (self-contained, no script).
pub fn decision_page_html(locale: Locale, body: &DecisionPage) -> String {
    let form = match &body.form {
        Some(f) => format!(
            "<form method=\"post\" style=\"margin:20px 0 0\"><input type=\"hidden\" name=\"t\" value=\"{}\">
<button type=\"submit\" style=\"font:inherit;font-weight:700;border:0;border-radius:999px;padding:12px 22px;color:#fff;cursor:pointer;background:{}\">{}</button></form>",
            esc(&f.token),
            if f.action == AccessAction::Approve { "#16a34a" } else { "#dc2626" },
            esc(&if f.action == AccessAction::Approve { t(locale, "Confirm: accept") } else { t(locale, "Confirm: decline") })
        ),
        None => String::new(),
    };
    let info = body.info.as_ref().map(|i| info_rows(i, locale)).unwrap_or_default();
    let note = match &body.note {
        Some(n) if !n.is_empty() => format!("<p style=\"color:#556\">{}</p>", esc(n)),
        _ => String::new(),
    };
    format!(
        "<!doctype html><html lang=\"{lang}\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"robots\" content=\"noindex\">
<title>{title} · OnlyCase</title></head>
<body style=\"margin:0;padding:24px 16px;background:#f4f6f8;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b2631\">
<div style=\"max-width:520px;margin:0 auto;background:#fff;border-radius:14px;padding:28px\">
<div style=\"font-size:22px;font-weight:900\">Only<span style=\"color:#00aff0\">Case</span></div>
<h1 style=\"font-size:20px;margin:18px 0 4px\">{title}</h1>
{info}
{note}
{form}
<p style=\"font-size:13px;margin:20px 0 0\"><a href=\"{home}\" style=\"color:#0a84c6\">{open}</a></p>
</div></body></html>",
        lang = locale.as_str(),
        title = esc(&body.title),
        home = esc(&body.home),
        open = esc(&t(locale, "Open the moderation panel")),
    )
}

/// The JSON of a verified token (`{ id, action }`), as the decide route reads it.
pub fn decision_json(id: &str, action: AccessAction) -> Value {
    json!({ "id": id, "action": action.as_str() })
}
