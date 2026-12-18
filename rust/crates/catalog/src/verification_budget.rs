//! Monthly budget of the paid verification providers (`src/server/verification-budget.ts`). Didit bills every check from
//! one monthly credit shared by all its workflows ($10 a month on the free plan since 1 November 2026, reset each month,
//! never carried over): the creators' KYC ([`crate::kyc`]) and the members' age checks ([`crate::age_verification`]) draw
//! on it together. Each new session adds its estimated cost to the month's total (`ProviderUsage`); a session that would
//! take the total past the budget is refused, so the provider never bills beyond the free credit. Reused pending sessions
//! cost nothing.
//!
//! The estimate is on the safe side: a session counts once opened, even if the member never finishes it (Didit only bills
//! finished checks). Months are calendar months in UTC.
//!
//! Settings (cents): `DIDIT_MONTHLY_BUDGET_CENTS` (default 1000 = $10, the free credit; raise it on a paid plan),
//! `DIDIT_KYC_COST_CENTS` (default 33: ID document + passive liveness + face match + device check),
//! `DIDIT_AGE_COST_CENTS` (default 20: age estimation + passive liveness).

use std::future::Future;

use chrono::NaiveDateTime;
use platform::text::js_trim;
use platform::{Error, ErrorCode, Platform, Result};

/// `VerificationKind`: what a session verifies, which sets its cost.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerificationKind {
    Kyc,
    Age,
}

impl VerificationKind {
    pub fn as_str(self) -> &'static str {
        match self {
            VerificationKind::Kyc => "kyc",
            VerificationKind::Age => "age",
        }
    }
}

struct Budget {
    budget_cents: i64,
    kyc_cents: i64,
    age_cents: i64,
}

/// `BUDGETS`: the providers with a monthly budget, read from the settings at each use.
fn budget_of(p: &Platform, provider: &str) -> Option<Budget> {
    match provider {
        "didit" => Some(Budget {
            budget_cents: cents(p, "DIDIT_MONTHLY_BUDGET_CENTS", 1000),
            kyc_cents: cents(p, "DIDIT_KYC_COST_CENTS", 33),
            age_cents: cents(p, "DIDIT_AGE_COST_CENTS", 20),
        }),
        _ => None,
    }
}

/// `cents`: a whole number of cents from the environment, or the default when unset or not a non-negative integer.
fn cents(p: &Platform, name: &str, fallback: i64) -> i64 {
    match p.settings.var(name).map(js_trim) {
        Some(v) if !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()) => v.parse().unwrap_or(i64::MAX),
        _ => fallback,
    }
}

/// `usageMonth`: "2026-12", the UTC calendar month the provider's credit is counted in.
pub fn usage_month(now: NaiveDateTime) -> String {
    now.format("%Y-%m").to_string()
}

/// `withinBudget`: opens a paid session within the provider's monthly budget. `open` calls the provider and records the
/// session; it runs only if the session's cost still fits, and the cost is counted only if it succeeds. The month's row is
/// locked during the call, so two members can't both take the last of the credit. Providers without a budget (none
/// configured) just run `open`.
pub async fn within_budget<T, F, Fut>(p: &Platform, provider: &str, kind: VerificationKind, open: F) -> Result<T>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<T>>,
{
    let Some(budget) = budget_of(p, provider) else { return open().await };
    let cost = match kind {
        VerificationKind::Kyc => budget.kyc_cents,
        VerificationKind::Age => budget.age_cents,
    };
    let now = p.now();
    let month = usage_month(now);
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"INSERT INTO "ProviderUsage" ("provider", "month", "spentCents", "sessions", "updatedAt") VALUES ($1, $2, 0, 0, $3) ON CONFLICT DO NOTHING"#)
        .bind(provider)
        .bind(&month)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    let spent: i32 = sqlx::query_scalar(r#"SELECT "spentCents" FROM "ProviderUsage" WHERE "provider" = $1 AND "month" = $2 FOR UPDATE"#)
        .bind(provider)
        .bind(&month)
        .fetch_one(&mut *tx)
        .await?;
    if i64::from(spent).saturating_add(cost) > budget.budget_cents {
        eprintln!(
            "[verification-budget] {provider}: monthly budget reached ({spent}/{} cents in {month}), {} session refused",
            budget.budget_cents,
            kind.as_str()
        );
        return Err(Error::msg(ErrorCode::VERIFICATION_BUDGET_REACHED, "Verifications are paused until next month: this month's quota is used up."));
    }
    // The provider's call and the session's row go through the pool, outside this transaction (as in Node).
    let result = open().await?;
    sqlx::query(r#"UPDATE "ProviderUsage" SET "spentCents" = "spentCents" + $3, "sessions" = "sessions" + 1, "updatedAt" = $4 WHERE "provider" = $1 AND "month" = $2"#)
        .bind(provider)
        .bind(&month)
        .bind(i32::try_from(cost).map_err(|_| Error::internal(format!("cost out of range: {cost}")))?)
        .bind(p.now())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(result)
}
