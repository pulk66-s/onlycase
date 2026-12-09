//! HTTP layer shared by every router (`src/server/http.ts`).
//!
//! - An [`Error`] renders as `{ error: { code, message } }` (or `INVALID_BODY` with `issues`) with its status.
//! - [`localize`] (middleware) translates that message into the request's language (`oc_locale` cookie), like
//!   `errorResponse(e, req)`.
//! - [`same_origin`] (middleware) is the CSRF check of `handle()`.
//! - Request bodies are read capped, like `readJson(req)` (src/server/request-body.ts, [`crate::request_body`]): over the
//!   cap 413 `PAYLOAD_TOO_LARGE`, a body that is not JSON 400 `INVALID_JSON`.

use axum::extract::Request;
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{json, Value};

use crate::error::{Error, Issue, Vars};
use crate::request_body::BodyBytes;
use crate::i18n::{locale_of, translate};

/// What [`localize`] needs to translate an error response.
#[derive(Clone)]
struct Localizable {
    code: &'static str,
    template: String,
    vars: Vars,
}

#[derive(Clone)]
struct LocalizableIssues(Vec<Issue>);

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        match self {
            Error::App { code, template, vars } => {
                let status = StatusCode::from_u16(code.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
                let message = crate::i18n::interpolate(&template, &vars);
                let mut res = (status, Json(json!({ "error": { "code": code.as_str(), "message": message } }))).into_response();
                res.extensions_mut().insert(Localizable { code: code.as_str(), template, vars });
                res
            }
            Error::InvalidBody(issues) => {
                let mut res = (StatusCode::BAD_REQUEST, Json(json!({ "error": { "code": "INVALID_BODY", "issues": issues } }))).into_response();
                res.extensions_mut().insert(LocalizableIssues(issues));
                res
            }
            other => {
                eprintln!("{other:?}");
                (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": { "code": "INTERNAL" } }))).into_response()
            }
        }
    }
}

/// Middleware: error messages in the request's language (among the always-on languages).
pub async fn localize(req: Request, next: Next) -> Response {
    let locale = locale_of(req.headers());
    localized(locale, next.run(req).await)
}

/// [`localize`] with the languages on offer right now (`errorResponse(e, req, await enabledLocales())`): a language behind
/// a flag counts while its flag is on. The flags are only read when some language is gated.
pub async fn localize_offered(axum::extract::State(p): axum::extract::State<crate::AppState>, req: Request, next: Next) -> Response {
    let locale = match crate::i18n::enabled_locales(&p.flags).await {
        Ok(enabled) => crate::i18n::locale_of_enabled(req.headers(), &enabled),
        Err(_) => locale_of(req.headers()),
    };
    localized(locale, next.run(req).await)
}

fn localized(locale: crate::Locale, res: Response) -> Response {
    if let Some(l) = res.extensions().get::<Localizable>().cloned() {
        let status = res.status();
        let message = translate(locale, &l.template, &l.vars);
        let mut out = (status, Json(json!({ "error": { "code": l.code, "message": message } }))).into_response();
        copy_headers(res.headers(), out.headers_mut());
        return out;
    }
    if let Some(LocalizableIssues(issues)) = res.extensions().get::<LocalizableIssues>().cloned() {
        let issues: Vec<Issue> = issues.into_iter().map(|i| Issue { message: translate(locale, &i.message, &Vars::new()), ..i }).collect();
        let mut out = (StatusCode::BAD_REQUEST, Json(json!({ "error": { "code": "INVALID_BODY", "issues": issues } }))).into_response();
        copy_headers(res.headers(), out.headers_mut());
        return out;
    }
    res
}

fn copy_headers(from: &HeaderMap, to: &mut HeaderMap) {
    for (k, v) in from {
        if k != header::CONTENT_LENGTH && k != header::CONTENT_TYPE {
            to.append(k.clone(), v.clone());
        }
    }
}

/// `new URL(raw).host`: `host[:port]` (default port left out, host lowercased), `""` for a URL without a host
/// (`mailto:`, `file:`), `None` when `new URL` would throw.
pub fn url_host(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw).ok()?;
    let Some(host) = url.host_str().filter(|h| !h.is_empty()) else { return Some(String::new()) };
    Some(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    })
}

/// HTTP whitespace that `Headers` strips around a header value (tab, line feed, carriage return, space).
fn trim_http_whitespace(v: &str) -> &str {
    v.trim_matches(|c| matches!(c, '\t' | '\n' | '\r' | ' '))
}

/// The `Cookie` header as Node hands it to Next: every `Cookie` header joined with `"; "`, trimmed.
pub fn cookie_header(headers: &HeaderMap) -> Option<String> {
    let values: Vec<&str> = headers.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).collect();
    if values.is_empty() {
        return None;
    }
    Some(trim_http_whitespace(&values.join("; ")).to_string())
}

/// `req.headers.get(name)` for a single-valued header: the value with surrounding HTTP whitespace removed.
pub fn header(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get(name).and_then(|v| v.to_str().ok()).map(|v| trim_http_whitespace(v).to_string())
}

/// `assertSameOrigin`: a state-changing request must come from our own site (CSRF protection on top of SameSite=Lax).
/// The allowed hosts are the request's `Host` and `APP_URL`'s host; an origin that does not parse counts as `""`. As in
/// Node, an `APP_URL` that `new URL` rejects makes the check itself fail (500), but only once an `Origin` is present.
pub fn assert_same_origin(method: &Method, headers: &HeaderMap, app_url: Option<&str>) -> Result<(), Error> {
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return Ok(());
    }
    let origin = header(headers, header::ORIGIN.as_str()).unwrap_or_default();
    if origin.is_empty() {
        return Ok(());
    }
    let host = header(headers, header::HOST.as_str());
    let app_host = match app_url.filter(|u| !u.is_empty()) {
        Some(u) => Some(url_host(u).ok_or_else(|| Error::internal(format!("Invalid URL: {u}")))?),
        None => None,
    };
    let origin_host = url_host(&origin).unwrap_or_default();
    if Some(&origin_host) == host.as_ref() || Some(&origin_host) == app_host.as_ref() {
        Ok(())
    } else {
        Err(Error::msg(crate::ErrorCode::FORBIDDEN_ORIGIN, "Origin not allowed"))
    }
}

/// Routes the Next.js app does not wrap in `handle()`: they make their own origin check (and answer in their own
/// format), so the common layer leaves them alone: `access-requests/decide`, which answers with an HTML page, and
/// `csp-report`, which browsers post with whatever Origin (none, `null`) and which changes no state.
pub const ORIGIN_CHECK_EXEMPT: &[&str] = &["/api/access-requests/decide", "/api/csp-report"];

/// Middleware form of [`assert_same_origin`] (`APP_URL` from the settings), skipping [`ORIGIN_CHECK_EXEMPT`].
pub async fn same_origin(axum::extract::State(p): axum::extract::State<crate::AppState>, req: Request, next: Next) -> Response {
    if ORIGIN_CHECK_EXEMPT.contains(&req.uri().path()) {
        return next.run(req).await;
    }
    if let Err(e) = assert_same_origin(req.method(), req.headers(), p.settings.var("APP_URL")) {
        return e.into_response();
    }
    next.run(req).await
}

/// Wraps a router with the layers every route of `handle()` gets: origin check, then translated errors.
pub fn with_common_layers(router: axum::Router<crate::AppState>, state: crate::AppState) -> axum::Router {
    router.layer(axum::middleware::from_fn_with_state(state.clone(), same_origin)).layer(axum::middleware::from_fn_with_state(state.clone(), localize_offered)).with_state(state)
}

/// `readJson(req)` (src/server/request-body.ts): the parsed body; 413 `PAYLOAD_TOO_LARGE` when a [`CappedBody`] was over
/// its cap, 400 `INVALID_JSON` when the body is not JSON. A leading UTF-8 BOM is dropped, as `TextDecoder` does.
///
/// [`CappedBody`]: crate::request_body::CappedBody
pub fn json_body(body: &impl BodyBytes) -> Result<Value, Error> {
    let bytes = body.body_bytes()?;
    serde_json::from_slice(strip_bom(bytes)).map_err(|_| Error::msg(crate::ErrorCode::INVALID_JSON, "The request body is not valid JSON."))
}

/// `readOptionalJson(req)`: for a route whose body is optional, anything that is not JSON reads as `{}`; an oversized body
/// is still refused.
pub fn optional_json_body(body: &impl BodyBytes) -> Result<Value, Error> {
    let bytes = body.body_bytes()?;
    Ok(serde_json::from_slice(strip_bom(bytes)).unwrap_or_else(|_| serde_json::json!({})))
}

fn strip_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(b"\xEF\xBB\xBF".as_slice()).unwrap_or(bytes)
}

/// `Number(s)` for a string (`z.coerce.number()`): `None` stands for `NaN`. Trimmed like `String.prototype.trim`; empty
/// is 0; `0x`/`0o`/`0b` prefixes (unsigned); `Infinity` with an optional sign; otherwise a decimal literal
/// (`[+-]digits[.digits][e[+-]digits]`, `.5` and `5.` allowed). Anything else (`inf`, `1_000`, `1,5`…) is `NaN`.
pub fn js_number(s: &str) -> Option<f64> {
    let t = crate::text::js_trim(s);
    if t.is_empty() {
        return Some(0.0);
    }
    let radix = match t.get(..2) {
        Some("0x" | "0X") => 16,
        Some("0o" | "0O") => 8,
        Some("0b" | "0B") => 2,
        _ => 0,
    };
    if radix != 0 {
        let digits = &t[2..];
        if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
            return None;
        }
        return Some(match u128::from_str_radix(digits, radix) {
            Ok(n) => n as f64,
            Err(_) => digits.chars().fold(0.0, |acc, c| acc * f64::from(radix) + f64::from(c.to_digit(radix).unwrap())),
        });
    }
    let (sign, body) = match t.as_bytes()[0] {
        b'+' => (1.0, &t[1..]),
        b'-' => (-1.0, &t[1..]),
        _ => (1.0, t),
    };
    if body == "Infinity" {
        return Some(sign * f64::INFINITY);
    }
    let bytes = body.as_bytes();
    let mut i = 0;
    let int_digits = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
    i += int_digits;
    let mut frac_digits = 0;
    if bytes.get(i) == Some(&b'.') {
        i += 1;
        frac_digits = bytes[i..].iter().take_while(|b| b.is_ascii_digit()).count();
        i += frac_digits;
    }
    if int_digits + frac_digits == 0 {
        return None;
    }
    if matches!(bytes.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(bytes.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        let exp_digits = bytes[i..].iter().take_while(|b| b.is_ascii_digit()).count();
        if exp_digits == 0 {
            return None;
        }
        i += exp_digits;
    }
    if i != bytes.len() {
        return None;
    }
    // Rust's parser wants a digit before the dot or a dot-free mantissa; normalise ".5" and "5.".
    let mut normalised = String::with_capacity(body.len() + 2);
    if int_digits == 0 {
        normalised.push('0');
    }
    normalised.push_str(body);
    let n: f64 = normalised.replace(".e", ".0e").replace(".E", ".0E").trim_end_matches('.').parse().ok()?;
    Some(sign * n)
}

/// A JSON number that is an integer (`z.int()` accepts 2.0 as well as 2).
pub fn as_int(v: &Value) -> Option<i64> {
    let f = v.as_f64()?;
    (f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0).then_some(f as i64)
}

/// The JSON response of a serializable value.
pub fn json<T: serde::Serialize>(value: &T) -> Response {
    Json(value).into_response()
}
