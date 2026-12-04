//! `POST /api/client-errors` (`src/server/client-errors.ts`, `src/lib/client-errors.ts`): browser error reports, flag
//! `clientErrors`. Everything the browser sends is reduced again (scrubbed message, the site's own `/_next/static` frames,
//! the path without query, the browser family and major version, whether the session cookie is valid: never who), then
//! stored as one row per fingerprint and UTC day (an upsert: a storm only raises `count`). One compact log line
//! (`[client-error] fp=… n=1 path=… msg=…`) when an error is new for the day, and again at 10, 100, 1000…: the monitor's
//! `client_errors` check counts them. Body capped (413), rate-limited per address and per session (429); the common
//! Origin check applies (not in `ORIGIN_CHECK_EXEMPT`), as the Next.js route is wrapped in `handle()`.

use std::sync::LazyLock;
use std::time::Duration;

use axum::body::Body;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use chrono::NaiveDateTime;
use platform::auth::{cookie, SESSION_COOKIE};
use platform::ratelimit::{limit_ip, rate_limit};
use platform::session::sha256;
use platform::{AppState, Error, Flag, Platform};
use regex::Regex;
use serde_json::Value;

pub const CLIENT_ERROR_MAX_BYTES: usize = 8 * 1024;
pub const MESSAGE_MAX: usize = 200;
pub const MAX_FRAMES: usize = 8;
pub const CLIENT_ERRORS_PER_IP: i64 = 30;
pub const CLIENT_ERRORS_PER_SESSION: i64 = 20;
pub const CLIENT_ERROR_WINDOW: Duration = Duration::from_secs(600);

/// `ClientErrorBody`, once reduced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientErrorReport {
    /// `error` or `rejection`.
    pub kind: &'static str,
    pub message: String,
    pub frames: Vec<String>,
    pub path: String,
}

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("valid regex")
}

static CONTROL: LazyLock<Regex> = LazyLock::new(|| re(r"[\x00-\x1f\x7f-\x{9f}]+"));
static URL: LazyLock<Regex> = LazyLock::new(|| re(r#"(?i)[a-z][a-z0-9+.-]*://[^\s"'<>()]*"#));
static EMAIL: LazyLock<Regex> = LazyLock::new(|| re(r#"[^\s@<>"'()]+@[^\s@<>"'()]+\.[^\s@<>"'()]+"#));
static TOKEN: LazyLock<Regex> = LazyLock::new(|| re(r"[A-Za-z0-9_\-+/=.]{16,}"));
static NUMBER: LazyLock<Regex> = LazyLock::new(|| re(r"[0-9]+(?:[.,:][0-9]+)+|[0-9]{4,}"));
static SPACES: LazyLock<Regex> = LazyLock::new(|| re(r"\s+"));
static FRAME: LazyLock<Regex> = LazyLock::new(|| re(r"^/_next/static/[A-Za-z0-9._~\-/%]{1,160}\.(?:m?js):[0-9]{1,7}:[0-9]{1,7}$"));
static BROWSERS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    vec![
        (re(r"\bEdg(?:e|A|iOS)?/([0-9]+)"), "Edge"),
        (re(r"\bOPR/([0-9]+)"), "Opera"),
        (re(r"\bSamsungBrowser/([0-9]+)"), "Samsung"),
        (re(r"\b(?:Firefox|FxiOS)/([0-9]+)"), "Firefox"),
        (re(r"\b(?:Chrome|CriOS|Chromium)/([0-9]+)"), "Chrome"),
        (re(r"\bVersion/([0-9]+)[0-9.]* (?:Mobile/\S+ )?Safari/"), "Safari"),
    ]
});

/// `clip`: at most `n` characters, then `…`.
fn clip(s: &str, n: usize) -> String {
    if s.chars().count() > n {
        format!("{}…", s.chars().take(n).collect::<String>())
    } else {
        s.to_string()
    }
}

/// `scrubMessage`.
pub fn scrub_message(raw: Option<&Value>) -> String {
    let Some(raw) = raw.and_then(Value::as_str) else { return String::new() };
    let s: String = raw.chars().take(2000).collect();
    let s = CONTROL.replace_all(&s, " ");
    let s = URL.replace_all(&s, "<url>");
    let s = EMAIL.replace_all(&s, "<email>");
    let s = TOKEN.replace_all(&s, |c: &regex::Captures| if c[0].bytes().any(|b| b.is_ascii_digit()) { "<token>".to_string() } else { c[0].to_string() });
    let s = NUMBER.replace_all(&s, "<n>");
    let s = SPACES.replace_all(&s, " ");
    let s = s.trim();
    if s.chars().count() > MESSAGE_MAX {
        format!("{}…", s.chars().take(MESSAGE_MAX - 1).collect::<String>())
    } else {
        s.to_string()
    }
}

/// `checkFrames`: only frames of the reduced form, at most [`MAX_FRAMES`].
pub fn check_frames(frames: Option<&Value>) -> Vec<String> {
    let Some(frames) = frames.and_then(Value::as_array) else { return Vec::new() };
    frames.iter().filter_map(Value::as_str).filter(|f| FRAME.is_match(f)).take(MAX_FRAMES).map(str::to_string).collect()
}

/// `reducePath`.
pub fn reduce_path(raw: Option<&Value>) -> String {
    let Some(raw) = raw.and_then(Value::as_str).filter(|s| s.starts_with('/')) else { return "none".into() };
    let bare = raw.split(['?', '#']).next().unwrap_or("");
    let token = |seg: &str| seg.len() >= 16 && seg.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') && seg.chars().any(|c| c.is_ascii_digit());
    let path = bare.split('/').map(|seg| if token(seg) { ":id" } else { seg }).collect::<Vec<_>>().join("/");
    let clean: String = path.chars().filter(|c| c.is_ascii_alphanumeric() || "._~:/@+%-".contains(*c)).collect();
    let path = clip(&clean, 120);
    if path.is_empty() { "/".into() } else { path }
}

/// `browserOf`.
pub fn browser_of(ua: Option<&str>) -> String {
    let Some(ua) = ua else { return "other".into() };
    for (re, name) in BROWSERS.iter() {
        if let Some(c) = re.captures(ua) {
            return format!("{name} {}", c[1].chars().take(4).collect::<String>());
        }
    }
    "other".into()
}

/// `parseClientError`.
pub fn parse_client_error(text: &str) -> Option<ClientErrorReport> {
    let json: Value = serde_json::from_str(text).ok()?;
    let r = json.as_object()?;
    let message = scrub_message(r.get("message"));
    if message.is_empty() {
        return None;
    }
    let kind = if r.get("kind").and_then(Value::as_str) == Some("rejection") { "rejection" } else { "error" };
    Some(ClientErrorReport { kind, message, frames: check_frames(r.get("frames")), path: reduce_path(r.get("path")) })
}

/// `fingerprintOf`: sha256 of kind, message and frames, 16 hex.
pub fn fingerprint_of(e: &ClientErrorReport) -> String {
    sha256(&format!("{}\n{}\n{}", e.kind, e.message, e.frames.join("\n")))[..16].to_string()
}

/// `clientErrorLogLine`.
pub fn client_error_log_line(fp: &str, count: i32, e: &ClientErrorReport) -> String {
    format!("[client-error] fp={} n={count} path={} msg={}", &fp[..fp.len().min(8)], e.path, clip(&e.message, 120))
}

/// `logsAt`: new for the day (1), then 10, 100, 1000…
pub fn logs_at(count: i32) -> bool {
    let s = count.to_string();
    count >= 1 && s.starts_with('1') && s[1..].bytes().all(|b| b == b'0')
}

/// `recordClientError`: the upsert by fingerprint and UTC day; logs per [`logs_at`]; returns the day's count.
pub async fn record_client_error(p: &Platform, e: &ClientErrorReport, browser: &str, signed_in: bool, now: NaiveDateTime) -> Result<i32, Error> {
    let fp = fingerprint_of(e);
    let count: i32 = sqlx::query_scalar(
        r#"INSERT INTO "ClientError" ("fingerprint", "day", "kind", "message", "frames", "path", "browser", "count", "signedInCount", "firstSeen", "lastSeen")
           VALUES ($1, $2, $3, $4, $5, $6, $7, 1, $8, $9, $9)
           ON CONFLICT ("fingerprint", "day") DO UPDATE SET
             "count" = "ClientError"."count" + 1,
             "signedInCount" = "ClientError"."signedInCount" + EXCLUDED."signedInCount",
             "lastSeen" = EXCLUDED."lastSeen"
           RETURNING "count""#,
    )
    .bind(&fp)
    .bind(now.date())
    .bind(e.kind)
    .bind(&e.message)
    .bind(&e.frames)
    .bind(&e.path)
    .bind(browser)
    .bind(i32::from(signed_in))
    .bind(now)
    .fetch_one(&p.pool)
    .await?;
    if logs_at(count) {
        eprintln!("{}", client_error_log_line(&fp, count, e));
    }
    Ok(count)
}

fn empty(status: StatusCode) -> Response {
    (status, [(header::CACHE_CONTROL, "no-store")]).into_response()
}

/// `handleClientError`: declared size (413), flag off (204, nothing counted), rate limits per address and per session
/// (429), body read up to the cap (413), not a report (204), stored (204).
pub async fn client_errors(State(p): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, Error> {
    let declared = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok());
    if declared.is_some_and(|n| n > CLIENT_ERROR_MAX_BYTES as u64) {
        return Ok(empty(StatusCode::PAYLOAD_TOO_LARGE));
    }
    if !p.flags.is_enabled(Flag::ClientErrors).await? {
        return Ok(empty(StatusCode::NO_CONTENT));
    }
    rate_limit(&p, &format!("client-errors:{}", limit_ip(&headers)), CLIENT_ERRORS_PER_IP, CLIENT_ERROR_WINDOW).await?;
    let token_hash = cookie(&headers, SESSION_COOKIE).filter(|t| !t.is_empty()).map(|t| sha256(&t));
    if let Some(hash) = &token_hash {
        rate_limit(&p, &format!("client-errors-s:{}", &hash[..32]), CLIENT_ERRORS_PER_SESSION, CLIENT_ERROR_WINDOW).await?;
    }
    let Ok(bytes) = axum::body::to_bytes(body, CLIENT_ERROR_MAX_BYTES).await else { return Ok(empty(StatusCode::PAYLOAD_TOO_LARGE)) };
    let Some(report) = parse_client_error(&String::from_utf8_lossy(&bytes)) else { return Ok(empty(StatusCode::NO_CONTENT)) };
    let now = p.now();
    let signed_in = match &token_hash {
        Some(hash) => sqlx::query_scalar::<_, bool>(r#"SELECT EXISTS (SELECT 1 FROM "Session" WHERE "tokenHash" = $1 AND "expiresAt" > $2)"#)
            .bind(hash)
            .bind(now)
            .fetch_one(&p.pool)
            .await?,
        None => false,
    };
    let browser = browser_of(headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()));
    record_client_error(&p, &report, &browser, signed_in, now).await?;
    Ok(empty(StatusCode::NO_CONTENT))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn s(v: &str) -> Option<Value> {
        Some(Value::String(v.into()))
    }

    #[test]
    fn scrubs_like_typescript() {
        let cases = [
            ("Cannot reach lena.martin@gmail.com via https://onlycase.fr/api/x?token=abc", "Cannot reach <email> via <url>"),
            ("Invalid token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0 for c1x9k2m3n4b5v6c7x8z9", "Invalid token <token> for <token>"),
            ("Card 4970 1012 3456 7890, amount 12.50, call 0612345678, at 1733140800000", "Card <n> <n> <n> <n>, amount <n>, call <n>, at <n>"),
            ("Minified React error #418; visit https://react.dev/errors/418?args[]=x for the full message", "Minified React error #418; visit <url> for the full message"),
            ("TypeError: Cannot read properties of undefined (reading 'getBoundingClientRect')", "TypeError: Cannot read properties of undefined (reading 'getBoundingClientRect')"),
            ("a\nb\r\n\tc\u{0}d\u{2028}e", "a b c d e"),
        ];
        for (raw, want) in cases {
            assert_eq!(scrub_message(s(raw).as_ref()), want, "{raw}");
        }
        let long = scrub_message(s(&"word ".repeat(500)).as_ref());
        assert_eq!(long.chars().count(), MESSAGE_MAX);
        assert!(long.ends_with('…'));
        for m in [long.clone(), "x@y.fr https://a.b/c 123456 abcdefghijklmnop12".to_string()] {
            let once = scrub_message(s(&m).as_ref());
            assert_eq!(scrub_message(Some(&Value::String(once.clone()))), once);
        }
        assert_eq!(scrub_message(None), "");
        assert_eq!(scrub_message(Some(&json!(3))), "");
    }

    #[test]
    fn frames_paths_and_browsers() {
        let frames = json!(["/_next/static/chunks/a.js:1:2", "/_next/static/chunks/a.js?x=1:1:2", "https://onlycase.fr/_next/static/a.js:1:2", "/api/me:1:1", 3, "/_next/static/../x.js:1:2"]);
        assert_eq!(check_frames(Some(&frames)), vec!["/_next/static/chunks/a.js:1:2", "/_next/static/../x.js:1:2"]);
        assert!(check_frames(s("nope").as_ref()).is_empty());
        let many = Value::Array((0..20).map(|i| json!(format!("/_next/static/chunks/{i}.js:1:1"))).collect());
        assert_eq!(check_frames(Some(&many)).len(), MAX_FRAMES);

        assert_eq!(reduce_path(s("/fr/collection?reset=SECRET#x").as_ref()), "/fr/collection");
        assert_eq!(reduce_path(s("/verify/9f8e7d6c5b4a39281706/done").as_ref()), "/verify/:id/done");
        assert_eq!(reduce_path(s("/creators/lena-martin-photography").as_ref()), "/creators/lena-martin-photography");
        assert_eq!(reduce_path(s("/a b<script>").as_ref()), "/abscript");
        assert_eq!(reduce_path(s("https://onlycase.fr/x").as_ref()), "none");
        assert_eq!(reduce_path(None), "none");
        assert_eq!(reduce_path(s(&format!("/{}", "a".repeat(500))).as_ref()).chars().count(), 121);

        let uas = [
            ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.85 Safari/537.36", "Chrome 131"),
            ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70", "Edge 131"),
            ("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox 133"),
            ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "Safari 18"),
            ("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36", "Samsung 27"),
            ("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0", "Opera 115"),
            ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1", "Chrome 131"),
            ("curl/8.5.0", "other"),
        ];
        for (ua, want) in uas {
            assert_eq!(browser_of(Some(ua)), want, "{ua}");
        }
        assert_eq!(browser_of(None), "other");
    }

    #[test]
    fn parses_reduces_and_logs() {
        let body = json!({ "kind": "rejection", "message": "Failed for a@b.fr", "frames": ["/_next/static/chunks/a.js:1:2", "evil"], "path": "/fr/x?token=1", "userId": "u1" });
        assert_eq!(
            parse_client_error(&body.to_string()),
            Some(ClientErrorReport { kind: "rejection", message: "Failed for <email>".into(), frames: vec!["/_next/static/chunks/a.js:1:2".into()], path: "/fr/x".into() })
        );
        assert_eq!(parse_client_error(&json!({ "kind": "weird", "message": "x" }).to_string()).unwrap().kind, "error");
        for bad in ["", "nope", "null", "[]", "42", r#"{"message":""}"#, r#"{"message":3}"#] {
            assert!(parse_client_error(bad).is_none(), "{bad}");
        }
        let e = ClientErrorReport { kind: "error", message: "TypeError: x".into(), frames: vec![], path: "/fr/collection".into() };
        assert_eq!(client_error_log_line("0123456789abcdef", 1, &e), "[client-error] fp=01234567 n=1 path=/fr/collection msg=TypeError: x");
        assert_eq!([1, 2, 9, 10, 11, 100, 1000, 1001].into_iter().filter(|n| logs_at(*n)).collect::<Vec<_>>(), vec![1, 10, 100, 1000]);
        assert_eq!(fingerprint_of(&e).len(), 16);
    }
}
