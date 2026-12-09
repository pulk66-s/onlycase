//! Photos a draw leaves out (`src/server/draw-pool.ts`, flag `excludeHiddenFromDraws`, off by default).
//!
//! While the flag is off, nothing changes: every released photo of the collection can be drawn, a hidden one included.
//! While it is on, a photo hidden by moderation (`hiddenAt`) or under an active emergency takedown is never dealt by a new
//! draw: the rarity is rolled exactly as before, then the photo is picked among the other photos of that rarity, so the
//! odds per rarity shown on the case page stay exact. Each opening records the photos of its rarity it left out
//! (`Opening.excludedPhotoIds`), so the verification rebuilds the same pool. A rarity the draw can reach with no photo
//! left closes the drop (CASE_UNAVAILABLE) rather than changing the published odds or the pity promise.

use std::collections::HashSet;

use draw_engine::config::PITY_DISABLED;
use draw_engine::rarity::{parse_tiers, Tier};
use draw_engine::DrawConfig;
use serde_json::Value;
use sqlx::PgConnection;

use platform::error::Result;
use platform::{Flag, Flags};

/// Ids of the photos of a collection a draw must leave out; `None` while the flag is off (nothing is left out).
pub async fn draw_exclusions(conn: &mut PgConnection, flags: &Flags, series_id: &str) -> Result<Option<HashSet<String>>> {
    if !flags.is_enabled(Flag::ExcludeHiddenFromDraws).await? {
        return Ok(None);
    }
    let ids: Vec<String> = sqlx::query_scalar(
        r#"SELECT "id" FROM "Photo" WHERE "seriesId" = $1 AND "hiddenAt" IS NOT NULL
           UNION SELECT "targetId" FROM "Takedown" WHERE "targetType" = 'PHOTO' AND "liftedAt" IS NULL"#,
    )
    .bind(series_id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Some(ids.into_iter().collect()))
}

/// Can the draw land on rarity `i`? Any rarity with a rate, and the top one while its pity can force it.
pub fn reachable(cfg: &DrawConfig, i: usize) -> bool {
    cfg.rates[i] > 0.0 || (i + 1 == cfg.rates.len() && cfg.pity.hard < PITY_DISABLED)
}

/// Keys of the rarities the draw can reach that have no drawable photo left (the drop can't be opened while any).
pub fn empty_rarities<'a>(cfg: &DrawConfig, tiers: &[Tier], photos: impl Iterator<Item = (&'a str, &'a str)> + Clone, excluded: Option<&HashSet<String>>) -> Vec<String> {
    tiers
        .iter()
        .enumerate()
        .filter(|(i, t)| reachable(cfg, *i) && !photos.clone().any(|(id, rarity)| rarity == t.key && !excluded.is_some_and(|e| e.contains(id))))
        .map(|(_, t)| t.key.clone())
        .collect()
}

/// Can a new opening of this case be dealt? Always while the flag is off; while it is on, not when a rarity the draw can
/// reach has no drawable photo left. Checked before a purchase is created, so nothing is charged for a drop that can't be
/// dealt; the dealing itself checks again (`fulfill_in_tx`).
pub async fn case_openable(conn: &mut PgConnection, flags: &Flags, case_id: &str) -> Result<bool> {
    if !flags.is_enabled(Flag::ExcludeHiddenFromDraws).await? {
        return Ok(true);
    }
    let (series_id, draw_config, rarities): (String, Value, Value) =
        sqlx::query_as(r#"SELECT c."seriesId", c."drawConfig", s."rarities" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."id" = $1"#)
            .bind(case_id)
            .fetch_one(&mut *conn)
            .await?;
    let Some(excluded) = draw_exclusions(&mut *conn, flags, &series_id).await? else {
        return Ok(true);
    };
    let photos: Vec<(String, String)> =
        sqlx::query_as(r#"SELECT "id", "rarity" FROM "Photo" WHERE "seriesId" = $1 AND "isBonus" = false AND "pendingAt" IS NULL"#)
            .bind(&series_id)
            .fetch_all(&mut *conn)
            .await?;
    let cfg = DrawConfig::parse(&draw_config)?;
    let tiers = parse_tiers(&rarities)?;
    Ok(empty_rarities(&cfg, &tiers, photos.iter().map(|(id, r)| (id.as_str(), r.as_str())), Some(&excluded)).is_empty())
}
