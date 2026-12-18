//! Account deletion (`src/server/account-deletion.ts`, GDPR art. 17).
//!
//! The `User` row is kept but pseudonymised: the draw log (append-only), purchases (accounting) and moderation evidence
//! must stay consistent, and nothing that identifies the person remains. Messages are deleted unless a report relies on
//! them (their body is blanked, the report keeps its snapshot). A creator's draws are taken off sale; buyers keep what
//! they own.
//!
//! Legal hold (`moderation::legal`): the account is always closed at once, but data under an active hold is not erased
//! (GDPR art. 17(3)(b) and (e)), with the very predicate of the retention purge (`platform::legal_hold::hold_sql`): the whole
//! account when it (or its address) is held; a message or conversation covered by any hold (the other party's included),
//! with its sender's identity; the identity and identity checks when its content or connection logs are held. The erasure
//! completes once no hold remains ([`complete_deferred_erasures`], run when a hold is lifted and every day). A hold from a
//! confidential requisition or takedown: the member only sees the plain closure (`erasureDeferred` false), the journal says why.
//!
//! With the flag `retainDeletedIdentity` on, the sign-up identity is kept encrypted (`crate::identity_retention`), written at
//! closure from the row read before anything is cleared, whether or not a hold defers the erasure.

use chrono::NaiveDateTime;
use platform::audit::log;
use platform::legal_hold::hold_sql as hold;
use platform::password::verify_password;
use platform::{Error, ErrorCode, Platform, Result};

/// `deleteAccount(userId, password)`: the password is required when the account has one. Returns `erasureDeferred`.
pub async fn delete_account(p: &Platform, user_id: &str, password: Option<&str>) -> Result<bool> {
    let user: (Option<String>, Option<NaiveDateTime>, Option<NaiveDateTime>) =
        sqlx::query_as(r#"SELECT "passwordHash", "deletedAt", "bannedAt" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    let (password_hash, deleted_at, banned_at) = user;
    if deleted_at.is_some() {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    if banned_at.is_some() {
        return Err(Error::msg(ErrorCode::FORBIDDEN, "This account is suspended; contact support to delete it."));
    }
    if let Some(hash) = &password_hash {
        if !verify_password(password.unwrap_or(""), Some(hash)).await {
            return Err(Error::msg(ErrorCode::INVALID_CREDENTIALS, "Wrong password."));
        }
    }
    // Flag retainDeletedIdentity: the sign-up identity, read before the closure clears the Google link, encrypted. Never blocks.
    let retained = crate::identity_retention::prepare(p, user_id).await?;
    close_account(p, user_id, retained.as_ref()).await?;
    let (deferred, confidential) = erase_account_data(p, user_id).await?;
    // A confidential hold: the member must not learn about it.
    Ok(deferred && !confidential)
}

/// `closeAccount`, never deferred: the account can no longer be used, and nothing new happens in its name.
async fn close_account(p: &Platform, user_id: &str, retained: Option<&crate::identity_retention::Sealed>) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    let now = p.now();
    let creator_id: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Creator" WHERE "userId" = $1"#).bind(user_id).fetch_optional(&mut *tx).await?;
    economy::trades::close_open_trades(&mut tx, user_id, now).await?;
    // Two-factor authentication goes with the other credentials: nothing is left to sign in with.
    for sql in [
        r#"DELETE FROM "Session" WHERE "userId" = $1"#,
        r#"DELETE FROM "ApiToken" WHERE "userId" = $1"#,
        r#"DELETE FROM "EmailToken" WHERE "userId" = $1"#,
        r#"DELETE FROM "TwoFactorChallenge" WHERE "userId" = $1"#,
        r#"DELETE FROM "TwoFactorRecoveryCode" WHERE "userId" = $1"#,
        r#"DELETE FROM "TwoFactor" WHERE "userId" = $1"#,
    ] {
        sqlx::query(sql).bind(user_id).execute(&mut *tx).await?;
    }
    // No more renewals; the billing history stays for accounting.
    sqlx::query(r#"UPDATE "Subscription" SET "status" = 'ENDED', "endedAt" = $2, "endReason" = 'ACCOUNT_CLOSED' WHERE "userId" = $1 AND "status" <> 'ENDED'"#)
        .bind(user_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    if let Some(creator_id) = &creator_id {
        sqlx::query(r#"UPDATE "Series" SET "status" = 'ARCHIVED' WHERE "creatorId" = $1 AND "status" IN ('LIVE', 'DRAFT')"#).bind(creator_id).execute(&mut *tx).await?;
        sqlx::query(r#"UPDATE "Case" SET "active" = false WHERE "seriesId" IN (SELECT "id" FROM "Series" WHERE "creatorId" = $1)"#).bind(creator_id).execute(&mut *tx).await?;
        sqlx::query(r#"UPDATE "SubscriptionPlan" SET "active" = false WHERE "creatorId" = $1"#).bind(creator_id).execute(&mut *tx).await?;
        sqlx::query(r#"UPDATE "Creator" SET "active" = false WHERE "id" = $1"#).bind(creator_id).execute(&mut *tx).await?;
    }
    // No credential is left: no password, no Google link, no verified address (no reset link either).
    sqlx::query(r#"UPDATE "User" SET "passwordHash" = NULL, "googleId" = NULL, "emailVerifiedAt" = NULL, "deletedAt" = $2 WHERE "id" = $1"#)
        .bind(user_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    if let Some(sealed) = retained {
        crate::identity_retention::insert(&mut tx, user_id, sealed, now).await?;
    }
    tx.commit().await?;
    Ok(())
}

/* ---------- What a hold keeps of an account ($1 = the user id) ---------- */

/// `OWN_DATA`: the account's own content and connection logs (besides the account itself).
fn own_data() -> String {
    format!(
        r#"((h."entityType" = 'CONNECTION_LOGS' AND h."entityId" = $1)
  OR EXISTS (SELECT 1 FROM "Series" xs JOIN "Creator" xc ON xc."id" = xs."creatorId" WHERE xc."userId" = $1 AND {})
  OR EXISTS (SELECT 1 FROM "Photo" xp JOIN "Series" xs2 ON xs2."id" = xp."seriesId" JOIN "Creator" xc2 ON xc2."id" = xs2."creatorId" WHERE xc2."userId" = $1 AND {}))"#,
        hold::series(r#"xs."id""#),
        hold::photo(r#"xp."id""#)
    )
}
/// `OWN_CONVERSATIONS`.
fn own_conversations() -> String {
    format!(
        r#"EXISTS (SELECT 1 FROM "Conversation" xv JOIN "Creator" xvc ON xvc."id" = xv."creatorId" WHERE (xv."userId" = $1 OR xvc."userId" = $1) AND {})"#,
        hold::conversation(r#"xv."id""#)
    )
}
/// `CONFIDENTIAL`: the hold comes from a confidential requisition or takedown.
const CONFIDENTIAL: &str = r#"(EXISTS (SELECT 1 FROM "Requisition" xr WHERE xr."id" = h."requisitionId" AND xr."confidential") OR EXISTS (SELECT 1 FROM "Takedown" xt WHERE xt."id" = h."takedownId" AND xt."confidential"))"#;

async fn flag(conn: &mut sqlx::PgConnection, sql: &str, user_id: &str) -> Result<bool> {
    Ok(sqlx::query_scalar(&format!("SELECT {sql}")).bind(user_id).fetch_one(&mut *conn).await?)
}

/// `eraseAccountData`: erases the personal data of a closed account, except what an active legal hold covers (the very
/// predicate of the retention purge). Idempotent. Returns `(erasureDeferred, confidential)`.
pub async fn erase_account_data(p: &Platform, user_id: &str) -> Result<(bool, bool)> {
    let request_files = engagement::feature_requests::feature_request_files_of(p, user_id).await?;
    let mut tx = p.pool.begin().await?;
    let user: (String, String, Option<NaiveDateTime>, Option<NaiveDateTime>, Option<String>) = sqlx::query_as(
        r#"SELECT u."email", u."username", u."deletedAt", u."erasureDeferredAt", c."id" FROM "User" u LEFT JOIN "Creator" c ON c."userId" = u."id" WHERE u."id" = $1"#,
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;
    let (email, username, deleted_at, deferred_at, creator_id) = user;
    if deleted_at.is_none() {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    let was_deferred = deferred_at.is_some();
    let now = p.now();
    let account = hold::account("$1");
    let confidential = flag(&mut tx, &hold::is_held(&format!("({account} OR {} OR {}) AND {CONFIDENTIAL}", own_data(), own_conversations())), user_id).await?;
    let why = |base: &str| if confidential { format!("{base} (confidential hold: the member was shown the plain closure message)") } else { base.to_string() };

    if flag(&mut tx, &hold::is_held(&account), user_id).await? {
        if !was_deferred {
            sqlx::query(r#"UPDATE "User" SET "erasureDeferredAt" = $2 WHERE "id" = $1"#).bind(user_id).bind(now).execute(&mut *tx).await?;
            log(&mut tx, None, "DEFER_ERASURE", "user", user_id, &username, Some(&why("Account under a legal hold: erasure deferred")), now).await?;
        }
        tx.commit().await?;
        return Ok((true, confidential));
    }

    // Messages: blank the ones kept as report evidence, delete the rest, then the conversations no report points to.
    // Anything a hold covers stays as it is, whoever the hold names: the other party's hold keeps the conversation.
    let message_held = hold::is_held(&hold::message(r#"m."id""#));
    let conversation_held = hold::is_held(&hold::conversation(r#"c."id""#));
    sqlx::query(&format!(r#"UPDATE "Message" m SET "body" = '[deleted]' WHERE m."senderId" = $1 AND EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."messageId" = m."id") AND NOT {message_held}"#))
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(&format!(r#"DELETE FROM "Message" m WHERE m."senderId" = $1 AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."messageId" = m."id") AND NOT {message_held}"#))
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    let creator_key = creator_id.clone().unwrap_or_default();
    sqlx::query(&format!(
        r#"DELETE FROM "Conversation" c WHERE (c."userId" = $1 OR c."creatorId" = $2)
             AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = c."id")
             AND NOT EXISTS (SELECT 1 FROM "Message" m JOIN "MessageReport" r ON r."messageId" = m."id" WHERE m."conversationId" = c."id")
             AND NOT {conversation_held}"#
    ))
    .bind(user_id)
    .bind(&creator_key)
    .execute(&mut *tx)
    .await?;
    let kept: i64 = sqlx::query_scalar(&format!(
        r#"SELECT (SELECT count(*) FROM "Message" m WHERE m."senderId" = $1 AND m."body" <> '[deleted]' AND {message_held})
                + (SELECT count(*) FROM "Conversation" c WHERE (c."userId" = $1 OR c."creatorId" = $2) AND {conversation_held})"#
    ))
    .bind(user_id)
    .bind(&creator_key)
    .fetch_one(&mut *tx)
    .await?;
    // Who wrote a held message, and whose content or connection logs are held: the identity stays too.
    let keep_identity = kept > 0 || flag(&mut tx, &hold::is_held(&own_data()), user_id).await?;

    // Beta: the access request (name, address) and the feedback sent are personal data too.
    sqlx::query(r#"DELETE FROM "AccessRequest" WHERE "userId" = $1 OR "email" = $2"#).bind(user_id).bind(&email).execute(&mut *tx).await?;
    for sql in [
        r#"DELETE FROM "Feedback" WHERE "userId" = $1"#,
        // Attachments go with them (cascade), files right after the transaction.
        r#"DELETE FROM "FeatureRequest" WHERE "userId" = $1"#,
    ] {
        sqlx::query(sql).bind(user_id).execute(&mut *tx).await?;
    }
    // Comments keep their place in other members' threads, emptied like a removed comment; votes and follows go.
    sqlx::query(r#"UPDATE "FeatureComment" SET "body" = '', "deletedAt" = $2 WHERE "userId" = $1 AND "deletedAt" IS NULL"#)
        .bind(user_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    for sql in [
        r#"DELETE FROM "FeatureVote" WHERE "userId" = $1"#,
        r#"DELETE FROM "FeatureFollow" WHERE "userId" = $1"#,
        r#"DELETE FROM "Favourite" WHERE "userId" = $1"#,
        r#"DELETE FROM "CombatGame" WHERE "userId" = $1"#,
        r#"DELETE FROM "CombatProgress" WHERE "userId" = $1"#,
        r#"DELETE FROM "BetaPoint" WHERE "userId" = $1"#,
        // The link to a Discord account (flag discord): the bot then removes the member's roles.
        r#"DELETE FROM "DiscordLink" WHERE "userId" = $1"#,
        r#"DELETE FROM "UserBlock" WHERE "blockerId" = $1 OR "blockedId" = $1"#,
        // The new sign-in alert's hourly counter (flag loginAlerts).
        r#"DELETE FROM "RateLimitHit" WHERE "key" = 'login-alert:' || $1"#,
    ] {
        sqlx::query(sql).bind(user_id).execute(&mut *tx).await?;
    }
    sqlx::query(r#"DELETE FROM "EmailLog" WHERE "to" = $1"#).bind(email.to_lowercase()).execute(&mut *tx).await?;
    // DSA notices they filed (signed in, or with their address) stay for their retention period, without who sent them.
    sqlx::query(r#"UPDATE "Notice" SET "notifierName" = NULL, "notifierEmail" = NULL WHERE "notifierId" = $1 OR "notifierEmail" = $2"#)
        .bind(user_id)
        .bind(email.to_lowercase())
        .execute(&mut *tx)
        .await?;

    let mut kyc_sessions: Vec<(String, String)> = Vec::new();
    let mut age_sessions: Vec<(String, String)> = Vec::new();
    if !keep_identity {
        // Age checks at the provider: part of the identity, like the creator's KYC below.
        age_sessions = sqlx::query_as(r#"SELECT "provider", "externalId" FROM "AgeCheckSession" WHERE "userId" = $1"#).bind(user_id).fetch_all(&mut *tx).await?;
        sqlx::query(r#"DELETE FROM "AgeCheckSession" WHERE "userId" = $1"#).bind(user_id).execute(&mut *tx).await?;
    }
    if let (Some(creator_id), false) = (&creator_id, keep_identity) {
        kyc_sessions = sqlx::query_as(r#"SELECT "provider", "externalId" FROM "KycSession" WHERE "creatorId" = $1"#).bind(creator_id).fetch_all(&mut *tx).await?;
        sqlx::query(r#"UPDATE "Creator" SET "active" = false, "displayName" = 'Deleted creator', "handle" = $2, "bio" = NULL WHERE "id" = $1"#)
            .bind(creator_id)
            .bind(format!("deleted-{creator_id}"))
            .execute(&mut *tx)
            .await?;
        sqlx::query(r#"DELETE FROM "KycSession" WHERE "creatorId" = $1"#).bind(creator_id).execute(&mut *tx).await?;
    }

    let deferred = if keep_identity { Some(deferred_at.unwrap_or(now)) } else { None };
    sqlx::query(
        r#"UPDATE "User" SET "email" = CASE WHEN $5 THEN "email" ELSE $2 END, "username" = CASE WHEN $5 THEN "username" ELSE $3 END, "passwordHash" = NULL,
                  "googleId" = NULL, "emailVerifiedAt" = NULL, "ageVerifiedAt" = NULL, "weeklySpendLimitCents" = NULL, "tradingOptInAt" = NULL, "referralCode" = NULL,
                  "erasureDeferredAt" = $4 WHERE "id" = $1"#,
    )
    .bind(user_id)
    .bind(format!("deleted-{user_id}@deleted.invalid"))
    .bind(format!("deleted-{user_id}"))
    .bind(deferred)
    .bind(keep_identity)
    .execute(&mut *tx)
    .await?;
    if keep_identity && !was_deferred {
        let note = why(&format!("Held data ({kept} messages or conversations, or own content and connection logs): identity kept"));
        log(&mut tx, None, "DEFER_ERASURE", "user", user_id, &username, Some(&note), now).await?;
    }
    if !keep_identity && was_deferred {
        log(&mut tx, None, "COMPLETE_ERASURE", "user", user_id, &format!("deleted-{user_id}"), Some("Deferred erasure completed"), now).await?;
    }
    tx.commit().await?;
    for key in &request_files {
        catalog::storage::delete_attachment(p, key).await;
    }
    catalog::kyc::erase_kyc_sessions(p, &kyc_sessions).await;
    catalog::age_verification::erase_age_check_sessions(p, &age_sessions).await;
    Ok((keep_identity, confidential))
}

/// `completeDeferredErasures`: completes the erasures that waited for a legal hold, where none remains. Returns how many
/// accounts it finished.
pub async fn complete_deferred_erasures(p: &Platform) -> Result<usize> {
    let waiting: Vec<String> = sqlx::query_scalar(r#"SELECT "id" FROM "User" WHERE "deletedAt" IS NOT NULL AND "erasureDeferredAt" IS NOT NULL ORDER BY "id""#)
        .fetch_all(&p.pool)
        .await?;
    let mut done = 0;
    for id in &waiting {
        match erase_account_data(p, id).await {
            Ok((false, _)) => done += 1,
            Ok(_) => {}
            Err(e) => eprintln!("deferred erasure failed {id}: {e:?}"),
        }
    }
    Ok(done)
}
