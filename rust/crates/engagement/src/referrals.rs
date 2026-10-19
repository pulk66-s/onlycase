//! Referrals, offered by the platform (`src/server/referrals.ts`). Every member has a personal link (/?ref=CODE). The
//! account created through it remembers its referrer; once its email address is verified, the referrer earns
//! REFERRAL_CREDITS referral credits (up to MAX_REWARDED_REFERRALS referred accounts). One credit opens any case for free:
//! a normal fair draw recorded as a free purchase (provider "referral"). Feature flag "referrals".

use chrono::NaiveDateTime;
use economy::draw::{fulfill_in_tx, REFERRAL_PROVIDER};
use economy::limit::assert_not_self_excluded;
use platform::db::new_id;
use platform::time::iso;
use platform::{Error, ErrorCode, Flag, Platform, Result};
use serde::Serialize;
use sqlx::PgConnection;

use crate::rules::referral::{new_referral_code, normalize_referral_code, MAX_REWARDED_REFERRALS, REFERRAL_CREDITS};
use crate::subscriptions::OpenResult;
use crate::util::{assert_client_seed_bound, case_available, check_key, check_quantity};

/// Cookie keeping the code of the referral link a visitor came through, until they create their account.
pub const REFERRAL_COOKIE: &str = "oc_ref";
pub const REFERRAL_COOKIE_DAYS: i64 = 30;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Referrer {
    pub id: String,
    pub username: String,
}

/// `referrerByCode`: the member a code belongs to, if they can still refer someone (account open, not banned) and
/// referrals are on.
pub async fn referrer_by_code(p: &Platform, raw: Option<&str>) -> Result<Option<Referrer>> {
    let Some(code) = normalize_referral_code(raw) else { return Ok(None) };
    if !p.flags.is_enabled(Flag::Referrals).await? {
        return Ok(None);
    }
    let row: Option<(String, String)> = sqlx::query_as(
        r#"SELECT "id", "username" FROM "User" WHERE "referralCode" = $1 AND "bannedAt" IS NULL AND "deletedAt" IS NULL LIMIT 1"#,
    )
    .bind(&code)
    .fetch_optional(&p.pool)
    .await?;
    Ok(row.map(|(id, username)| Referrer { id, username }))
}

/// `referrerForSignup`: the referral link the account came through, otherwise the one its closed-beta access request came
/// through. `conn` reads the access request (the caller's transaction, like the TS `db` argument).
pub async fn referrer_for_signup(p: &Platform, conn: &mut PgConnection, email: &str, code: Option<&str>) -> Result<Option<String>> {
    if let Some(by_code) = referrer_by_code(p, code).await? {
        return Ok(Some(by_code.id));
    }
    if !p.flags.is_enabled(Flag::Referrals).await? {
        return Ok(None);
    }
    let referrer: Option<Option<String>> =
        sqlx::query_scalar(r#"SELECT "referrerId" FROM "AccessRequest" WHERE "email" = $1"#).bind(email).fetch_optional(conn).await?;
    Ok(referrer.flatten())
}

/// `rewardReferral`: rewards the referrer of a newly verified account; nothing for an account without a referrer, not
/// verified yet, or already rewarded. Lock order: referrer's User → Referral.
pub async fn reward_referral(p: &Platform, referee_id: &str) -> Result<bool> {
    let referee: Option<(Option<String>, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "referredById", "emailVerifiedAt" FROM "User" WHERE "id" = $1"#).bind(referee_id).fetch_optional(&p.pool).await?;
    let Some((Some(referrer_id), Some(_))) = referee else { return Ok(false) };
    if !p.flags.is_enabled(Flag::Referrals).await? {
        return Ok(false);
    }
    let mut tx = p.pool.begin().await?;
    // Referrer lock: two referees verified at once can't both take the last rewarded place.
    let referrer: Option<(Option<NaiveDateTime>, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "bannedAt", "deletedAt" FROM "User" WHERE "id" = $1 FOR UPDATE"#).bind(&referrer_id).fetch_optional(&mut *tx).await?;
    match referrer {
        Some((None, None)) => {}
        _ => return Ok(false),
    }
    let rewarded: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Referral" WHERE "referrerId" = $1"#).bind(&referrer_id).fetch_one(&mut *tx).await?;
    if rewarded >= MAX_REWARDED_REFERRALS {
        return Ok(false);
    }
    let created = sqlx::query(r#"INSERT INTO "Referral" ("id", "referrerId", "refereeId", "credits", "createdAt") VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING"#)
        .bind(new_id())
        .bind(&referrer_id)
        .bind(referee_id)
        .bind(REFERRAL_CREDITS)
        .bind(p.now())
        .execute(&mut *tx)
        .await?;
    if created.rows_affected() == 0 {
        return Ok(false);
    }
    sqlx::query(r#"UPDATE "User" SET "referralCredits" = "referralCredits" + $2 WHERE "id" = $1"#).bind(&referrer_id).bind(REFERRAL_CREDITS).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(true)
}

/// `ensureReferralCode`: the member's code, created the first time it is asked for (only set while still empty, so two
/// first visits at once end up with the same code; a code already taken is drawn again).
pub async fn ensure_referral_code(p: &Platform, user_id: &str) -> Result<String> {
    for _ in 0..5 {
        let code: Option<String> = sqlx::query_scalar(r#"SELECT "referralCode" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
        if let Some(code) = code {
            return Ok(code);
        }
        match sqlx::query(r#"UPDATE "User" SET "referralCode" = $2 WHERE "id" = $1 AND "referralCode" IS NULL"#).bind(user_id).bind(new_referral_code()).execute(&p.pool).await {
            Ok(_) => {}
            Err(e) => {
                let e = Error::from(e);
                if !e.is_unique_violation() {
                    return Err(e);
                }
            }
        }
    }
    Err(Error::msg(ErrorCode::INVALID_INPUT, "Couldn't create your referral link, try again."))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Referee {
    pub username: String,
    pub joined_at: String,
    pub credits: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyReferrals {
    pub code: String,
    pub link: String,
    pub credits: i32,
    pub credits_per_referral: i32,
    pub rewarded: i64,
    pub max_rewarded: i64,
    pub referees: Vec<Referee>,
}

/// `getMyReferrals`: the member's link, credits, and the accounts created through it (newest first, 50 at most).
pub async fn get_my_referrals(p: &Platform, user_id: &str) -> Result<MyReferrals> {
    let code = ensure_referral_code(p, user_id).await?;
    let credits: i32 = sqlx::query_scalar(r#"SELECT "referralCredits" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    let referees: Vec<(String, NaiveDateTime, Option<i32>)> = sqlx::query_as(
        r#"SELECT u."username", u."createdAt", r."credits" FROM "User" u LEFT JOIN "Referral" r ON r."refereeId" = u."id"
           WHERE u."referredById" = $1 AND u."deletedAt" IS NULL ORDER BY u."createdAt" DESC LIMIT 50"#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    let rewarded: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Referral" WHERE "referrerId" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    Ok(MyReferrals {
        link: format!("{}/?ref={code}", mail::app_url(p)),
        code,
        credits,
        credits_per_referral: REFERRAL_CREDITS,
        rewarded,
        max_rewarded: MAX_REWARDED_REFERRALS,
        referees: referees.into_iter().map(|(username, joined, credits)| Referee { username, joined_at: iso::format(&joined), credits }).collect(),
    })
}

/// `openWithReferralCredits`: opens `quantity` cases of any drop with referral credits. Idempotent per key.
/// Lock order: User → Purchase → …
pub async fn open_with_referral_credits(p: &Platform, user_id: &str, case_slug: &str, quantity: i64, idempotency_key: &str) -> Result<OpenResult> {
    check_quantity(quantity)?;
    check_key(idempotency_key)?;
    if let Some(previous) = replay_opening(p, user_id, case_slug, idempotency_key).await? {
        return Ok(previous);
    }
    assert_client_seed_bound(&mut *p.pool.acquire().await?, user_id).await?;
    match open_tx(p, user_id, case_slug, quantity as i32, idempotency_key).await {
        Err(e) if e.is_unique_violation() => match replay_opening(p, user_id, case_slug, idempotency_key).await? {
            Some(again) => Ok(again),
            None => Err(e),
        },
        other => other,
    }
}

async fn open_tx(p: &Platform, user_id: &str, case_slug: &str, quantity: i32, idempotency_key: &str) -> Result<OpenResult> {
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let user: Option<(Option<NaiveDateTime>, Option<NaiveDateTime>, i32)> =
        sqlx::query_as(r#"SELECT "ageVerifiedAt", "selfExcludedUntil", "referralCredits" FROM "User" WHERE "id" = $1 FOR UPDATE"#)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
    let (age, excluded, credits) = user.ok_or(Error::app(ErrorCode::UNAUTHENTICATED))?;
    p.flags.assert_age_verified(age).await?;
    assert_not_self_excluded(excluded, now)?;
    if credits < quantity {
        return Err(Error::msg(ErrorCode::NO_CREDITS, "Not enough referral credits left."));
    }
    let kase: Option<(String, bool, String, bool, String)> = sqlx::query_as(
        r#"SELECT c."id", c."active", s."status"::text, cr."active", cr."userId" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId"
           JOIN "Creator" cr ON cr."id" = s."creatorId" WHERE c."slug" = $1"#,
    )
    .bind(case_slug)
    .fetch_optional(&mut *tx)
    .await?;
    let (case_id, case_active, status, creator_active, creator_user_id) = kase.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if !case_available(case_active, &status, creator_active) {
        return Err(Error::app(ErrorCode::CASE_UNAVAILABLE));
    }
    if creator_user_id == user_id {
        return Err(Error::msg(ErrorCode::OWN_CASE, "You can't open your own drops with referral credits."));
    }
    sqlx::query(r#"UPDATE "User" SET "referralCredits" = "referralCredits" - $2 WHERE "id" = $1"#).bind(user_id).bind(quantity).execute(&mut *tx).await?;
    let purchase_id = new_id();
    sqlx::query(
        r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "status", "paidAt", "createdAt")
           VALUES ($1, $2, $3, $4, 0, $5, $6, 'PAID', $7, $7)"#,
    )
    .bind(&purchase_id)
    .bind(user_id)
    .bind(&case_id)
    .bind(quantity)
    .bind(REFERRAL_PROVIDER)
    .bind(idempotency_key)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    let result = fulfill_in_tx(&mut tx, p, &purchase_id).await?;
    tx.commit().await?;
    Ok(OpenResult { result, credits: credits - quantity })
}

async fn replay_opening(p: &Platform, user_id: &str, case_slug: &str, idempotency_key: &str) -> Result<Option<OpenResult>> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        r#"SELECT p."id", p."provider", c."slug" FROM "Purchase" p JOIN "Case" c ON c."id" = p."caseId" WHERE p."userId" = $1 AND p."idempotencyKey" = $2"#,
    )
    .bind(user_id)
    .bind(idempotency_key)
    .fetch_optional(&p.pool)
    .await?;
    let Some((id, provider, slug)) = row else { return Ok(None) };
    if provider != REFERRAL_PROVIDER || slug != case_slug {
        return Err(Error::app(ErrorCode::IDEMPOTENCY_CONFLICT));
    }
    let mut tx = p.pool.begin().await?;
    let result = fulfill_in_tx(&mut tx, p, &id).await?;
    tx.commit().await?;
    let credits: i32 = sqlx::query_scalar(r#"SELECT "referralCredits" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    Ok(Some(OpenResult { result, credits }))
}
