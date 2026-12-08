//! Account deletion (`src/server/account-deletion.ts`, GDPR art. 17).
//!
//! The `User` row is kept but pseudonymised: the draw log (append-only), purchases (accounting) and moderation evidence
//! must stay consistent, and nothing that identifies the person remains. Messages are deleted unless a report relies on
//! them (their body is blanked, the report keeps its snapshot). A creator's draws are taken off sale; buyers keep what
//! they own. With the flag `retainDeletedIdentity` on, the sign-up identity is first kept encrypted
//! (`crate::identity_retention`).

use chrono::NaiveDateTime;
use platform::password::verify_password;
use platform::{Error, ErrorCode, Platform, Result};

/// `deleteAccount(userId, password)`: the password is required when the account has one.
pub async fn delete_account(p: &Platform, user_id: &str, password: Option<&str>) -> Result<()> {
    let user: (String, Option<String>, Option<NaiveDateTime>, Option<NaiveDateTime>, Option<String>) = sqlx::query_as(
        r#"SELECT u."email", u."passwordHash", u."deletedAt", u."bannedAt", c."id" FROM "User" u LEFT JOIN "Creator" c ON c."userId" = u."id" WHERE u."id" = $1"#,
    )
    .bind(user_id)
    .fetch_one(&p.pool)
    .await?;
    let (email, password_hash, deleted_at, banned_at, creator_id) = user;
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

    let request_files = engagement::feature_requests::feature_request_files_of(p, user_id).await?;
    let kyc_sessions: Vec<(String, String)> = match &creator_id {
        Some(creator_id) => sqlx::query_as(r#"SELECT "provider", "externalId" FROM "KycSession" WHERE "creatorId" = $1"#).bind(creator_id).fetch_all(&p.pool).await?,
        None => Vec::new(),
    };
    // Flag retainDeletedIdentity: the sign-up identity, read before the pseudonymisation and encrypted. Never blocks the erasure.
    let retained = crate::identity_retention::prepare(p, user_id).await?;
    let mut tx = p.pool.begin().await?;
    let now = p.now();

    // Messages: blank the ones kept as report evidence, delete the rest, then the conversations no report points to.
    sqlx::query(r#"UPDATE "Message" m SET "body" = '[deleted]' WHERE m."senderId" = $1 AND EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."messageId" = m."id")"#)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(r#"DELETE FROM "Message" m WHERE m."senderId" = $1 AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."messageId" = m."id")"#)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        r#"DELETE FROM "Conversation" c WHERE (c."userId" = $1 OR c."creatorId" = $2)
             AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = c."id")
             AND NOT EXISTS (SELECT 1 FROM "Message" m JOIN "MessageReport" r ON r."messageId" = m."id" WHERE m."conversationId" = c."id")"#,
    )
    .bind(user_id)
    .bind(&creator_id)
    .execute(&mut *tx)
    .await?;

    economy::trades::close_open_trades(&mut tx, user_id, now).await?;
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
        r#"DELETE FROM "UserBlock" WHERE "blockerId" = $1 OR "blockedId" = $1"#,
        r#"DELETE FROM "Session" WHERE "userId" = $1"#,
        r#"DELETE FROM "ApiToken" WHERE "userId" = $1"#,
        r#"DELETE FROM "TwoFactorChallenge" WHERE "userId" = $1"#,
        r#"DELETE FROM "TwoFactorRecoveryCode" WHERE "userId" = $1"#,
        r#"DELETE FROM "TwoFactor" WHERE "userId" = $1"#,
        r#"DELETE FROM "EmailToken" WHERE "userId" = $1"#,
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
        sqlx::query(r#"UPDATE "Creator" SET "active" = false, "displayName" = 'Deleted creator', "handle" = $2, "bio" = NULL WHERE "id" = $1"#)
            .bind(creator_id)
            .bind(format!("deleted-{creator_id}"))
            .execute(&mut *tx)
            .await?;
        sqlx::query(r#"DELETE FROM "KycSession" WHERE "creatorId" = $1"#).bind(creator_id).execute(&mut *tx).await?;
    }

    if let Some(sealed) = &retained {
        crate::identity_retention::insert(&mut tx, user_id, sealed, now).await?;
    }
    sqlx::query(
        r#"UPDATE "User" SET "email" = $2, "username" = $3, "passwordHash" = NULL, "googleId" = NULL, "emailVerifiedAt" = NULL, "ageVerifiedAt" = NULL,
                  "weeklySpendLimitCents" = NULL, "tradingOptInAt" = NULL, "referralCode" = NULL, "deletedAt" = $4 WHERE "id" = $1"#,
    )
    .bind(user_id)
    .bind(format!("deleted-{user_id}@deleted.invalid"))
    .bind(format!("deleted-{user_id}"))
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    for key in &request_files {
        catalog::storage::delete_attachment(p, key).await;
    }
    catalog::kyc::erase_kyc_sessions(p, &kyc_sessions).await;
    Ok(())
}
