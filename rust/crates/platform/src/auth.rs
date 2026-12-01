//! The signed-in member (`src/server/auth.ts`, `src/server/super-admin.ts`).

use axum::http::{HeaderMap, HeaderValue};

use crate::error::{Error, ErrorCode, Result};
use crate::session::{create_session, delete_session, find_session_user, SESSION_DAYS};
use crate::users::User;
use crate::Platform;

pub const SESSION_COOKIE: &str = "oc_session";

/// Value of a cookie of the request (`cookies().get(name)?.value`), parsed like Next.js does: pairs split on `;` followed
/// by spaces, name = everything before the first `=` (not trimmed), a pair without `=` has the value `"true"`, values
/// are `decodeURIComponent`-ed (a pair whose value does not decode is skipped), and the **last** pair of a name wins.
pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = crate::http::cookie_header(headers)?;
    let mut found = None;
    for pair in split_cookie_pairs(&raw) {
        if pair.is_empty() {
            continue;
        }
        let (key, value) = match pair.find('=') {
            Some(i) => (&pair[..i], Some(&pair[i + 1..])),
            None => (pair, None),
        };
        if key != name {
            continue;
        }
        match value {
            None => found = Some("true".to_string()),
            Some(v) => {
                if let Some(decoded) = decode_uri_component(v) {
                    found = Some(decoded);
                }
            }
        }
    }
    found
}

/// `cookie.split(/; */)`.
fn split_cookie_pairs(raw: &str) -> Vec<&str> {
    let mut pairs = Vec::new();
    let mut rest = raw;
    while let Some(i) = rest.find(';') {
        pairs.push(&rest[..i]);
        rest = rest[i + 1..].trim_start_matches(' ');
    }
    pairs.push(rest);
    pairs
}

/// `decodeURIComponent`: `None` where it would throw a `URIError` (bad escape or invalid UTF-8).
pub fn decode_uri_component(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok().filter(|_| hex.chars().all(|c| c.is_ascii_hexdigit()))?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Attributes in the order Next.js writes them: `Path`, `Expires`, `Max-Age`, `Secure` (production), `HttpOnly`,
/// `SameSite=lax`.
fn session_cookie(p: &Platform, value: &str, expires: Option<chrono::NaiveDateTime>, max_age: i64) -> HeaderValue {
    let mut attrs = vec!["Path=/".to_string()];
    if let Some(e) = expires {
        attrs.push(format!("Expires={}", e.and_utc().format("%a, %d %b %Y %H:%M:%S GMT")));
    }
    attrs.push(format!("Max-Age={max_age}"));
    if p.production() {
        attrs.push("Secure".into());
    }
    attrs.push("HttpOnly".into());
    attrs.push("SameSite=lax".into());
    HeaderValue::from_str(&format!("{SESSION_COOKIE}={value}; {}", attrs.join("; "))).expect("valid cookie")
}

/// `startSession`: opens a session and returns the `Set-Cookie` header (httpOnly, SameSite=Lax, 30 days; Next derives
/// `Expires` from `Max-Age`).
pub async fn start_session(p: &Platform, user_id: &str) -> Result<HeaderValue> {
    let (token, _) = create_session(p, user_id).await?;
    let expires = p.now() + chrono::Duration::seconds(SESSION_DAYS * 86_400);
    Ok(session_cookie(p, &token, Some(expires), SESSION_DAYS * 86_400))
}

/// `endSession`: deletes the session (when the cookie has one) and returns the `Set-Cookie` header that clears it
/// (`Max-Age=0`, no `Expires`, as Next writes it).
pub async fn end_session(p: &Platform, headers: &HeaderMap) -> Result<HeaderValue> {
    if let Some(token) = cookie(headers, SESSION_COOKIE).filter(|t| !t.is_empty()) {
        delete_session(p, &token).await?;
    }
    Ok(session_cookie(p, "", None, 0))
}

/// `isSuperAdmin(email)`.
pub fn is_super_admin(p: &Platform, email: &str) -> bool {
    p.settings.super_admin_email().is_some_and(|admin| crate::text::js_trim(email).to_lowercase() == admin)
}

/// `mayModerate(user)`: ADMIN, and the super admin when one is configured.
pub fn may_moderate(p: &Platform, user: &User) -> bool {
    user.role == "ADMIN" && (p.settings.super_admin_email().is_none() || is_super_admin(p, &user.email))
}

/// `promoteIfSuperAdmin`.
pub async fn promote_if_super_admin(p: &Platform, mut user: User) -> Result<User> {
    if user.role == "ADMIN" || !is_super_admin(p, &user.email) {
        return Ok(user);
    }
    sqlx::query(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = $1"#).bind(&user.id).execute(&p.pool).await?;
    user.role = "ADMIN".into();
    Ok(user)
}

/// `demoteOtherAdmins` (start-up): every ADMIN other than the super admin goes back to CREATOR (active creator
/// profile) or USER. Returns how many were demoted.
pub async fn demote_other_admins(p: &Platform) -> Result<usize> {
    let Some(admin) = p.settings.super_admin_email() else { return Ok(0) };
    let others: Vec<(String, Option<bool>)> = sqlx::query_as(
        r#"SELECT u."id", c."active" FROM "User" u LEFT JOIN "Creator" c ON c."userId" = u."id" WHERE u."role" = 'ADMIN' AND u."email" <> $1"#,
    )
    .bind(&admin)
    .fetch_all(&p.pool)
    .await?;
    for (id, active) in &others {
        let role = if active == &Some(true) { "CREATOR" } else { "USER" };
        sqlx::query(r#"UPDATE "User" SET "role" = $2::"Role" WHERE "id" = $1"#).bind(id).bind(role).execute(&p.pool).await?;
    }
    Ok(others.len())
}

tokio::task_local! {
    /// Set by [`current_user`] when the request's session cookie names a session the server no longer knows; read by
    /// [`forget_stale_session`], which scopes it to one request.
    static STALE_SESSION: std::cell::Cell<bool>;
}

/// `getCurrentUser`: valid session, verified email, not banned (the super admin promoted on the way), else `None`.
///
/// A session cookie the server no longer knows (expired, revoked, deleted account) is cleared on the response by
/// [`forget_stale_session`] (`jar.set(SESSION_COOKIE, "", { maxAge: 0 })` in Node): while `oc_session` is set, the
/// bare-path rewrites keep a visitor on English instead of following their browser. A session that exists but whose
/// member may not sign in (unverified, banned) is kept.
pub async fn current_user(p: &Platform, headers: &HeaderMap) -> Result<Option<User>> {
    let Some(token) = cookie(headers, SESSION_COOKIE).filter(|t| !t.is_empty()) else { return Ok(None) };
    match find_session_user(p, &token).await? {
        Some(user) if user.email_verified_at.is_some() && user.banned_at.is_none() => Ok(Some(promote_if_super_admin(p, user).await?)),
        Some(_) => Ok(None),
        None => {
            // Outside a request (a direct call), there is no response to clear the cookie on.
            let _ = STALE_SESSION.try_with(|stale| stale.set(true));
            Ok(None)
        }
    }
}

/// Middleware (in [`crate::http::with_common_layers`]): when [`current_user`] met a stale session cookie during the
/// request, the response clears it (`Max-Age=0`, as `endSession` writes it), unless the handler set `oc_session` itself
/// (a new session: in Node the later `set` of the cookie jar wins).
pub async fn forget_stale_session(
    axum::extract::State(p): axum::extract::State<crate::AppState>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let (stale, mut res) = STALE_SESSION
        .scope(std::cell::Cell::new(false), async {
            let res = next.run(req).await;
            (STALE_SESSION.with(|stale| stale.get()), res)
        })
        .await;
    let sets_session = res.headers().get_all(axum::http::header::SET_COOKIE).iter().any(|v| v.as_bytes().starts_with(format!("{SESSION_COOKIE}=").as_bytes()));
    if stale && !sets_session {
        res.headers_mut().append(axum::http::header::SET_COOKIE, session_cookie(&p, "", None, 0));
    }
    res
}

/// `requireUser`.
pub async fn require_user(p: &Platform, headers: &HeaderMap) -> Result<User> {
    current_user(p, headers).await?.ok_or_else(|| Error::msg(ErrorCode::UNAUTHENTICATED, "Sign in to continue."))
}

/// `requireAdmin`: anyone else gets the same answer as for a route that does not exist.
pub async fn require_admin(p: &Platform, headers: &HeaderMap) -> Result<User> {
    let user = require_user(p, headers).await?;
    if !may_moderate(p, &user) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    Ok(user)
}

/// `requireSuperAdmin`: the SUPER_ADMIN_EMAIL account itself.
pub async fn require_super_admin(p: &Platform, headers: &HeaderMap) -> Result<User> {
    let user = require_user(p, headers).await?;
    if !is_super_admin(p, &user.email) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    Ok(user)
}

impl Platform {
    pub fn production(&self) -> bool {
        self.settings.production()
    }
}
