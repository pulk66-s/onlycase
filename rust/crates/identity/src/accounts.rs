//! Accounts (`src/server/accounts.ts`): sign-up, email verification, sign-in, password reset, Google sign-in, development
//! accounts.

use chrono::NaiveDateTime;
use economy::company::terms_version_for;
use mail::{app_url, mails, send_mail};
use platform::background::in_background;
use platform::password::{assert_strong_password, hash_password, verify_password};
use platform::session::{new_token, sha256};
use platform::text::js_trim;
use platform::users::{User, USER_COLUMNS};
use platform::{AppState, Error, ErrorCode, Flag, Locale, Platform, Result};
use rand::Rng;

use crate::access_requests::{assert_may_register, claim_invitation, invitation, mark_access_used, spawn_beta_welcome};
use crate::users::{create_user, violated_constraint, NewUser};

const VERIFY_TTL_MS: i64 = 24 * 3_600_000;
const RESET_TTL_MS: i64 = 3_600_000;

/// `normalizeEmail`.
pub fn normalize_email(e: &str) -> String {
    js_trim(e).to_lowercase()
}

/// `AGE_VERIFICATION=mock` (never in production): an account that declared being an adult and whose email is verified
/// counts as age-verified.
pub fn age_mock(p: &Platform) -> bool {
    p.settings.is("AGE_VERIFICATION", "mock") && !p.settings.production()
}

/// An address was just verified: its referrer earns their credits. A failure never blocks the sign-up or the sign-in.
async fn reward_referrer(p: &Platform, user_id: &str) {
    if let Err(e) = engagement::referrals::reward_referral(p, user_id).await {
        eprintln!("referral reward failed {e:?}");
    }
}

fn invalid_link() -> Error {
    Error::msg(ErrorCode::INVALID_TOKEN, "This link is invalid or has expired.")
}

async fn find_user_by_email(p: &Platform, email: &str) -> Result<Option<User>> {
    Ok(sqlx::query_as(&format!(r#"SELECT {USER_COLUMNS} FROM "User" u WHERE u."email" = $1"#)).bind(email).fetch_optional(&p.pool).await?)
}

async fn find_user_by_id(p: &Platform, id: &str) -> Result<User> {
    Ok(sqlx::query_as(&format!(r#"SELECT {USER_COLUMNS} FROM "User" u WHERE u."id" = $1"#)).bind(id).fetch_one(&p.pool).await?)
}

/// `issueToken`: replaces the user's unused tokens of this purpose by a new one.
async fn issue_token(p: &Platform, user_id: &str, purpose: &str, ttl_ms: i64) -> Result<String> {
    let token = new_token();
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"DELETE FROM "EmailToken" WHERE "userId" = $1 AND "purpose" = $2::"EmailTokenPurpose" AND "usedAt" IS NULL"#)
        .bind(user_id)
        .bind(purpose)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        r#"INSERT INTO "EmailToken" ("id", "userId", "purpose", "tokenHash", "expiresAt", "createdAt") VALUES ($1, $2, $3::"EmailTokenPurpose", $4, $5, $6)"#,
    )
    .bind(platform::db::new_id())
    .bind(user_id)
    .bind(purpose)
    .bind(sha256(&token))
    .bind(now + chrono::Duration::milliseconds(ttl_ms))
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(token)
}

/// `consumeToken`: the token's user, once (a second use, an expired or a wrong-purpose token is `INVALID_TOKEN`).
async fn consume_token(p: &Platform, token: &str, purpose: &str) -> Result<String> {
    let row: Option<(String, String, String, Option<NaiveDateTime>, NaiveDateTime)> =
        sqlx::query_as(r#"SELECT "id", "userId", "purpose"::text, "usedAt", "expiresAt" FROM "EmailToken" WHERE "tokenHash" = $1"#)
            .bind(sha256(token))
            .fetch_optional(&p.pool)
            .await?;
    let now = p.now();
    let Some((id, user_id, row_purpose, used_at, expires_at)) = row else { return Err(invalid_link()) };
    if row_purpose != purpose || used_at.is_some() || expires_at <= now {
        return Err(invalid_link());
    }
    let claimed = sqlx::query(r#"UPDATE "EmailToken" SET "usedAt" = $2 WHERE "id" = $1 AND "usedAt" IS NULL"#).bind(&id).bind(now).execute(&p.pool).await?;
    if claimed.rows_affected() == 0 {
        return Err(invalid_link());
    }
    Ok(user_id)
}

async fn send_verification(p: &Platform, user_id: &str, email: &str, locale: &str) -> Result<()> {
    let token = issue_token(p, user_id, "VERIFY_EMAIL", VERIFY_TTL_MS).await?;
    let link = format!("{}/api/auth/verify-email?token={token}", app_url(p));
    send_mail(p, mails::verify(email, &link, platform::i18n::as_locale(Some(locale)))).await
}

/// `sendVerificationLater`: the verification email, sent after the answer, so its timing and failures never depend on the
/// address.
fn send_verification_later(p: &AppState, user_id: &str, email: &str, locale: &str) {
    let (p, user_id, email, locale) = (p.clone(), user_id.to_string(), email.to_string(), locale.to_string());
    in_background("verification email", async move { send_verification(&p, &user_id, &email, &locale).await });
}

#[derive(Debug, Clone, Default)]
pub struct SignUp<'a> {
    pub email: &'a str,
    pub username: &'a str,
    pub password: &'a str,
    pub accept_terms: bool,
    pub adult: bool,
    pub locale: Option<Locale>,
    pub invite_token: Option<&'a str>,
    /// Code of the referral link the person came through (cookie), if any.
    pub referral_code: Option<&'a str>,
}

/// `register`: creates an account. Returns the new user's id when it is ready to use right away (created from a beta
/// invitation), or `None` when a confirmation email was sent. Same response whether or not the address already exists.
pub async fn register(p: &AppState, input: SignUp<'_>) -> Result<Option<String>> {
    if !input.accept_terms || !input.adult {
        return Err(Error::msg(ErrorCode::CONSENT_REQUIRED, "You must be 18 and accept the terms to create an account."));
    }
    if let Some(token) = input.invite_token.filter(|t| !t.is_empty()) {
        return register_invited(p, &input, token).await.map(Some);
    }
    let email = normalize_email(input.email);
    assert_strong_password(input.password, &email)?;
    // Before looking the address up: during the closed beta an unapproved address is refused whether or not it has an account.
    assert_may_register(p, &email).await?;

    if let Some(existing) = find_user_by_email(p, &email).await? {
        // Same response, status and (roughly) time as a new account, so as not to reveal which addresses have one: a taken
        // username is refused the same way, the password is hashed all the same, and the link is sent after the answer.
        let taken: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "User" WHERE "username" = $1"#).bind(input.username).fetch_optional(&p.pool).await?;
        if taken.is_some() {
            return Err(Error::msg(ErrorCode::USERNAME_TAKEN, "This username is already taken."));
        }
        hash_password(input.password).await;
        if existing.email_verified_at.is_none() && existing.password_hash.is_some() {
            send_verification_later(p, &existing.id, &existing.email, &existing.locale);
        }
        return Ok(None);
    }
    let referred_by_id = {
        let mut conn = p.pool.acquire().await?;
        engagement::referrals::referrer_for_signup(p, &mut conn, &email, input.referral_code).await?
    };
    let now = p.now();
    let user = {
        let mut conn = p.pool.acquire().await?;
        match create_user(p, &mut conn, NewUser { email: &email, username: input.username, ..Default::default() }).await {
            Ok(u) => u,
            Err(e) if e.is_unique_violation() => return Err(Error::msg(ErrorCode::USERNAME_TAKEN, "This username is already taken.")),
            Err(e) => return Err(e),
        }
    };
    let locale = input.locale.unwrap_or_default().as_str();
    sqlx::query(
        r#"UPDATE "User" SET "passwordHash" = $2, "locale" = $3, "termsAcceptedAt" = $4, "termsVersion" = $5, "adultDeclaredAt" = $4, "referredById" = $6
           WHERE "id" = $1"#,
    )
    .bind(&user.id)
    .bind(hash_password(input.password).await)
    .bind(locale)
    .bind(now)
    .bind(terms_version_for(locale))
    .bind(&referred_by_id)
    .execute(&p.pool)
    .await?;
    mark_access_used(p, &email, &user.id).await?;
    send_verification_later(p, &user.id, &user.email, locale);
    spawn_beta_welcome(p, &email);
    Ok(None)
}

/// Account created from a beta invitation: the invited address is used (whatever was typed), already verified.
async fn register_invited(p: &AppState, input: &SignUp<'_>, token: &str) -> Result<String> {
    let invite = invitation(p, token).await?.ok_or_else(|| Error::msg(ErrorCode::INVALID_TOKEN, "This invitation is invalid, already used or expired."))?;
    assert_strong_password(input.password, &invite.email)?;
    let password_hash = hash_password(input.password).await;
    let now = p.now();
    let locale = input.locale.unwrap_or_default().as_str();
    let created = async {
        let mut tx = p.pool.begin().await?;
        let (request_id, email) = claim_invitation(p, &mut tx, token).await?;
        let referred_by_id = engagement::referrals::referrer_for_signup(p, &mut tx, &email, input.referral_code).await?;
        let user = create_user(p, &mut tx, NewUser { email: &email, username: input.username, age_verified_at: age_mock(p).then_some(now), ..Default::default() }).await?;
        sqlx::query(
            r#"UPDATE "User" SET "passwordHash" = $2, "locale" = $3, "emailVerifiedAt" = $4, "termsAcceptedAt" = $4, "termsVersion" = $5,
                      "adultDeclaredAt" = $4, "referredById" = $6 WHERE "id" = $1"#,
        )
        .bind(&user.id)
        .bind(&password_hash)
        .bind(locale)
        .bind(now)
        .bind(terms_version_for(locale))
        .bind(&referred_by_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(r#"UPDATE "AccessRequest" SET "userId" = $2 WHERE "id" = $1"#).bind(&request_id).bind(&user.id).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok::<_, Error>(user.id)
    }
    .await;
    let user_id = match created {
        Ok(id) => id,
        Err(e) if e.is_unique_violation() => {
            return Err(if violated_constraint(&e).is_some_and(|c| c.contains("email")) {
                Error::msg(ErrorCode::INVALID_TOKEN, "This invitation is invalid, already used or expired.")
            } else {
                Error::msg(ErrorCode::USERNAME_TAKEN, "This username is already taken.")
            });
        }
        Err(e) => return Err(e),
    };
    reward_referrer(p, &user_id).await;
    spawn_beta_welcome(p, &invite.email);
    Ok(user_id)
}

/// `verifyEmail`: the link of the verification email.
pub async fn verify_email(p: &Platform, token: &str) -> Result<()> {
    let user_id = consume_token(p, token, "VERIFY_EMAIL").await?;
    let user = find_user_by_id(p, &user_id).await?;
    let now = p.now();
    let age = user.age_verified_at.or((age_mock(p) && user.adult_declared_at.is_some()).then_some(now));
    sqlx::query(r#"UPDATE "User" SET "emailVerifiedAt" = $2, "ageVerifiedAt" = $3 WHERE "id" = $1"#)
        .bind(&user_id)
        .bind(user.email_verified_at.unwrap_or(now))
        .bind(age)
        .execute(&p.pool)
        .await?;
    reward_referrer(p, &user_id).await;
    Ok(())
}

/// `resendVerification`: only for an unverified password account (silent otherwise); the link leaves after the answer.
pub async fn resend_verification(p: &AppState, email_raw: &str) -> Result<()> {
    if let Some(user) = find_user_by_email(p, &normalize_email(email_raw)).await? {
        if user.email_verified_at.is_none() && user.password_hash.is_some() {
            send_verification_later(p, &user.id, &user.email, &user.locale);
        }
    }
    Ok(())
}

/// `assertNotBanned`.
pub fn assert_not_banned(user: &User) -> Result<()> {
    // A closed account whose erasure waits for a legal hold keeps its address: it answers like an unknown account.
    if user.deleted_at.is_some() {
        return Err(Error::msg(ErrorCode::INVALID_CREDENTIALS, "Incorrect email or password."));
    }
    if user.banned_at.is_some() {
        return Err(Error::msg(ErrorCode::ACCOUNT_BANNED, "This account has been suspended by a moderator."));
    }
    Ok(())
}

/// `login`: the password is always checked (even for an unknown address) so timing reveals nothing.
pub async fn login(p: &Platform, email_raw: &str, password: &str) -> Result<User> {
    let user = find_user_by_email(p, &normalize_email(email_raw)).await?;
    let ok = verify_password(password, user.as_ref().and_then(|u| u.password_hash.as_deref())).await;
    let user = match user {
        Some(u) if ok => u,
        _ => return Err(Error::msg(ErrorCode::INVALID_CREDENTIALS, "Incorrect email or password.")),
    };
    assert_not_banned(&user)?;
    if user.email_verified_at.is_none() {
        return Err(Error::msg(ErrorCode::EMAIL_NOT_VERIFIED, "First confirm your email address using the link we sent you."));
    }
    Ok(user)
}

/// `requestPasswordReset`: only verified addresses get the 1-hour link. The token and the email are made after the answer,
/// so a known and an unknown address get the same status in the same time.
pub async fn request_password_reset(p: &AppState, email_raw: &str) -> Result<()> {
    let Some(user) = find_user_by_email(p, &normalize_email(email_raw)).await? else { return Ok(()) };
    if user.email_verified_at.is_none() {
        return Ok(());
    }
    let p = p.clone();
    in_background("password reset email", async move {
        let token = issue_token(&p, &user.id, "RESET_PASSWORD", RESET_TTL_MS).await?;
        send_mail(&p, mails::reset(&user.email, &format!("{}/?reset={token}", app_url(&p)), user.locale())).await
    });
    Ok(())
}

/// `resetPassword`: new password, address verified by the link, every session signed out.
pub async fn reset_password(p: &Platform, token: &str, password: &str) -> Result<()> {
    let user_id = consume_token(p, token, "RESET_PASSWORD").await?;
    let user = find_user_by_id(p, &user_id).await?;
    assert_strong_password(password, &user.email)?;
    let hash = hash_password(password).await;
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"UPDATE "User" SET "passwordHash" = $2, "emailVerifiedAt" = $3 WHERE "id" = $1"#)
        .bind(&user_id)
        .bind(hash)
        .bind(user.email_verified_at.unwrap_or(p.now()))
        .execute(&mut *tx)
        .await?;
    sqlx::query(r#"DELETE FROM "Session" WHERE "userId" = $1"#).bind(&user_id).execute(&mut *tx).await?;
    sqlx::query(r#"DELETE FROM "ApiToken" WHERE "userId" = $1"#).bind(&user_id).execute(&mut *tx).await?;
    tx.commit().await?;
    if user.email_verified_at.is_none() {
        reward_referrer(p, &user_id).await;
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoogleProfile {
    pub sub: String,
    pub email: String,
    pub email_verified: bool,
    pub name: Option<String>,
}

async fn find_user_by_google(p: &Platform, sub: &str) -> Result<Option<User>> {
    Ok(sqlx::query_as(&format!(r#"SELECT {USER_COLUMNS} FROM "User" u WHERE u."googleId" = $1"#)).bind(sub).fetch_optional(&p.pool).await?)
}

/// The username a Google sign-up starts from: the name (or the email's local part) lowercased, reduced to `[a-z0-9_]`,
/// 16 characters at most, `membre` when nothing is left.
pub fn google_username_base(name: Option<&str>, email: &str) -> String {
    let raw = name.map(str::to_string).unwrap_or_else(|| email.split('@').next().unwrap_or("").to_string()).to_lowercase();
    let kept: String = raw.chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '_').collect();
    let cut = platform::text::js_slice(&kept, 16).to_string();
    if cut.is_empty() {
        "membre".into()
    } else {
        cut
    }
}

/// `loginWithGoogle`: signs in, links or creates the account of a Google identity. `consent` = "18 years old + terms"
/// ticked (required to create an account only).
pub async fn login_with_google(p: &AppState, g: &GoogleProfile, consent: bool, referral_code: Option<&str>) -> Result<User> {
    if !g.email_verified {
        return Err(Error::msg(ErrorCode::EMAIL_NOT_VERIFIED, "Your Google address is not verified."));
    }
    let email = normalize_email(&g.email);

    if let Some(by_google) = find_user_by_google(p, &g.sub).await? {
        assert_not_banned(&by_google)?;
        return Ok(by_google);
    }

    if let Some(by_email) = find_user_by_email(p, &email).await? {
        assert_not_banned(&by_email)?;
        if by_email.google_id.as_ref().is_some_and(|id| id != &g.sub) {
            return Err(Error::msg(ErrorCode::INVALID_CREDENTIALS, "This account is linked to another Google identity."));
        }
        let now = p.now();
        // A never-verified password account may have been created by a third party with this address: its password goes.
        let linked: User = sqlx::query_as(&format!(
            r#"UPDATE "User" AS u SET "googleId" = $2, "emailVerifiedAt" = $3, "passwordHash" = $4, "ageVerifiedAt" = $5 WHERE u."id" = $1 RETURNING {USER_COLUMNS}"#
        ))
        .bind(&by_email.id)
        .bind(&g.sub)
        .bind(by_email.email_verified_at.unwrap_or(now))
        .bind(if by_email.email_verified_at.is_some() { by_email.password_hash.clone() } else { None })
        .bind(by_email.age_verified_at.or((age_mock(p) && by_email.adult_declared_at.is_some()).then_some(now)))
        .fetch_one(&p.pool)
        .await?;
        if by_email.email_verified_at.is_none() {
            reward_referrer(p, &linked.id).await;
        }
        return Ok(linked);
    }

    p.flags.require(Flag::Signups).await?;
    if !consent {
        return Err(Error::msg(ErrorCode::CONSENT_REQUIRED, "You must be 18 and accept the terms to create an account."));
    }
    assert_may_register(p, &email).await?;
    let referred_by_id = {
        let mut conn = p.pool.acquire().await?;
        engagement::referrals::referrer_for_signup(p, &mut conn, &email, referral_code).await?
    };
    let now = p.now();
    let base = google_username_base(g.name.as_deref(), &email);
    for i in 0..5 {
        let free: Option<String> = if i == 0 {
            sqlx::query_scalar(r#"SELECT "id" FROM "User" WHERE "username" = $1"#).bind(&base).fetch_optional(&p.pool).await?
        } else {
            None
        };
        let username = if i == 0 && free.is_none() { base.clone() } else { format!("{base}{}", rand::thread_rng().gen_range(1000..10000)) };
        let attempt = async {
            let user = {
                let mut conn = p.pool.acquire().await?;
                create_user(p, &mut conn, NewUser { email: &email, username: &username, ..Default::default() }).await?
            };
            // The invitation is used up by this account (User.email is unique, so it can't serve twice).
            mark_access_used(p, &email, &user.id).await?;
            let created: User = sqlx::query_as(&format!(
                r#"UPDATE "User" AS u SET "googleId" = $2, "emailVerifiedAt" = $3, "termsAcceptedAt" = $3, "termsVersion" = $4, "adultDeclaredAt" = $3,
                          "ageVerifiedAt" = $5, "referredById" = $6 WHERE u."id" = $1 RETURNING {USER_COLUMNS}"#
            ))
            .bind(&user.id)
            .bind(&g.sub)
            .bind(now)
            .bind(terms_version_for(&user.locale))
            .bind(age_mock(p).then_some(now))
            .bind(&referred_by_id)
            .fetch_one(&p.pool)
            .await?;
            Ok::<_, Error>(created)
        }
        .await;
        match attempt {
            Ok(created) => {
                reward_referrer(p, &created.id).await;
                spawn_beta_welcome(p, &email);
                return Ok(created);
            }
            Err(e) if e.is_unique_violation() => continue,
            Err(e) => return Err(e),
        }
    }
    Err(Error::msg(ErrorCode::USERNAME_TAKEN, "Couldn't create a username, try again."))
}

/// `Math.random().toString(36).slice(2, 8)`: six base-36 characters.
fn random_base36(n: usize) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut rng = rand::thread_rng();
    (0..n).map(|_| DIGITS[rng.gen_range(0..36)] as char).collect()
}

/// `createDevAccount`: development only — instant test account, email and adulthood already validated.
pub async fn create_dev_account(p: &Platform) -> Result<User> {
    if p.settings.production() {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    let id = random_base36(6);
    let now = p.now();
    let user = {
        let mut conn = p.pool.acquire().await?;
        create_user(p, &mut conn, NewUser { email: &format!("dev-{id}@onlycase.local"), username: &format!("dev_{id}"), age_verified_at: Some(now), ..Default::default() }).await?
    };
    Ok(sqlx::query_as(&format!(
        r#"UPDATE "User" AS u SET "emailVerifiedAt" = $2, "termsAcceptedAt" = $2, "termsVersion" = $3, "adultDeclaredAt" = $2 WHERE u."id" = $1 RETURNING {USER_COLUMNS}"#
    ))
    .bind(&user.id)
    .bind(now)
    .bind(terms_version_for(&user.locale))
    .fetch_one(&p.pool)
    .await?)
}
