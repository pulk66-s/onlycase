//! Sessions (`src/server/session.ts`): a random token in the `oc_session` cookie, only its SHA-256 in the database.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::NaiveDateTime;
use rand::RngCore;
use sha2::{Digest, Sha256};

use crate::db::new_id;
use crate::error::Result;
use crate::users::{User, USER_COLUMNS};
use crate::Platform;

pub const SESSION_DAYS: i64 = 30;

/// `sha256(s)` in hexadecimal.
pub fn sha256(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

/// `newToken()`: 32 random bytes, base64url without padding.
pub fn new_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// `sameSecret(a, b)`: constant-time equality of two secrets (`timingSafeEqual`); different lengths are refused up front.
pub fn same_secret(a: &str, b: &str) -> bool {
    use subtle::ConstantTimeEq;
    a.len() == b.len() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

pub async fn create_session(p: &Platform, user_id: &str) -> Result<(String, NaiveDateTime)> {
    create_session_with(p, user_id, None).await
}

/// `createSession(userId, twoFactorAt)`: `two_factor_at`, the sign-in passed two-factor authentication (its code step).
pub async fn create_session_with(p: &Platform, user_id: &str, two_factor_at: Option<NaiveDateTime>) -> Result<(String, NaiveDateTime)> {
    let token = new_token();
    let now = p.now();
    let expires_at = now + chrono::Duration::days(SESSION_DAYS);
    sqlx::query(r#"INSERT INTO "Session" ("id", "tokenHash", "userId", "expiresAt", "createdAt", "twoFactorAt") VALUES ($1, $2, $3, $4, $5, $6)"#)
        .bind(new_id())
        .bind(sha256(&token))
        .bind(user_id)
        .bind(expires_at)
        .bind(now)
        .bind(two_factor_at)
        .execute(&p.pool)
        .await?;
    Ok((token, expires_at))
}

/// A session of the request (`currentSession`): its id, when it was opened, whether it passed two-factor authentication.
#[derive(Debug, Clone, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub created_at: NaiveDateTime,
    pub two_factor_at: Option<NaiveDateTime>,
}

/// The session behind a token (expired or not), or `None`.
pub async fn find_session(p: &Platform, token: &str) -> Result<Option<SessionInfo>> {
    Ok(sqlx::query_as(r#"SELECT "id", "createdAt", "twoFactorAt" FROM "Session" WHERE "tokenHash" = $1"#).bind(sha256(token)).fetch_optional(&p.pool).await?)
}

/// Session user, or `None` if the token is unknown or expired (an expired session is deleted).
pub async fn find_session_user(p: &Platform, token: &str) -> Result<Option<User>> {
    let row: Option<(String, NaiveDateTime)> = sqlx::query_as(r#"SELECT "id", "expiresAt" FROM "Session" WHERE "tokenHash" = $1"#)
        .bind(sha256(token))
        .fetch_optional(&p.pool)
        .await?;
    let Some((session_id, expires_at)) = row else { return Ok(None) };
    if expires_at <= p.now() {
        let _ = sqlx::query(r#"DELETE FROM "Session" WHERE "id" = $1"#).bind(&session_id).execute(&p.pool).await;
        return Ok(None);
    }
    Ok(sqlx::query_as::<_, User>(&format!(r#"SELECT {USER_COLUMNS} FROM "User" u JOIN "Session" s ON s."userId" = u."id" WHERE s."id" = $1"#))
        .bind(&session_id)
        .fetch_optional(&p.pool)
        .await?)
}

pub async fn delete_session(p: &Platform, token: &str) -> Result<()> {
    sqlx::query(r#"DELETE FROM "Session" WHERE "tokenHash" = $1"#).bind(sha256(token)).execute(&p.pool).await?;
    Ok(())
}
