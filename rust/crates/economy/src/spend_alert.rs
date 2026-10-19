//! Spending alert levels (`src/lib/spend-alert.ts`).

/// Share of the weekly limit from which the user is warned.
pub const NEAR_LIMIT_RATIO: f64 = 0.8;
/// Without any personal limit, weekly spending from which the user is warned.
pub const HIGH_SPEND_CENTS: i64 = 10_000;

/// `"NEAR_LIMIT" | "LIMIT_REACHED" | "HIGH_SPEND"`: which alert, if any, applies to the spending of the last 7 days.
pub fn spend_alert_level(spent_cents: i64, limit_cents: Option<i64>) -> Option<&'static str> {
    let Some(limit) = limit_cents else {
        return (spent_cents >= HIGH_SPEND_CENTS).then_some("HIGH_SPEND");
    };
    if limit <= 0 {
        return None; // paused: nothing can be spent
    }
    if spent_cents >= limit {
        return Some("LIMIT_REACHED");
    }
    (spent_cents as f64 >= limit as f64 * NEAR_LIMIT_RATIO).then_some("NEAR_LIMIT")
}
