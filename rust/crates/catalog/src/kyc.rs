//! Creator identity verification (`src/server/kyc.ts`) at an external provider. The creator is sent to the provider's
//! hosted page (ID document + selfie, age of majority); the provider then calls our webhook and we read the outcome back
//! from its API. Nothing but the outcome is stored here: the documents stay at the provider.
//!
//! `KYC_VERIFICATION` picks the provider: "mock" (development only, verified at once in `enable_creator`), or a name known
//! to [`provider`]. Adding a provider = one module implementing [`KycProvider`], one arm in [`provider`], and its webhook
//! URL (`/api/kyc/webhook/<name>`) set in its console.

use std::time::Duration;

use axum::http::HeaderMap;
use futures_util::future::BoxFuture;
use platform::flags::Flag;
use platform::i18n::Locale;
use platform::ratelimit::rate_limit;
use platform::{Error, ErrorCode, Platform, Result};
use serde::Serialize;

use crate::creator::require_creator;
use crate::kyc_didit::{Didit, Workflow};
use crate::verification_budget::{within_budget, VerificationKind};

/// Our status of a verification session (`KycStatus` enum of the schema).
pub const PENDING: &str = "PENDING";
pub const APPROVED: &str = "APPROVED";
pub const DECLINED: &str = "DECLINED";
pub const EXPIRED: &str = "EXPIRED";

pub struct NewSession {
    pub external_id: String,
    pub url: String,
}

pub trait KycProvider: Send + Sync {
    /// Opens a verification session (`reference` = our creator id, or member id for an age check) and returns where to send
    /// them.
    fn create_session<'a>(&'a self, reference: &'a str, email: &'a str, locale: Locale, return_url: &'a str) -> BoxFuture<'a, Result<NewSession>>;
    /// Outcome of a session ([`PENDING`]…), read from the provider's API: never trusted from the browser or a webhook body.
    fn fetch_outcome<'a>(&'a self, external_id: &'a str) -> BoxFuture<'a, Result<&'static str>>;
    /// Authenticates a webhook call (signature) and returns the provider's session id it is about, or `None` if forged (an
    /// error when the provider isn't configured to check it).
    fn webhook_session(&self, raw_body: &[u8], headers: &HeaderMap) -> Result<Option<String>>;
    /// Erases a session and its documents at the provider (account deletion).
    fn delete_session<'a>(&'a self, external_id: &'a str) -> BoxFuture<'a, Result<()>>;
}

/// A pending session is reused for this long rather than opening (and paying for) a new one at each click.
const REUSE_PENDING_MS: i64 = 3_600_000;

fn unavailable() -> Error {
    Error::msg(ErrorCode::KYC_PROVIDER_UNAVAILABLE, "Identity verification is not available yet.")
}

fn known(name: &str) -> bool {
    matches!(name, "didit")
}

/// The provider registered under `name` (configuration checked when it is used, like in Node).
fn provider(p: &Platform, name: &str) -> Result<Box<dyn KycProvider>> {
    match name {
        "didit" => Ok(Box::new(Didit::new(p, Workflow::Kyc))),
        _ => Err(unavailable()),
    }
}

/// `kycProviderName`: the configured provider, or `None` (mock or nothing configured: the creator cannot start a verification).
pub fn kyc_provider_name(p: &Platform) -> Option<&str> {
    p.settings.var("KYC_VERIFICATION").filter(|n| known(n))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct StartedKyc {
    pub url: String,
}

/// `startKyc`: starts (or resumes) the creator's identity verification: the URL of the provider's page to send them to.
pub async fn start_kyc(p: &Platform, user_id: &str, locale: Locale) -> Result<StartedKyc> {
    p.flags.require(Flag::KycVerification).await?;
    let creator = require_creator(p, user_id).await?;
    if creator.kyc_verified_at.is_some() {
        return Err(Error::msg(ErrorCode::KYC_ALREADY_VERIFIED, "Your identity is already verified."));
    }
    let name = kyc_provider_name(p).ok_or_else(unavailable)?.to_string();

    let since = p.now() - chrono::Duration::milliseconds(REUSE_PENDING_MS);
    let pending: Option<String> = sqlx::query_scalar(
        r#"SELECT "url" FROM "KycSession" WHERE "creatorId" = $1 AND "provider" = $2 AND "status" = 'PENDING' AND "createdAt" > $3
           ORDER BY "createdAt" DESC LIMIT 1"#,
    )
    .bind(&creator.id)
    .bind(&name)
    .bind(since)
    .fetch_optional(&p.pool)
    .await?;
    if let Some(url) = pending {
        return Ok(StartedKyc { url });
    }

    rate_limit(p, &format!("kyc:{user_id}"), 5, Duration::from_millis(86_400_000)).await?;
    let email: String = sqlx::query_scalar(r#"SELECT "email" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    let return_url = format!("{}/#studio", p.settings.var("APP_URL").unwrap_or("http://localhost:3000"));
    // A new session draws on the provider's monthly budget (verification_budget).
    within_budget(p, &name, VerificationKind::Kyc, || async {
        let session = provider(p, &name)?.create_session(&creator.id, &email, locale, &return_url).await?;
        let now = p.now();
        sqlx::query(
            r#"INSERT INTO "KycSession" ("id", "creatorId", "provider", "externalId", "url", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $6)"#,
        )
        .bind(platform::db::new_id())
        .bind(&creator.id)
        .bind(&name)
        .bind(&session.external_id)
        .bind(&session.url)
        .bind(now)
        .execute(&p.pool)
        .await?;
        Ok(StartedKyc { url: session.url })
    })
    .await
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KycState {
    /// Verified (APPROVED), or the latest session's status (`None` = never started).
    pub kyc_status: Option<String>,
    /// A KYC provider is configured.
    pub kyc_available: bool,
}

/// `kycState`: the status shown in the studio.
pub async fn kyc_state(p: &Platform, creator_id: &str, verified: bool) -> Result<KycState> {
    let kyc_status = if verified {
        Some(APPROVED.to_string())
    } else {
        sqlx::query_scalar(r#"SELECT "status"::text FROM "KycSession" WHERE "creatorId" = $1 ORDER BY "createdAt" DESC LIMIT 1"#)
            .bind(creator_id)
            .fetch_optional(&p.pool)
            .await?
    };
    Ok(KycState { kyc_status, kyc_available: kyc_provider_name(p).is_some() })
}

/// `refreshKyc`: back from the provider's page, reads the outcome of the creator's pending session without waiting for
/// the webhook (which may be late, or unreachable in development).
pub async fn refresh_kyc(p: &Platform, user_id: &str) -> Result<KycState> {
    p.flags.require(Flag::KycVerification).await?;
    let creator = require_creator(p, user_id).await?;
    let pending: Option<(String, String, String)> = sqlx::query_as(
        r#"SELECT "id", "provider", "externalId" FROM "KycSession" WHERE "creatorId" = $1 AND "status" = 'PENDING' ORDER BY "createdAt" DESC LIMIT 1"#,
    )
    .bind(&creator.id)
    .fetch_optional(&p.pool)
    .await?;
    if let Some((id, name, external_id)) = pending.filter(|(_, name, _)| known(name)) {
        rate_limit(p, &format!("kyc-refresh:{user_id}"), 30, Duration::from_millis(3_600_000)).await?;
        let status = provider(p, &name)?.fetch_outcome(&external_id).await?;
        apply_outcome(p, &id, status).await?;
    }
    let verified: bool = sqlx::query_scalar(r#"SELECT "kycVerifiedAt" IS NOT NULL FROM "Creator" WHERE "id" = $1"#).bind(&creator.id).fetch_one(&p.pool).await?;
    kyc_state(p, &creator.id, verified).await
}

/// `handleKycWebhook`: authenticated by the provider's signature, then the outcome is read back from its API. The provider
/// has one webhook for all its workflows: a session that isn't a creator's KYC may be a member's age check
/// ([`crate::age_verification`]).
pub async fn handle_kyc_webhook(p: &Platform, name: &str, raw_body: &[u8], headers: &HeaderMap) -> Result<()> {
    let prov = provider(p, name)?;
    let Some(external_id) = prov.webhook_session(raw_body, headers)? else {
        return Err(Error::msg(ErrorCode::INVALID_SIGNATURE, "Invalid signature."));
    };
    let id: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "KycSession" WHERE "provider" = $1 AND "externalId" = $2"#)
        .bind(name)
        .bind(&external_id)
        .fetch_optional(&p.pool)
        .await?;
    if let Some(id) = id {
        let status = prov.fetch_outcome(&external_id).await?;
        return apply_outcome(p, &id, status).await;
    }
    // Neither (another environment sharing the provider account): acknowledged, nothing to do.
    crate::age_verification::handle_age_webhook(p, name, &external_id).await?;
    Ok(())
}

/// Records a session's outcome. APPROVED verifies the creator; a session that was APPROVED and no longer is (declined on
/// review, verification expired at the provider) takes the verification back.
async fn apply_outcome(p: &Platform, session_id: &str, status: &str) -> Result<()> {
    let mut tx = p.pool.begin().await?;
    let row: Option<(String, String)> = sqlx::query_as(r#"SELECT "creatorId", "status"::text FROM "KycSession" WHERE "id" = $1 FOR UPDATE"#)
        .bind(session_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some((creator_id, previous)) = row.filter(|(_, s)| s != status) else { return Ok(()) };
    let now = p.now();
    sqlx::query(r#"UPDATE "KycSession" SET "status" = $2::"KycStatus", "updatedAt" = $3 WHERE "id" = $1"#)
        .bind(session_id)
        .bind(status)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    if status == APPROVED {
        sqlx::query(r#"UPDATE "Creator" SET "kycVerifiedAt" = $2 WHERE "id" = $1 AND "kycVerifiedAt" IS NULL"#).bind(&creator_id).bind(now).execute(&mut *tx).await?;
    } else if previous == APPROVED {
        sqlx::query(r#"UPDATE "Creator" SET "kycVerifiedAt" = NULL WHERE "id" = $1"#).bind(&creator_id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// `eraseKycSessions`: account deletion erases the creator's verifications at their provider, once our rows are gone. Best
/// effort: a failure is logged for a manual erasure in the provider's console, it does not block the deletion.
pub async fn erase_kyc_sessions(p: &Platform, sessions: &[(String, String)]) {
    for (name, external_id) in sessions {
        erase_kyc_session(p, name, external_id).await;
    }
}

/// `eraseKycSession`: erases one verification at its provider. True once done (or when no known provider holds it), false
/// on failure (logged).
pub async fn erase_kyc_session(p: &Platform, name: &str, external_id: &str) -> bool {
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
            eprintln!("KYC erasure failed ({name} {external_id}): {e:?}");
            false
        }
    }
}
