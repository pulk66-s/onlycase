//! `Set-Cookie` headers written exactly like Next.js writes them (`cookies().set(...)` → `stringifyCookie`): the value
//! goes through `encodeURIComponent`; attributes in the order `Path`, `Expires`, `Max-Age`, `Secure`, `HttpOnly`,
//! `SameSite`; a non-zero `maxAge` also gets an `Expires` (now + maxAge); `Path` defaults to `/`.

use axum::http::HeaderValue;
use chrono::NaiveDateTime;

#[derive(Debug, Clone, Default)]
pub struct CookieOptions<'a> {
    pub path: Option<&'a str>,
    pub max_age: Option<i64>,
    pub secure: bool,
    pub http_only: bool,
    pub same_site: Option<&'a str>,
}

/// JavaScript `encodeURIComponent`.
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `Date.prototype.toUTCString()`.
pub fn utc_string(t: &NaiveDateTime) -> String {
    t.and_utc().format("%a, %d %b %Y %H:%M:%S GMT").to_string()
}

pub fn next_cookie(name: &str, value: &str, o: &CookieOptions<'_>, now: NaiveDateTime) -> HeaderValue {
    let mut attrs = vec![format!("Path={}", o.path.unwrap_or("/"))];
    if let Some(max_age) = o.max_age.filter(|m| *m != 0) {
        attrs.push(format!("Expires={}", utc_string(&(now + chrono::Duration::milliseconds(max_age * 1000)))));
    }
    if let Some(max_age) = o.max_age {
        attrs.push(format!("Max-Age={max_age}"));
    }
    if o.secure {
        attrs.push("Secure".into());
    }
    if o.http_only {
        attrs.push("HttpOnly".into());
    }
    if let Some(s) = o.same_site {
        attrs.push(format!("SameSite={s}"));
    }
    HeaderValue::from_str(&format!("{name}={}; {}", encode_uri_component(value), attrs.join("; "))).expect("valid cookie")
}
