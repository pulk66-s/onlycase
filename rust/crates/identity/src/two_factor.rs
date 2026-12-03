//! Two-factor authentication (`src/server/two-factor.ts`, flag `twoFactor`, off by default): TOTP secrets encrypted
//! with `TWO_FACTOR_KEY` (AES-256-GCM, the model releases' `seal`), activation by a first code with 10 single-use
//! recovery codes, the pending sign-in (`TwoFactorChallenge`, token in the `oc_2fa` cookie), codes accepted for the
//! current 30-second step ±1 and only after the last accepted step (no replay), and the super admin's reset.
//! The moderators' gate is per session (`Session.twoFactorAt`, `platform::auth::moderation_locked`). Turning it on or off
//! needs the password again (or, without one, a session opened less than 10 minutes ago); turning it on signs out the
//! account's other sessions.

use std::time::Duration;

use catalog::release_crypto::{load_named_keyring, open, seal, Keyring};
use chrono::NaiveDateTime;
use platform::db::new_id;
use platform::password::verify_password;
use platform::ratelimit::rate_limit;
use platform::session::{new_token, sha256, SessionInfo};
use platform::users::User;
use platform::{Error, ErrorCode, Flag, Platform, Result};
use serde_json::{json, Value};

use crate::totp::{
    base32_encode, is_recovery_code, is_totp_code, match_step, new_recovery_code, new_secret, normalize_code, otpauth_uri, recovery_hash, RECOVERY_CODES,
};

pub const CHALLENGE_TTL_MS: i64 = 10 * 60_000;
pub const CODE_ATTEMPTS_PER_ACCOUNT: i64 = 8;
/// On top of the 8 per 15 minutes: at most 30 code attempts per account and per day.
pub const CODE_ATTEMPTS_PER_ACCOUNT_PER_DAY: i64 = 30;
pub const CODE_ATTEMPTS_PER_IP: i64 = 30;
/// Turning 2FA on or off without a password (Google account): the session must be this recent.
pub const REAUTH_WINDOW_MS: i64 = 10 * 60_000;
pub const WINDOW: Duration = Duration::from_secs(900);
const DAY: Duration = Duration::from_secs(86_400);

/// `twoFactorKeyring()`: TWO_FACTOR_KEY, and TWO_FACTOR_KEYS_PREVIOUS for reading only.
pub fn two_factor_keyring(p: &Platform) -> Keyring {
    load_named_keyring(&p.settings, "TWO_FACTOR_KEY", "TWO_FACTOR_KEYS_PREVIOUS")
}

fn secret_aad(key_id: &str, user_id: &str) -> Vec<u8> {
    ["onlycase-2fa-secret-v1", key_id, user_id].join("\n").into_bytes()
}

fn unavailable() -> Error {
    Error::msg(
        ErrorCode::TWO_FACTOR_UNAVAILABLE,
        "Two-factor authentication is not available right now (no encryption key is configured on the server). Try again later.",
    )
}

fn invalid_code() -> Error {
    Error::msg(ErrorCode::INVALID_CODE, "Invalid code. Check your authenticator app (or use a recovery code) and try again.")
}

fn invalid_input(message: &str) -> Error {
    Error::msg(ErrorCode::INVALID_INPUT, message)
}

/// `encryptSecret`: `(keyId, sealed secret)` under the current key.
pub fn encrypt_secret(secret: &[u8], user_id: &str, keyring: &Keyring) -> Result<(String, Vec<u8>)> {
    let key = keyring.current.as_ref().ok_or_else(unavailable)?;
    Ok((key.id.clone(), seal(key.key(), secret, &secret_aad(&key.id, user_id))))
}

/// `decryptSecret`: `None` when the key is unknown or anything fails to authenticate.
pub fn decrypt_secret(key_id: &str, sealed: &[u8], user_id: &str, keyring: &Keyring) -> Option<Vec<u8>> {
    let key = keyring.get(key_id)?;
    open(key.key(), sealed, &secret_aad(key_id, user_id)).ok()
}

/// `needsSecondFactor(userId)`: flag on and 2FA on.
pub async fn needs_second_factor(p: &Platform, user_id: &str) -> Result<bool> {
    Ok(p.flags.is_enabled(Flag::TwoFactor).await? && platform::auth::has_two_factor(p, user_id).await?)
}

/// `limitAccountCodeAttempts(userId)`: 8 per 15 minutes and 30 per day.
pub async fn limit_account_code_attempts(p: &Platform, user_id: &str) -> Result<()> {
    rate_limit(p, &format!("2fa:{user_id}"), CODE_ATTEMPTS_PER_ACCOUNT, WINDOW).await?;
    rate_limit(p, &format!("2fa-day:{user_id}"), CODE_ATTEMPTS_PER_ACCOUNT_PER_DAY, DAY).await
}

/// `limitCodeAttempts(req, userId)`: per address, then per account.
pub async fn limit_code_attempts(p: &Platform, ip: &str, user_id: &str) -> Result<()> {
    rate_limit(p, &format!("2fa-ip:{ip}"), CODE_ATTEMPTS_PER_IP, WINDOW).await?;
    limit_account_code_attempts(p, user_id).await
}

/// `assertFirstPasswordAllowed(userId, session)`: flag on and no password yet (Google account): the first password needs
/// a session opened less than 10 minutes ago, as turning 2FA on does. Flag off, or a password already set: nothing.
pub async fn assert_first_password_allowed(p: &Platform, user_id: &str, session: Option<&SessionInfo>) -> Result<()> {
    if !p.flags.is_enabled(Flag::TwoFactor).await? {
        return Ok(());
    }
    let hash: Option<Option<String>> = sqlx::query_scalar(r#"SELECT "passwordHash" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    if matches!(hash, Some(None)) {
        assert_reauthenticated(p, user_id, None, session).await?;
    }
    Ok(())
}

/// `assertReauthenticated(userId, password, session)`: the password again, or, for an account without one (Google), a
/// session opened less than 10 minutes ago; REAUTHENTICATION_REQUIRED (403) otherwise.
pub async fn assert_reauthenticated(p: &Platform, user_id: &str, password: Option<&str>, session: Option<&SessionInfo>) -> Result<()> {
    let hash: Option<Option<String>> = sqlx::query_scalar(r#"SELECT "passwordHash" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    if let Some(hash) = hash.flatten() {
        if !verify_password(password.unwrap_or(""), Some(&hash)).await {
            return Err(Error::msg(ErrorCode::REAUTHENTICATION_REQUIRED, "Incorrect password."));
        }
        return Ok(());
    }
    let fresh = session.is_some_and(|s| (p.now() - s.created_at).num_milliseconds() <= REAUTH_WINDOW_MS);
    if !fresh {
        return Err(Error::msg(
            ErrorCode::REAUTHENTICATION_REQUIRED,
            "For your security, log in again, then change two-factor authentication within 10 minutes.",
        ));
    }
    Ok(())
}

/// `twoFactorStatus(user)`.
pub async fn two_factor_status(p: &Platform, user: &User) -> Result<Value> {
    let enabled_at: Option<Option<NaiveDateTime>> =
        sqlx::query_scalar(r#"SELECT "enabledAt" FROM "TwoFactor" WHERE "userId" = $1"#).bind(&user.id).fetch_optional(&p.pool).await?;
    let enabled_at = enabled_at.flatten();
    let left: i64 = if enabled_at.is_some() {
        sqlx::query_scalar(r#"SELECT count(*) FROM "TwoFactorRecoveryCode" WHERE "userId" = $1 AND "usedAt" IS NULL"#).bind(&user.id).fetch_one(&p.pool).await?
    } else {
        0
    };
    Ok(json!({
        "enabled": enabled_at.is_some(),
        "enabledAt": enabled_at.as_ref().map(platform::time::iso::format),
        "recoveryCodesLeft": left,
        "available": two_factor_keyring(p).current.is_some(),
        "required": platform::auth::may_moderate_role(p, user),
    }))
}

/// `startEnrolment(user)`: a new secret, waiting for its first code; `{ secret, uri }`. One statement: an enabled secret
/// is never overwritten (the upsert only updates a row that is still pending).
pub async fn start_enrolment(p: &Platform, user: &User) -> Result<Value> {
    let keyring = two_factor_keyring(p);
    if keyring.current.is_none() {
        return Err(unavailable());
    }
    let secret = new_secret();
    let (key_id, sealed) = encrypt_secret(&secret, &user.id, &keyring)?;
    let written = sqlx::query(
        r#"INSERT INTO "TwoFactor" ("userId", "secret", "keyId", "enabledAt", "lastStep", "createdAt") VALUES ($1, $2, $3, NULL, NULL, $4)
           ON CONFLICT ("userId") DO UPDATE SET "secret" = EXCLUDED."secret", "keyId" = EXCLUDED."keyId", "lastStep" = NULL, "createdAt" = EXCLUDED."createdAt"
           WHERE "TwoFactor"."enabledAt" IS NULL"#,
    )
    .bind(&user.id)
    .bind(&sealed)
    .bind(&key_id)
    .bind(p.now())
    .execute(&p.pool)
    .await?
    .rows_affected();
    if written != 1 {
        return Err(invalid_input("Two-factor authentication is already on."));
    }
    Ok(json!({ "secret": base32_encode(&secret), "uri": otpauth_uri(&secret, &user.email) }))
}

/// `stepOf`: the time step a TOTP code matches for this sealed secret (current ±1).
fn step_of(user_id: &str, key_id: &str, sealed: &[u8], code: &str, keyring: &Keyring, now_ms: i64) -> Result<Option<i64>> {
    let Some(mut secret) = decrypt_secret(key_id, sealed, user_id, keyring) else { return Err(unavailable()) };
    let step = match_step(&secret, code, now_ms);
    secret.fill(0);
    Ok(step)
}

/// `acceptTotp`: checks a code of an active 2FA and burns its step.
async fn accept_totp(p: &Platform, user_id: &str, code: &str, keyring: &Keyring, now_ms: i64) -> Result<bool> {
    let row: Option<(Vec<u8>, String)> =
        sqlx::query_as(r#"SELECT "secret", "keyId" FROM "TwoFactor" WHERE "userId" = $1 AND "enabledAt" IS NOT NULL"#).bind(user_id).fetch_optional(&p.pool).await?;
    let Some((sealed, key_id)) = row else { return Ok(false) };
    let Some(step) = step_of(user_id, &key_id, &sealed, code, keyring, now_ms)? else { return Ok(false) };
    let updated = sqlx::query(
        r#"UPDATE "TwoFactor" SET "lastStep" = $2 WHERE "userId" = $1 AND "enabledAt" IS NOT NULL AND ("lastStep" IS NULL OR "lastStep" < $2)"#,
    )
    .bind(user_id)
    .bind(step)
    .execute(&p.pool)
    .await?
    .rows_affected();
    Ok(updated == 1)
}

/// `acceptRecoveryCode`: single use.
async fn accept_recovery_code(p: &Platform, user_id: &str, code: &str) -> Result<bool> {
    let updated = sqlx::query(r#"UPDATE "TwoFactorRecoveryCode" SET "usedAt" = $3 WHERE "userId" = $1 AND "codeHash" = $2 AND "usedAt" IS NULL"#)
        .bind(user_id)
        .bind(recovery_hash(code))
        .bind(p.now())
        .execute(&p.pool)
        .await?
        .rows_affected();
    Ok(updated == 1)
}

/// `checkSecondFactor(userId, code)`: a TOTP code or a recovery code of an active 2FA, else INVALID_CODE.
pub async fn check_second_factor(p: &Platform, user_id: &str, raw: &str) -> Result<()> {
    check_second_factor_at(p, user_id, raw, &two_factor_keyring(p), p.clock.now_millis()).await
}

pub async fn check_second_factor_at(p: &Platform, user_id: &str, raw: &str, keyring: &Keyring, now_ms: i64) -> Result<()> {
    let code = normalize_code(raw);
    let ok = if is_totp_code(&code) {
        accept_totp(p, user_id, &code, keyring, now_ms).await?
    } else if is_recovery_code(&code) {
        accept_recovery_code(p, user_id, &code).await?
    } else {
        false
    };
    if ok {
        Ok(())
    } else {
        Err(invalid_code())
    }
}

/// `confirmEnrolment(userId, code, sessionId)`: 2FA on; the 10 recovery codes (the only time they are shown). The step is
/// burnt and `enabledAt` set by one conditional update on the very secret the code was checked against. `session_id`:
/// the session it is done from, marked as passed 2FA; the account's other sessions are signed out (API tokens are kept).
pub async fn confirm_enrolment(p: &Platform, user_id: &str, raw: &str, session_id: Option<&str>) -> Result<Vec<String>> {
    let code = normalize_code(raw);
    if !is_totp_code(&code) {
        return Err(invalid_code());
    }
    let row: Option<(Vec<u8>, String, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "secret", "keyId", "enabledAt" FROM "TwoFactor" WHERE "userId" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let (sealed, key_id) = match row {
        None => return Err(invalid_input("Start the setup again: no two-factor setup is in progress.")),
        Some((_, _, Some(_))) => return Err(invalid_input("Two-factor authentication is already on.")),
        Some((sealed, key_id, None)) => (sealed, key_id),
    };
    let Some(step) = step_of(user_id, &key_id, &sealed, &code, &two_factor_keyring(p), p.clock.now_millis())? else { return Err(invalid_code()) };
    let codes: Vec<String> = (0..RECOVERY_CODES).map(|_| new_recovery_code()).collect();
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let enabled = sqlx::query(
        r#"UPDATE "TwoFactor" SET "lastStep" = $2, "enabledAt" = $3
           WHERE "userId" = $1 AND "enabledAt" IS NULL AND "keyId" = $4 AND "secret" = $5 AND ("lastStep" IS NULL OR "lastStep" < $2)"#,
    )
    .bind(user_id)
    .bind(step)
    .bind(now)
    .bind(&key_id)
    .bind(&sealed)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if enabled != 1 {
        return Err(invalid_code());
    }
    sqlx::query(r#"DELETE FROM "TwoFactorRecoveryCode" WHERE "userId" = $1"#).bind(user_id).execute(&mut *tx).await?;
    for c in &codes {
        sqlx::query(r#"INSERT INTO "TwoFactorRecoveryCode" ("id", "userId", "codeHash", "createdAt") VALUES ($1, $2, $3, $4)"#)
            .bind(new_id())
            .bind(user_id)
            .bind(recovery_hash(c))
            .bind(now)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(r#"DELETE FROM "Session" WHERE "userId" = $1 AND "id" IS DISTINCT FROM $2"#).bind(user_id).bind(session_id).execute(&mut *tx).await?;
    if let Some(id) = session_id {
        sqlx::query(r#"UPDATE "Session" SET "twoFactorAt" = $3 WHERE "id" = $1 AND "userId" = $2"#).bind(id).bind(user_id).bind(now).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(codes)
}

/// `disableTwoFactor(userId, code)`: with a current code (or a recovery code); everything is deleted.
pub async fn disable_two_factor(p: &Platform, user_id: &str, raw: &str) -> Result<()> {
    if !platform::auth::has_two_factor(p, user_id).await? {
        return Err(invalid_input("Two-factor authentication is not on."));
    }
    check_second_factor(p, user_id, raw).await?;
    remove_two_factor(p, user_id).await?;
    Ok(())
}

async fn remove_two_factor(p: &Platform, user_id: &str) -> Result<bool> {
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"DELETE FROM "TwoFactorRecoveryCode" WHERE "userId" = $1"#).bind(user_id).execute(&mut *tx).await?;
    sqlx::query(r#"DELETE FROM "TwoFactorChallenge" WHERE "userId" = $1"#).bind(user_id).execute(&mut *tx).await?;
    let removed = sqlx::query(r#"DELETE FROM "TwoFactor" WHERE "userId" = $1"#).bind(user_id).execute(&mut *tx).await?.rows_affected();
    tx.commit().await?;
    Ok(removed > 0)
}

/// `resetTwoFactor(adminId, userId)`: the super admin's reset, journaled (RESET_TWO_FACTOR). Whether there was any.
pub async fn reset_two_factor(p: &Platform, admin_id: &str, user_id: &str) -> Result<bool> {
    let username: Option<String> = sqlx::query_scalar(r#"SELECT "username" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let Some(username) = username else { return Err(Error::app(ErrorCode::NOT_FOUND)) };
    let removed = remove_two_factor(p, user_id).await?;
    if removed {
        let mut conn = p.pool.acquire().await?;
        platform::audit::log(&mut conn, Some(admin_id), "RESET_TWO_FACTOR", "user", user_id, &username, None, p.now()).await?;
    }
    Ok(removed)
}

/// `createChallenge(userId, method)`: a pending sign-in; the token for the `oc_2fa` cookie. Expired ones are swept.
pub async fn create_challenge(p: &Platform, user_id: &str, method: &str) -> Result<String> {
    let now = p.now();
    sqlx::query(r#"DELETE FROM "TwoFactorChallenge" WHERE "expiresAt" < $1 OR "userId" = $2"#).bind(now).bind(user_id).execute(&p.pool).await?;
    let token = new_token();
    sqlx::query(r#"INSERT INTO "TwoFactorChallenge" ("id", "tokenHash", "userId", "method", "expiresAt", "createdAt") VALUES ($1, $2, $3, $4, $5, $6)"#)
        .bind(new_id())
        .bind(sha256(&token))
        .bind(user_id)
        .bind(method)
        .bind(now + chrono::Duration::milliseconds(CHALLENGE_TTL_MS))
        .bind(now)
        .execute(&p.pool)
        .await?;
    Ok(token)
}

fn expired_sign_in() -> Error {
    Error::msg(ErrorCode::INVALID_TOKEN, "Your sign-in has expired. Log in again.")
}

/// A pending sign-in: `(id, userId, method)`.
pub struct Challenge {
    pub id: String,
    pub user_id: String,
    pub method: String,
}

/// `findChallenge(token)`.
pub async fn find_challenge(p: &Platform, token: Option<&str>) -> Result<Challenge> {
    let Some(token) = token.filter(|t| !t.is_empty()) else { return Err(expired_sign_in()) };
    let row: Option<(String, String, String, NaiveDateTime)> =
        sqlx::query_as(r#"SELECT "id", "userId", "method", "expiresAt" FROM "TwoFactorChallenge" WHERE "tokenHash" = $1"#).bind(sha256(token)).fetch_optional(&p.pool).await?;
    match row {
        Some((id, user_id, method, expires_at)) if expires_at > p.now() => Ok(Challenge { id, user_id, method }),
        _ => Err(expired_sign_in()),
    }
}

/// `consumeChallenge(id, userId)`: once; the account must still be allowed to sign in.
pub async fn consume_challenge(p: &Platform, id: &str, user_id: &str) -> Result<()> {
    let deleted = sqlx::query(r#"DELETE FROM "TwoFactorChallenge" WHERE "id" = $1"#).bind(id).execute(&p.pool).await?.rows_affected();
    if deleted != 1 {
        return Err(expired_sign_in());
    }
    let allowed: Option<bool> = sqlx::query_scalar(
        r#"SELECT "emailVerifiedAt" IS NOT NULL AND "bannedAt" IS NULL AND "deletedAt" IS NULL FROM "User" WHERE "id" = $1"#,
    )
    .bind(user_id)
    .fetch_optional(&p.pool)
    .await?;
    if allowed != Some(true) {
        return Err(expired_sign_in());
    }
    Ok(())
}
