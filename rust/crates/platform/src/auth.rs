//! The signed-in member (`src/server/auth.ts`, `src/server/super-admin.ts`).

use axum::http::{HeaderMap, HeaderValue};

use crate::error::{Error, ErrorCode, Result};
use crate::session::{create_session_with, delete_session, find_session, find_session_user, SessionInfo, SESSION_DAYS};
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
    start_session_with(p, user_id, false).await
}

/// `startSession(userId, req, { twoFactor })`: `two_factor`, the sign-in passed its two-factor code step.
pub async fn start_session_with(p: &Platform, user_id: &str, two_factor: bool) -> Result<HeaderValue> {
    let (token, _) = create_session_with(p, user_id, two_factor.then(|| p.now())).await?;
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

/// `mayModerate(user)`: ADMIN, and the super admin when one is configured; never while the session is locked by
/// two-factor authentication (`two_factor_locked`, flag twoFactor): the moderator is a member for now.
pub fn may_moderate(p: &Platform, user: &User) -> bool {
    !user.two_factor_locked && may_moderate_role(p, user)
}

/// `mayModerate({ email, role })`: the account's role alone, whatever its session.
pub fn may_moderate_role(p: &Platform, user: &User) -> bool {
    user.role == "ADMIN" && (p.settings.super_admin_email().is_none() || is_super_admin(p, &user.email))
}

/// `requisitionAccess`: the register of requisitions, the legal holds and the exports for an authority belong to the super
/// admin only. Without SUPER_ADMIN_EMAIL: nobody in production (`missing`), any ADMIN elsewhere (`fallback`, the page warns).
/// Returns `(allowed, fallback, missing)`.
pub fn requisition_access(p: &Platform, user: &User) -> (bool, bool, bool) {
    let unset = p.settings.super_admin_email().is_none();
    let missing = unset && p.settings.production();
    (user.role == "ADMIN" && !missing && (unset || is_super_admin(p, &user.email)), unset && !missing, missing)
}

/// `hiddenInReview` (src/server/review-visibility.ts): a collection submitted for review (IN_REVIEW) has not been approved
/// yet, so its case page, odds, collection page, cover and favourites answer only its creator and the moderators; a shared
/// link can't get around the review. Drafts keep each caller's own rule. `viewer`: the signed-in member (None signed out).
pub fn hidden_in_review(p: &Platform, status: &str, creator_user_id: &str, viewer: Option<&User>) -> bool {
    status == "IN_REVIEW" && !viewer.is_some_and(|v| v.id == creator_user_id || may_moderate(p, v))
}

/// `hiddenInReview` with a bare member id (callers that only know who it is: no moderator access).
pub fn hidden_in_review_for(status: &str, creator_user_id: &str, viewer_id: &str) -> bool {
    status == "IN_REVIEW" && viewer_id != creator_user_id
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

/// `getCurrentUser`: valid session, verified email, not banned (the super admin promoted on the way), else `None`.
pub async fn current_user(p: &Platform, headers: &HeaderMap) -> Result<Option<User>> {
    Ok(current_user_or_stale(p, headers).await?.0)
}

/// `getCurrentUser({ clearStaleCookie: true })`, for `GET /api/me` only: [`current_user`], plus, when the cookie names a
/// session the server no longer knows (expired, revoked, deleted account), the `Set-Cookie` header that clears it
/// (`Max-Age=0`, as `endSession` writes it). While `oc_session` is set, the bare-path rewrites keep a visitor on English
/// instead of following their browser. A session that exists but whose member may not sign in (unverified, banned) is
/// kept. Only that bootstrap call clears it: on any route, a request still in flight with the old token after a
/// password change or a new sign-in could land after the new cookie and delete it.
pub async fn current_user_or_stale(p: &Platform, headers: &HeaderMap) -> Result<(Option<User>, Option<HeaderValue>)> {
    let Some(token) = cookie(headers, SESSION_COOKIE).filter(|t| !t.is_empty()) else { return Ok((None, None)) };
    match find_session_user(p, &token).await? {
        Some(user) if user.email_verified_at.is_some() && user.banned_at.is_none() && user.deleted_at.is_none() => {
            let mut member = promote_if_super_admin(p, user).await?;
            // Flag twoFactor: a moderator whose session did not pass 2FA has member rights only.
            if may_moderate(p, &member) && moderation_locked(p, &member.id, &token).await? {
                member.two_factor_locked = true;
            }
            Ok((Some(member), None))
        }
        Some(_) => Ok((None, None)),
        None => Ok((None, Some(session_cookie(p, "", None, 0)))),
    }
}

/// `requireUser`.
pub async fn require_user(p: &Platform, headers: &HeaderMap) -> Result<User> {
    current_user(p, headers).await?.ok_or_else(|| Error::msg(ErrorCode::UNAUTHENTICATED, "Sign in to continue."))
}

/// `requireAdmin`: anyone else gets the same answer as for a route that does not exist. While the `twoFactor` flag is on, a
/// moderator without two-factor authentication gets TWO_FACTOR_REQUIRED (403), which sends them to set it up.
pub async fn require_admin(p: &Platform, headers: &HeaderMap) -> Result<User> {
    let user = require_user(p, headers).await?;
    if !may_moderate_role(p, &user) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    if user.two_factor_locked {
        return Err(two_factor_required(p, &user.id).await?);
    }
    Ok(user)
}

/// `requireRequisitionAccess`: requisitions, legal holds and exports (see [`requisition_access`]); two-factor
/// authentication as for [`require_admin`].
pub async fn require_requisition_access(p: &Platform, headers: &HeaderMap) -> Result<User> {
    let user = require_user(p, headers).await?;
    if !requisition_access(p, &user).0 {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    if user.two_factor_locked {
        return Err(two_factor_required(p, &user.id).await?);
    }
    Ok(user)
}

/// `requireSuperAdmin`: the SUPER_ADMIN_EMAIL account itself; two-factor authentication as for [`require_admin`].
pub async fn require_super_admin(p: &Platform, headers: &HeaderMap) -> Result<User> {
    let user = require_user(p, headers).await?;
    if !is_super_admin(p, &user.email) {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    if user.two_factor_locked {
        return Err(two_factor_required(p, &user.id).await?);
    }
    Ok(user)
}

/// `hasTwoFactor(userId)`: two-factor authentication is on (enrolment confirmed).
pub async fn has_two_factor(p: &Platform, user_id: &str) -> Result<bool> {
    Ok(sqlx::query_scalar(r#"SELECT EXISTS (SELECT 1 FROM "TwoFactor" WHERE "userId" = $1 AND "enabledAt" IS NOT NULL)"#).bind(user_id).fetch_one(&p.pool).await?)
}

/// `moderationLocked(userId, tokenHash)` (src/server/two-factor.ts): flag on, and the session did not pass two-factor
/// authentication (or the account has none any more).
pub async fn moderation_locked(p: &Platform, user_id: &str, token: &str) -> Result<bool> {
    if !p.flags.is_enabled(crate::Flag::TwoFactor).await? {
        return Ok(false);
    }
    let passed = find_session(p, token).await?.is_some_and(|s| s.two_factor_at.is_some());
    Ok(!passed || !has_two_factor(p, user_id).await?)
}

/// `twoFactorRequired(userId)`: TWO_FACTOR_REQUIRED, to set 2FA up or to sign in again with the code.
pub async fn two_factor_required(p: &Platform, user_id: &str) -> Result<Error> {
    Ok(if has_two_factor(p, user_id).await? {
        Error::msg(ErrorCode::TWO_FACTOR_REQUIRED, "Log in again with your two-factor code to use the moderation tools.")
    } else {
        Error::msg(
            ErrorCode::TWO_FACTOR_REQUIRED,
            "Moderators must turn on two-factor authentication first: Profile → Account settings → Two-factor authentication.",
        )
    })
}

/// `currentSession()`: the request's session (cookie), or `None`.
pub async fn current_session(p: &Platform, headers: &HeaderMap) -> Result<Option<SessionInfo>> {
    let Some(token) = cookie(headers, SESSION_COOKIE).filter(|t| !t.is_empty()) else { return Ok(None) };
    find_session(p, &token).await
}

impl Platform {
    pub fn production(&self) -> bool {
        self.settings.production()
    }
}
