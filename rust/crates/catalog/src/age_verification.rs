//! Members' age verification at an external provider (`src/server/age-verification.ts`). The member is sent from their
//! profile to the provider's hosted page (age estimation from a selfie, or an ID document); the provider then calls the
//! shared KYC webhook ([`crate::kyc::handle_kyc_webhook`] dispatches the sessions it doesn't know here) and we read the
//! outcome back from its API. Only the outcome is stored (`AgeCheckSession`), and an approved session sets
//! `User.ageVerifiedAt`, which the age check of the platform asks for while the `ageVerification` flag is on.
//!
//! `AGE_VERIFICATION` picks the provider: "mock" (development only, adult as soon as the email is verified), or a name known
//! to [`provider`]. Each new session draws on the provider's monthly budget ([`crate::verification_budget`]).

use std::time::Duration;

use chrono::NaiveDateTime;
use platform::flags::Flag;
use platform::i18n::Locale;
use platform::ratelimit::rate_limit;
use platform::{Error, ErrorCode, Platform, Result};
use serde::Serialize;

use crate::kyc::{KycProvider, APPROVED};
use crate::kyc_didit::{Didit, Workflow};
use crate::verification_budget::{within_budget, VerificationKind};

/// A pending session is reused for this long rather than opening (and paying for) a new one at each click.
const REUSE_PENDING_MS: i64 = 3_600_000;

fn unavailable() -> Error {
    Error::msg(ErrorCode::AGE_PROVIDER_UNAVAILABLE, "Age verification is not available yet.")
}

/// `PROVIDERS`: the names of the age providers.
fn known(name: &str) -> bool {
    matches!(name, "didit")
}

/// The provider registered under `name` (configuration checked when it is used, like in Node).
fn provider(p: &Platform, name: &str) -> Result<Box<dyn KycProvider>> {
    match name {
        "didit" => Ok(Box::new(Didit::new(p, Workflow::Age))),
        _ => Err(unavailable()),
    }
}

/// `ageProviderName`: the configured provider, or `None` (mock or nothing configured: the member cannot start a
/// verification).
pub fn age_provider_name(p: &Platform) -> Option<&str> {
    p.settings.var("AGE_VERIFICATION").filter(|n| known(n))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct StartedAgeVerification {
    pub url: String,
}

/// `startAgeVerification`: starts (or resumes) the member's age verification: the URL of the provider's page to send them
/// to.
pub async fn start_age_verification(p: &Platform, user_id: &str, locale: Locale) -> Result<StartedAgeVerification> {
    p.flags.require(Flag::AgeVerification).await?;
    let (email, age_verified_at): (String, Option<NaiveDateTime>) =
        sqlx::query_as(r#"SELECT "email", "ageVerifiedAt" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    if age_verified_at.is_some() {
        return Err(Error::msg(ErrorCode::AGE_ALREADY_VERIFIED, "Your age is already verified."));
    }
    let name = age_provider_name(p).ok_or_else(unavailable)?.to_string();

    let since = p.now() - chrono::Duration::milliseconds(REUSE_PENDING_MS);
    let pending: Option<String> = sqlx::query_scalar(
        r#"SELECT "url" FROM "AgeCheckSession" WHERE "userId" = $1 AND "provider" = $2 AND "status" = 'PENDING' AND "createdAt" > $3
           ORDER BY "createdAt" DESC LIMIT 1"#,
    )
    .bind(user_id)
    .bind(&name)
    .bind(since)
    .fetch_optional(&p.pool)
    .await?;
    if let Some(url) = pending {
        return Ok(StartedAgeVerification { url });
    }

    rate_limit(p, &format!("age:{user_id}"), 5, Duration::from_millis(86_400_000)).await?;
    let return_url = format!("{}/#age", p.settings.var("APP_URL").unwrap_or("http://localhost:3000"));
    within_budget(p, &name, VerificationKind::Age, || async {
        let session = provider(p, &name)?.create_session(user_id, &email, locale, &return_url).await?;
        let now = p.now();
        sqlx::query(
            r#"INSERT INTO "AgeCheckSession" ("id", "userId", "provider", "externalId", "url", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $6)"#,
        )
        .bind(platform::db::new_id())
        .bind(user_id)
        .bind(&name)
        .bind(&session.external_id)
        .bind(&session.url)
        .bind(now)
        .execute(&p.pool)
        .await?;
        Ok(StartedAgeVerification { url: session.url })
    })
    .await
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgeCheckState {
    /// Verified (APPROVED), or the latest session's status (`None` = never started).
    pub age_check_status: Option<String>,
    /// An age provider is configured.
    pub age_check_available: bool,
}

/// `ageCheckState`: the status shown on the profile.
pub async fn age_check_state(p: &Platform, user_id: &str, age_verified_at: Option<NaiveDateTime>) -> Result<AgeCheckState> {
    let age_check_status = if age_verified_at.is_some() {
        Some(APPROVED.to_string())
    } else {
        sqlx::query_scalar(r#"SELECT "status"::text FROM "AgeCheckSession" WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 1"#)
            .bind(user_id)
            .fetch_optional(&p.pool)
            .await?
    };
    Ok(AgeCheckState { age_check_status, age_check_available: age_provider_name(p).is_some() })
}

/// `refreshAgeVerification`: back from the provider's page, reads the outcome of the member's pending session without
/// waiting for the webhook (which may be late, or unreachable in development).
pub async fn refresh_age_verification(p: &Platform, user_id: &str) -> Result<AgeCheckState> {
    p.flags.require(Flag::AgeVerification).await?;
    let pending: Option<(String, String, String)> = sqlx::query_as(
        r#"SELECT "id", "provider", "externalId" FROM "AgeCheckSession" WHERE "userId" = $1 AND "status" = 'PENDING' ORDER BY "createdAt" DESC LIMIT 1"#,
    )
    .bind(user_id)
    .fetch_optional(&p.pool)
    .await?;
    if let Some((id, name, external_id)) = pending.filter(|(_, name, _)| known(name)) {
        rate_limit(p, &format!("age-refresh:{user_id}"), 30, Duration::from_millis(3_600_000)).await?;
        let status = provider(p, &name)?.fetch_outcome(&external_id).await?;
        apply_outcome(p, &id, status).await?;
    }
    let age_verified_at: Option<NaiveDateTime> =
        sqlx::query_scalar(r#"SELECT "ageVerifiedAt" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    age_check_state(p, user_id, age_verified_at).await
}

/// `handleAgeWebhook`: a provider's webhook about a session that isn't a KYC one (the KYC webhook authenticated the call
/// already): applies the outcome if it is one of our age checks. False when we don't know the session (another environment
/// sharing the provider account).
pub async fn handle_age_webhook(p: &Platform, name: &str, external_id: &str) -> Result<bool> {
    if !known(name) {
        return Ok(false);
    }
    let id: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "AgeCheckSession" WHERE "provider" = $1 AND "externalId" = $2"#)
        .bind(name)
        .bind(external_id)
        .fetch_optional(&p.pool)
        .await?;
    let Some(id) = id else { return Ok(false) };
    let status = provider(p, name)?.fetch_outcome(external_id).await?;
    apply_outcome(p, &id, status).await?;
    Ok(true)
}

/// `applyOutcome`: records a session's outcome. APPROVED verifies the member's age; a session that was APPROVED and no
/// longer is (declined on review at the provider) takes the verification back.
async fn apply_outcome(p: &Platform, session_id: &str, status: &str) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    let row: Option<(String, String)> = sqlx::query_as(r#"SELECT "userId", "status"::text FROM "AgeCheckSession" WHERE "id" = $1 FOR UPDATE"#)
        .bind(session_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some((user_id, previous)) = row.filter(|(_, s)| s != status) else { return Ok(()) };
    let now = p.now();
    sqlx::query(r#"UPDATE "AgeCheckSession" SET "status" = $2::"KycStatus", "updatedAt" = $3 WHERE "id" = $1"#)
        .bind(session_id)
        .bind(status)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    if status == APPROVED {
        sqlx::query(r#"UPDATE "User" SET "ageVerifiedAt" = $2 WHERE "id" = $1 AND "ageVerifiedAt" IS NULL AND "deletedAt" IS NULL"#)
            .bind(&user_id)
            .bind(now)
            .execute(&mut *tx)
            .await?;
    } else if previous == APPROVED {
        // `user.update`: the user must exist (the session cascades with it).
        let n = sqlx::query(r#"UPDATE "User" SET "ageVerifiedAt" = NULL WHERE "id" = $1"#).bind(&user_id).execute(&mut *tx).await?.rows_affected();
        if n == 0 {
            return Err(Error::internal(format!("User {user_id} not found")));
        }
    }
    tx.commit().await?;
    Ok(())
}

/// `eraseAgeCheckSessions`: account deletion erases the member's age checks at their provider, once our rows are gone. Best
/// effort: a failure is logged for a manual erasure in the provider's console, it does not block the deletion. `sessions`
/// are (provider, externalId) pairs.
pub async fn erase_age_check_sessions(p: &Platform, sessions: &[(String, String)]) {
    futures_util::future::join_all(sessions.iter().map(|(name, external_id)| erase_age_check_session(p, name, external_id))).await;
}

/// `eraseAgeCheckSession`: erases one age check at its provider. True once done (or when no known provider holds it), false
/// on failure (logged).
pub async fn erase_age_check_session(p: &Platform, name: &str, external_id: &str) -> bool {
    if !known(name) {
        return true;
    }
    let result = match provider(p, name) {
        Ok(prov) => prov.delete_session(external_id).await,
        Err(e) => Err(e),
    };
    match result {
        Ok(()) => true,
        Err(e) => {
            eprintln!("Age check erasure failed ({name} {external_id}): {e:?}");
            false
        }
    }
}
