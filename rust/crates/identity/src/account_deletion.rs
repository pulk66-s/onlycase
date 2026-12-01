//! Account deletion (`src/server/account-deletion.ts`, GDPR art. 17).
//!
//! The `User` row is kept but pseudonymised: the draw log (append-only), purchases (accounting) and moderation evidence
//! must stay consistent, and nothing that identifies the person remains. Messages are deleted unless a report relies on
//! them (their body is blanked, the report keeps its snapshot). A creator's draws are taken off sale; buyers keep what
//! they own.
//!
//! Legal hold (`moderation::legal`): the account is always closed at once, but data under an active hold is not erased
//! (GDPR art. 17(3)(b) and (e)): the whole account when it (or its address) is held, otherwise only the held messages and
//! conversations. The erasure completes once no hold remains ([`complete_deferred_erasures`], run when a hold is lifted and
//! every day).

use chrono::NaiveDateTime;
use platform::audit::log;
use platform::legal_hold::is_user_held;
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
    close_account(p, user_id).await?;
    erase_account_data(p, user_id).await
}

/// `closeAccount`, never deferred: the account can no longer be used, and nothing new happens in its name.
async fn close_account(p: &Platform, user_id: &str) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    let now = p.now();
    let creator_id: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Creator" WHERE "userId" = $1"#).bind(user_id).fetch_optional(&mut *tx).await?;
    economy::trades::close_open_trades(&mut tx, user_id, now).await?;
    for sql in [r#"DELETE FROM "Session" WHERE "userId" = $1"#, r#"DELETE FROM "ApiToken" WHERE "userId" = $1"#, r#"DELETE FROM "EmailToken" WHERE "userId" = $1"#] {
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
    tx.commit().await?;
    Ok(())
}

/// Messages of `$1` that no active hold keeps (the message itself, or its conversation).
const NOT_HELD: &str = r#"NOT EXISTS (SELECT 1 FROM "LegalHold" h WHERE h."endedAt" IS NULL
    AND ((h."entityType" = 'MESSAGE' AND h."entityId" = m."id") OR (h."entityType" = 'CONVERSATION' AND h."entityId" = m."conversationId")))"#;

/// `eraseAccountData`: erases the personal data of a closed account, except what an active legal hold covers. Idempotent.
/// Returns `erasureDeferred`: true while something still waits for a hold.
pub async fn erase_account_data(p: &Platform, user_id: &str) -> Result<bool> {
    let user: (String, String, Option<NaiveDateTime>, Option<NaiveDateTime>, Option<String>) = sqlx::query_as(
        r#"SELECT u."email", u."username", u."deletedAt", u."erasureDeferredAt", c."id" FROM "User" u LEFT JOIN "Creator" c ON c."userId" = u."id" WHERE u."id" = $1"#,
    )
    .bind(user_id)
    .fetch_one(&p.pool)
    .await?;
    let (email, username, deleted_at, deferred_at, creator_id) = user;
    if deleted_at.is_none() {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    let was_deferred = deferred_at.is_some();
    let now = p.now();
    {
        let mut conn = p.pool.acquire().await?;
        if is_user_held(&mut conn, user_id).await? {
            if !was_deferred {
                let mut tx = p.pool.begin().await?;
                sqlx::query(r#"UPDATE "User" SET "erasureDeferredAt" = $2 WHERE "id" = $1"#).bind(user_id).bind(now).execute(&mut *tx).await?;
                log(&mut tx, None, "DEFER_ERASURE", "user", user_id, &username, Some("Account under a legal hold: erasure deferred"), now).await?;
                tx.commit().await?;
            }
            return Ok(true);
        }
    }

    let request_files = engagement::feature_requests::feature_request_files_of(p, user_id).await?;
    let kyc_sessions: Vec<(String, String)> = match &creator_id {
        Some(creator_id) => sqlx::query_as(r#"SELECT "provider", "externalId" FROM "KycSession" WHERE "creatorId" = $1"#).bind(creator_id).fetch_all(&p.pool).await?,
        None => Vec::new(),
    };
    let mut tx = p.pool.begin().await?;

    // Messages: blank the ones kept as report evidence, delete the rest, then the conversations no report points to.
    // Held messages and conversations stay as they are (evidence) until their hold ends.
    sqlx::query(&format!(r#"UPDATE "Message" m SET "body" = '[deleted]' WHERE m."senderId" = $1 AND EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."messageId" = m."id") AND {NOT_HELD}"#))
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(&format!(r#"DELETE FROM "Message" m WHERE m."senderId" = $1 AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."messageId" = m."id") AND {NOT_HELD}"#))
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        r#"DELETE FROM "Conversation" c WHERE (c."userId" = $1 OR c."creatorId" = $2)
             AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = c."id")
             AND NOT EXISTS (SELECT 1 FROM "Message" m JOIN "MessageReport" r ON r."messageId" = m."id" WHERE m."conversationId" = c."id")
             AND NOT EXISTS (SELECT 1 FROM "LegalHold" h WHERE h."endedAt" IS NULL AND ((h."entityType" = 'CONVERSATION' AND h."entityId" = c."id")
                 OR (h."entityType" = 'MESSAGE' AND EXISTS (SELECT 1 FROM "Message" m WHERE m."conversationId" = c."id" AND m."id" = h."entityId"))))"#,
    )
    .bind(user_id)
    .bind(&creator_id)
    .execute(&mut *tx)
    .await?;
    let kept: i64 = sqlx::query_scalar(&format!(
        r#"SELECT (SELECT count(*) FROM "Message" m WHERE m."senderId" = $1 AND m."body" <> '[deleted]' AND NOT {NOT_HELD})
                + (SELECT count(*) FROM "Conversation" c WHERE (c."userId" = $1 OR c."creatorId" = $2)
                   AND EXISTS (SELECT 1 FROM "LegalHold" h WHERE h."endedAt" IS NULL AND h."entityType" = 'CONVERSATION' AND h."entityId" = c."id"))"#
    ))
    .bind(user_id)
    .bind(&creator_id)
    .fetch_one(&mut *tx)
    .await?;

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
        r#"DELETE FROM "BetaPoint" WHERE "userId" = $1"#,
        r#"DELETE FROM "UserBlock" WHERE "blockerId" = $1 OR "blockedId" = $1"#,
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

    if let Some(creator_id) = &creator_id {
        sqlx::query(r#"UPDATE "Creator" SET "active" = false, "displayName" = 'Deleted creator', "handle" = $2, "bio" = NULL WHERE "id" = $1"#)
            .bind(creator_id)
            .bind(format!("deleted-{creator_id}"))
            .execute(&mut *tx)
            .await?;
        sqlx::query(r#"DELETE FROM "KycSession" WHERE "creatorId" = $1"#).bind(creator_id).execute(&mut *tx).await?;
    }

    let deferred = if kept > 0 { Some(deferred_at.unwrap_or(now)) } else { None };
    sqlx::query(
        r#"UPDATE "User" SET "email" = $2, "username" = $3, "passwordHash" = NULL, "googleId" = NULL, "emailVerifiedAt" = NULL, "ageVerifiedAt" = NULL,
                  "weeklySpendLimitCents" = NULL, "tradingOptInAt" = NULL, "referralCode" = NULL, "erasureDeferredAt" = $4 WHERE "id" = $1"#,
    )
    .bind(user_id)
    .bind(format!("deleted-{user_id}@deleted.invalid"))
    .bind(format!("deleted-{user_id}"))
    .bind(deferred)
    .execute(&mut *tx)
    .await?;
    if kept > 0 && !was_deferred {
        log(&mut tx, None, "DEFER_ERASURE", "user", user_id, &username, Some(&format!("{kept} held messages kept until their hold ends")), now).await?;
    }
    if kept == 0 && was_deferred {
        log(&mut tx, None, "COMPLETE_ERASURE", "user", user_id, &format!("deleted-{user_id}"), Some("Deferred erasure completed"), now).await?;
    }
    tx.commit().await?;
    for key in &request_files {
        catalog::storage::delete_attachment(p, key).await;
    }
    catalog::kyc::erase_kyc_sessions(p, &kyc_sessions).await;
    Ok(kept > 0)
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
            Ok(false) => done += 1,
            Ok(true) => {}
            Err(e) => eprintln!("deferred erasure failed {id}: {e:?}"),
        }
    }
    Ok(done)
}
