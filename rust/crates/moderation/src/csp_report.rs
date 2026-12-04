//! `POST /api/csp-report` (`src/server/csp-report.ts`, `src/lib/csp-report.ts`): Content Security Policy violation
//! reports, `report-uri` (`{"csp-report": {…}}`) and `report-to` (`[{"type": "csp-violation", "body": {…}}]`) formats.
//! One compact log line per violation (directive, blocked origin, document path: never a full URL, a query or the
//! script sample), nothing stored. Body capped (413), rate-limited per address (429). Exempt from the origin check
//! (`platform::http::ORIGIN_CHECK_EXEMPT`), as the Next.js route is not wrapped in `handle()`.

use std::time::Duration;

use axum::body::Body;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use platform::ratelimit::{client_ip, rate_limit};
use platform::{AppState, ErrorCode};
use serde_json::{Map, Value};

pub const CSP_REPORT_MAX_BYTES: usize = 16 * 1024;
pub const CSP_REPORT_MAX_LINES: usize = 10;
pub const CSP_REPORTS_PER_WINDOW: i64 = 60;
pub const CSP_REPORT_WINDOW: Duration = Duration::from_secs(600);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CspViolation {
    pub directive: String,
    pub blocked: String,
    pub path: String,
    pub disposition: String,
}

/// `clip`: at most `n` characters, then `…`.
fn clip(s: &str, n: usize) -> String {
    if s.chars().count() > n {
        format!("{}…", s.chars().take(n).collect::<String>())
    } else {
        s.to_string()
    }
}

/// `clean`: only `[A-Za-z0-9._~:/@+%-]`.
fn clean(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_alphanumeric() || "._~:/@+%-".contains(*c)).collect()
}

/// `blockedSource`.
pub fn blocked_source(raw: Option<&Value>) -> String {
    let Some(raw) = raw.and_then(Value::as_str).filter(|s| !s.is_empty()) else { return "none".into() };
    if raw.chars().all(|c| c.is_ascii_alphabetic() || c == '-') {
        return clip(&raw.to_ascii_lowercase(), 40);
    }
    let Ok(url) = url::Url::parse(raw) else { return "invalid".into() };
    match url.scheme() {
        "http" | "https" | "ws" | "wss" => clip(&clean(&url.origin().ascii_serialization()), 100),
        scheme => clip(&clean(&format!("{scheme}:")), 20),
    }
}

/// `documentPath`.
pub fn document_path(raw: Option<&Value>) -> String {
    let Some(raw) = raw.and_then(Value::as_str).filter(|s| !s.is_empty()) else { return "none".into() };
    let Ok(url) = url::Url::parse(raw) else { return "invalid".into() };
    if url.scheme() != "http" && url.scheme() != "https" {
        return clip(&clean(&format!("{}:", url.scheme())), 20);
    }
    // `tokenLike`: 16+ characters of anything (UTF-16 units in Node; the path is percent-encoded ASCII here), or dotted
    // like a JWT (`xxx.yyy.zzz`).
    let b64 = |s: &str| s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    let token = |seg: &str| {
        let parts: Vec<&str> = seg.split('.').collect();
        seg.len() >= 16 || (parts.len() == 3 && !parts[0].is_empty() && !parts[1].is_empty() && parts.iter().all(|p| b64(p)))
    };
    let path = url.path().split('/').map(|seg| if token(seg) { ":id" } else { seg }).collect::<Vec<_>>().join("/");
    let path = clip(&clean(&path), 120);
    if path.is_empty() { "/".into() } else { path }
}

/// `KNOWN_SHELL_SCRIPT_STARTS`: inline scripts of static shells refused although nothing is wrong (React's boundary
/// script; Next's Flight data and Turbopack bootstrap under a missing or stale nonce), recognised by the start of the
/// report's sample (40 characters at most) and named `inline:<name>`. Known noise: neither counted nor logged.
pub const KNOWN_SHELL_SCRIPT_STARTS: &[(&str, &str)] = &[
    ("$RB=[];$RV=function", "react-shell"),
    ("self.__next_f.push(", "next-shell"),
    ("(self.__next_f=self.__next_f||[]).push(", "next-shell"),
    ("(globalThis[\"TURBOPACK\"] || (globalThis", "next-shell"),
];

/// `isKnownNoise`.
pub fn is_known_noise(v: &CspViolation) -> bool {
    v.blocked.starts_with("inline:")
}

fn violation(r: &Map<String, Value>, document_key: &str, directive_keys: &[&str], blocked_key: &str, sample_key: &str) -> CspViolation {
    let directive = directive_keys
        .iter()
        .filter_map(|k| r.get(*k).and_then(Value::as_str))
        .find(|v| !v.is_empty())
        .map(|v| v.split(' ').next().unwrap_or("").to_string())
        .unwrap_or_else(|| "unknown".into());
    let directive = clip(&clean(&directive), 40);
    let mut blocked = blocked_source(r.get(blocked_key));
    if blocked == "inline" {
        let sample = r.get(sample_key).and_then(Value::as_str).unwrap_or("");
        if let Some((_, name)) = KNOWN_SHELL_SCRIPT_STARTS.iter().find(|(start, _)| sample.starts_with(start)) {
            blocked = format!("inline:{name}");
        }
    }
    CspViolation {
        directive: if directive.is_empty() { "unknown".into() } else { directive },
        blocked,
        path: document_path(r.get(document_key)),
        disposition: if r.get("disposition").and_then(Value::as_str) == Some("enforce") { "enforce" } else { "report" }.into(),
    }
}

/// `parseCspReports`.
pub fn parse_csp_reports(body: &str) -> Vec<CspViolation> {
    let Ok(json) = serde_json::from_str::<Value>(body) else { return Vec::new() };
    if let Some(r) = json.get("csp-report").and_then(Value::as_object) {
        return vec![violation(r, "document-uri", &["effective-directive", "violated-directive"], "blocked-uri", "script-sample")];
    }
    match json.as_array() {
        Some(items) => items
            .iter()
            .filter_map(Value::as_object)
            .filter(|r| r.get("type").and_then(Value::as_str) == Some("csp-violation"))
            .filter_map(|r| r.get("body").and_then(Value::as_object))
            .map(|b| violation(b, "documentURL", &["effectiveDirective"], "blockedURL", "sample"))
            .collect(),
        None => Vec::new(),
    }
}

/// `cspLogLine`.
pub fn csp_log_line(v: &CspViolation) -> String {
    format!("[csp] {} {} blocked={} path={}", v.disposition, v.directive, v.blocked, v.path)
}

fn empty(status: StatusCode) -> Response {
    (status, [(header::CACHE_CONTROL, "no-store")]).into_response()
}

/// `cspLogLines`: at most [`CSP_REPORT_MAX_LINES`] lines, then a count of the rest.
pub fn csp_log_lines(violations: &[CspViolation]) -> Vec<String> {
    let mut lines: Vec<String> = violations.iter().take(CSP_REPORT_MAX_LINES).map(csp_log_line).collect();
    if violations.len() > CSP_REPORT_MAX_LINES {
        lines.push(format!("[csp] {} more in the same batch", violations.len() - CSP_REPORT_MAX_LINES));
    }
    lines
}

/// `readCapped`: the body, 413 past `max` bytes (stops reading there), 400 if the client went away mid-body.
async fn read_capped(mut body: Body, max: usize) -> Result<Vec<u8>, StatusCode> {
    use http_body_util::BodyExt;
    let mut out = Vec::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|_| StatusCode::BAD_REQUEST)?;
        if let Ok(data) = frame.into_data() {
            out.extend_from_slice(&data);
            if out.len() > max {
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
        }
    }
    Ok(out)
}

/// `handleCspReport`: capped body read and parsed first; nothing to log (no violation, or only known noise) → 204 without
/// touching the database; only then the rate limit and the log.
pub async fn csp_report(State(p): State<AppState>, headers: HeaderMap, body: Body) -> Response {
    let declared = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok());
    if declared.is_some_and(|n| n > CSP_REPORT_MAX_BYTES as u64) {
        return empty(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let bytes = match read_capped(body, CSP_REPORT_MAX_BYTES).await {
        Ok(b) => b,
        Err(status) => return empty(status),
    };
    let violations: Vec<_> = parse_csp_reports(&String::from_utf8_lossy(&bytes)).into_iter().filter(|v| !is_known_noise(v)).collect();
    if violations.is_empty() {
        return empty(StatusCode::NO_CONTENT);
    }
    if let Err(e) = rate_limit(&p, &format!("csp-report:{}", client_ip(&headers)), CSP_REPORTS_PER_WINDOW, CSP_REPORT_WINDOW).await {
        if e.code() == Some(ErrorCode::RATE_LIMITED) {
            return empty(StatusCode::TOO_MANY_REQUESTS);
        }
        return e.into_response();
    }
    for line in csp_log_lines(&violations) {
        eprintln!("{line}");
    }
    empty(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_both_formats_and_redacts() {
        let one = json!({"csp-report": {"document-uri": "https://onlycase.fr/aide?reset=SECRET", "effective-directive": "script-src-elem", "blocked-uri": "inline", "script-sample": "SAMPLE"}});
        assert_eq!(
            parse_csp_reports(&one.to_string()),
            vec![CspViolation { directive: "script-src-elem".into(), blocked: "inline".into(), path: "/aide".into(), disposition: "report".into() }]
        );
        let batch = json!([
            {"type": "csp-violation", "body": {"documentURL": "https://onlycase.fr/creators/lena?ref=AB", "effectiveDirective": "img-src", "blockedURL": "https://evil.example:8443/p.gif?c=SECRET", "disposition": "enforce"}},
            {"type": "deprecation", "body": {"id": "x"}},
        ]);
        let v = parse_csp_reports(&batch.to_string());
        assert_eq!(v.len(), 1);
        assert_eq!(csp_log_line(&v[0]), "[csp] enforce img-src blocked=https://evil.example:8443 path=/creators/lena");
        for body in ["", "not json", "null", "42", "{}", r#"{"csp-report": "x"}"#, "[1, null, {}]"] {
            assert!(parse_csp_reports(body).is_empty(), "{body}");
        }
    }

    #[test]
    fn names_reacts_known_shell_script_by_its_sample() {
        let report = |sample: &str| json!({"csp-report": {"document-uri": "https://onlycase.fr/fr/aide", "effective-directive": "script-src-elem", "blocked-uri": "inline", "script-sample": sample}}).to_string();
        assert_eq!(csp_log_line(&parse_csp_reports(&report("$RB=[];$RV=function(a){$RT=performance"))[0]), "[csp] report script-src-elem blocked=inline:react-shell path=/fr/aide");
        assert_eq!(parse_csp_reports(&report("alert(1)//$RB=[];$RV=function"))[0].blocked, "inline");
        let batch = json!([{"type": "csp-violation", "body": {"documentURL": "https://onlycase.fr/", "effectiveDirective": "script-src-elem", "blockedURL": "inline", "sample": "$RB=[];$RV=function(a)"}}]);
        assert_eq!(parse_csp_reports(&batch.to_string())[0].blocked, "inline:react-shell");
    }

    #[test]
    fn keeps_only_origins_schemes_keywords_and_paths() {
        let s = |v: &str| Some(Value::String(v.into()));
        assert_eq!(blocked_source(s("https://cdn.example/a/b.js?token=SECRET").as_ref()), "https://cdn.example");
        assert_eq!(blocked_source(s("data:image/png;base64,AAAA").as_ref()), "data:");
        assert_eq!(blocked_source(s("blob:https://onlycase.fr/1234").as_ref()), "blob:");
        assert_eq!(blocked_source(s("trusted-types-sink").as_ref()), "trusted-types-sink");
        assert_eq!(blocked_source(s("not a url").as_ref()), "invalid");
        assert_eq!(blocked_source(None), "none");
        assert_eq!(document_path(s("https://onlycase.fr/?reset=SECRET").as_ref()), "/");
        assert_eq!(document_path(s("https://onlycase.fr/x/9f8e7d6c5b4a39281706/y").as_ref()), "/x/:id/y");
        assert_eq!(document_path(s(&format!("https://onlycase.fr/{}", "a".repeat(500))).as_ref()), "/:id");
        assert_eq!(document_path(s(&format!("https://onlycase.fr/x/{}", "a/".repeat(80))).as_ref()).chars().count(), 121);
        assert_eq!(document_path(s("https://onlycase.fr/reset/abcdefghijklmnop%20qrs/x").as_ref()), "/reset/:id/x");
        assert_eq!(document_path(s("https://onlycase.fr/t/eyJh.eyJz.sig/x").as_ref()), "/t/:id/x");
        assert_eq!(document_path(s("https://onlycase.fr/legal/cgu").as_ref()), "/legal/cgu");
        assert_eq!(document_path(s("about:blank").as_ref()), "about:");
    }

    #[test]
    fn names_nexts_shell_scripts_as_known_noise() {
        let report = |sample: &str| json!({"csp-report": {"document-uri": "https://onlycase.fr/", "effective-directive": "script-src-elem", "blocked-uri": "inline", "script-sample": sample}}).to_string();
        for sample in ["self.__next_f.push([1,\"1:\\\"$Sreact.fr", "(self.__next_f=self.__next_f||[]).push(", "(globalThis[\"TURBOPACK\"] || (globalThis"] {
            let v = &parse_csp_reports(&report(sample))[0];
            assert_eq!((v.blocked.as_str(), is_known_noise(v)), ("inline:next-shell", true), "{sample}");
        }
        assert!(!is_known_noise(&parse_csp_reports(&report("x"))[0]));
        assert!(KNOWN_SHELL_SCRIPT_STARTS.iter().all(|(start, _)| start.len() <= 40));
    }

    #[test]
    fn logs_at_most_ten_lines_then_counts_the_rest() {
        let v = CspViolation { directive: "script-src".into(), blocked: "inline".into(), path: "/".into(), disposition: "report".into() };
        let mut want = vec!["[csp] report script-src blocked=inline path=/".to_string(); 10];
        want.push("[csp] 2 more in the same batch".into());
        assert_eq!(csp_log_lines(&vec![v.clone(); 12]), want);
        assert_eq!(csp_log_lines(&[v]), vec!["[csp] report script-src blocked=inline path=/".to_string()]);
        assert!(csp_log_lines(&[]).is_empty());
    }
}
