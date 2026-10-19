//! Responsible gambling (`src/server/limit.ts`): weekly spending limit with a cooling-off delay, self-exclusion.

use chrono::NaiveDateTime;
use sqlx::PgConnection;

use platform::error::{Error, ErrorCode, Result};

/// Delay before a raised spending limit takes effect (cooling-off period).
pub const LIMIT_RAISE_DELAY_HOURS: i64 = 48;

/// Applies the user's pending limit increase once its delay has elapsed. Call before reading the limit.
pub async fn apply_due_limit(conn: &mut PgConnection, user_id: &str, now: NaiveDateTime) -> Result<()> {
    sqlx::query(
        r#"UPDATE "User"
           SET "weeklySpendLimitCents" = "pendingWeeklySpendLimitCents", "pendingWeeklySpendLimitCents" = NULL, "pendingLimitAt" = NULL
           WHERE "id" = $1 AND "pendingLimitAt" IS NOT NULL AND "pendingLimitAt" <= $2"#,
    )
    .bind(user_id)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

/// Refuses while the user is self-excluded: no purchase and no craft until the chosen date.
pub fn assert_not_self_excluded(until: Option<NaiveDateTime>, now: NaiveDateTime) -> Result<()> {
    match until {
        Some(until) if until > now => Err(Error::with_message(
            ErrorCode::SELF_EXCLUDED,
            "You have excluded yourself from playing. Purchases and crafts are unavailable until the end of your exclusion.",
        )),
        _ => Ok(()),
    }
}
