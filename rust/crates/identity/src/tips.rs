//! Onboarding tips (`src/lib/tips.ts`, `src/server/tips.ts`): which tips the member has seen and whether they turned
//! them off, stored on the account so they follow the member across devices.

use platform::{Platform, Result};
use serde::Serialize;

/// `TIP_IDS`, in the same order.
pub const TIP_IDS: [&str; 6] = ["welcome", "explore", "case", "collection", "duplicate", "profile"];

/// Body of `PUT /api/me/tips` (`TipsAction`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TipsAction {
    pub seen: Option<String>,
    pub off: Option<bool>,
    pub reset: bool,
}

/// `{ tipsSeen, tipsOff }` of `/api/me` and `PUT /api/me/tips`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TipsView {
    pub tips_seen: Vec<String>,
    pub tips_off: bool,
}

/// `applyTipsAction`: `reset` first (nothing seen, tips on), then `off`, then `seen` (once).
pub fn apply_tips_action(seen: &[String], off: bool, action: &TipsAction) -> TipsView {
    let mut tips_seen: Vec<String> = if action.reset { Vec::new() } else { seen.to_vec() };
    let mut tips_off = if action.reset { false } else { off };
    if let Some(o) = action.off {
        tips_off = o;
    }
    if let Some(id) = &action.seen {
        if !tips_seen.contains(id) {
            tips_seen.push(id.clone());
        }
    }
    TipsView { tips_seen, tips_off }
}

/// The member's tips as stored (a `NULL` list reads as empty, like Prisma's scalar lists).
pub async fn read_tips(p: &Platform, user_id: &str) -> Result<TipsView> {
    let (seen, off): (Option<Vec<String>>, bool) =
        sqlx::query_as(r#"SELECT "tipsSeen", "tipsOff" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    Ok(TipsView { tips_seen: seen.unwrap_or_default(), tips_off: off })
}

/// `updateTips`: the row is locked while it is read and written, so two devices dismissing tips at once both count.
pub async fn update_tips(p: &Platform, user_id: &str, action: &TipsAction) -> Result<TipsView> {
    let mut tx = p.pool.begin().await?;
    let (seen, off): (Option<Vec<String>>, bool) =
        sqlx::query_as(r#"SELECT "tipsSeen", "tipsOff" FROM "User" WHERE "id" = $1 FOR UPDATE"#).bind(user_id).fetch_one(&mut *tx).await?;
    let next = apply_tips_action(&seen.unwrap_or_default(), off, action);
    sqlx::query(r#"UPDATE "User" SET "tipsSeen" = $2, "tipsOff" = $3 WHERE "id" = $1"#)
        .bind(user_id)
        .bind(&next.tips_seen)
        .bind(next.tips_off)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(next)
}
