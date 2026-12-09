//! Decrafting (`src/server/decraft.ts`): spare copies of photos back into shards of their collection.

use std::collections::BTreeMap;

use draw_engine::foil::credited_left;
use draw_engine::rarity::parse_tiers;
use draw_engine::ShardConfig;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::draw::lock_shard_balance;
use platform::db::new_id;
use platform::error::{Error, ErrorCode, Result};
use platform::Flag;
use crate::Economy;

/// Most copies decrafted in one request (a ×10 opening, or "decraft every duplicate" of a big collection).
pub const MAX_DECRAFT_ITEMS: i64 = 200;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecraftItem {
    pub photo_id: String,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DecraftResult {
    /// Shards earned, in total.
    pub gained: i64,
    /// New shard balance of each collection touched, by series id.
    pub balances: BTreeMap<String, i32>,
    /// Copies left of each decrafted photo, by photo id.
    pub quantities: BTreeMap<String, i32>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct DecraftablePhoto {
    id: String,
    rarity: String,
    series_id: String,
    rarities: Value,
    shard_config: Value,
}

fn not_decraftable(message: &str) -> Error {
    Error::with_message(ErrorCode::NOT_DECRAFTABLE, message)
}

impl Economy {
    /// Each copy is worth what a duplicate of its rarity gives. Only spare copies go: the member always keeps one copy of
    /// every photo, so their progress never moves backwards. All or nothing: if any copy is gone, nothing is decrafted.
    pub async fn decraft(&self, user_id: &str, items: &[DecraftItem]) -> Result<DecraftResult> {
        let mut counts: BTreeMap<&str, i64> = BTreeMap::new();
        for item in items {
            *counts.entry(item.photo_id.as_str()).or_default() += item.count;
        }
        if counts.is_empty() || counts.values().any(|n| *n < 1) || counts.values().sum::<i64>() > MAX_DECRAFT_ITEMS {
            return Err(Error::app(ErrorCode::INVALID_QUANTITY));
        }

        let ids: Vec<String> = counts.keys().map(|k| k.to_string()).collect();
        let mut photos: Vec<DecraftablePhoto> = sqlx::query_as(
            r#"SELECT p."id", p."rarity", p."seriesId", s."rarities", s."shardConfig" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId"
               WHERE p."id" = ANY($1) AND p."isBonus" = false AND s."status" <> 'DRAFT'"#,
        )
        .bind(&ids)
        .fetch_all(&self.p.pool)
        .await?;
        if photos.len() != counts.len() {
            return Err(not_decraftable("One of these photos can't be decrafted."));
        }
        let mut value: BTreeMap<String, i64> = BTreeMap::new();
        for p in &photos {
            let tier = parse_tiers(&p.rarities)?.iter().position(|t| t.key == p.rarity);
            let shards = tier.map(|i| ShardConfig::parse(&p.shard_config).map(|c| c.shards(i))).transpose()?.unwrap_or(0);
            value.insert(p.id.clone(), i64::from(shards));
        }

        // Read once per request (decrafting itself needs the `decraft` flag, so this is the rule of the draws too).
        let credited_counts = self.p.flags.is_enabled(Flag::ShardsOnDecraftOnly).await?;

        let mut tx = self.p.pool.begin().await?;
        // Same lock order as a draw (ShardBalance, then the inventory rows), so a decraft and an opening never deadlock.
        let mut series_ids: Vec<String> = photos.iter().map(|p| p.series_id.clone()).collect();
        series_ids.sort();
        series_ids.dedup();
        for series_id in &series_ids {
            lock_shard_balance(&mut tx, user_id, series_id).await?;
        }

        let now = self.p.now();
        let mut quantities = BTreeMap::new();
        let mut gained_by_series: BTreeMap<String, i64> = BTreeMap::new();
        photos.sort_by(|a, b| a.id.cmp(&b.id));
        for p in &photos {
            let count = counts[p.id.as_str()];
            // What is left must still cover one copy and every foil (see `spare_regular`).
            let taken: Option<(i32, i32)> = sqlx::query_as(
                r#"UPDATE "InventoryItem" SET "quantity" = "quantity" - $3
                   WHERE "userId" = $1 AND "photoId" = $2 AND "quantity" - $3 >= GREATEST(1, "foils") RETURNING "quantity", "creditedCopies""#,
            )
            .bind(user_id)
            .bind(&p.id)
            .bind(count as i32)
            .fetch_optional(&mut *tx)
            .await?;
            let (left, credited_before) = taken.ok_or_else(|| not_decraftable("You can only decraft your spare copies."))?;
            quantities.insert(p.id.clone(), left);
            // Unpaid copies go first; the copies already paid at draw time are used up only once nothing else is left.
            let credited = credited_left(credited_before, left, false);
            if credited != credited_before {
                sqlx::query(r#"UPDATE "InventoryItem" SET "creditedCopies" = $3 WHERE "userId" = $1 AND "photoId" = $2"#)
                    .bind(user_id)
                    .bind(&p.id)
                    .bind(credited)
                    .execute(&mut *tx)
                    .await?;
            }
            let paid = if credited_counts { count - i64::from(credited_before - credited) } else { count };
            let delta = value[&p.id] * paid;
            *gained_by_series.entry(p.series_id.clone()).or_default() += delta;
            if delta > 0 {
                sqlx::query(
                    r#"INSERT INTO "ShardTransaction" ("id", "userId", "seriesId", "delta", "reason", "photoId", "createdAt")
                       VALUES ($1, $2, $3, $4, 'DECRAFT', $5, $6)"#,
                )
                .bind(new_id())
                .bind(user_id)
                .bind(&p.series_id)
                .bind(delta as i32)
                .bind(&p.id)
                .bind(now)
                .execute(&mut *tx)
                .await?;
            }
        }

        let mut balances = BTreeMap::new();
        for series_id in &series_ids {
            let balance: i32 = sqlx::query_scalar(
                r#"UPDATE "ShardBalance" SET "balance" = "balance" + $3 WHERE "userId" = $1 AND "seriesId" = $2 RETURNING "balance""#,
            )
            .bind(user_id)
            .bind(series_id)
            .bind(gained_by_series.get(series_id).copied().unwrap_or(0) as i32)
            .fetch_one(&mut *tx)
            .await?;
            balances.insert(series_id.clone(), balance);
        }
        tx.commit().await?;
        Ok(DecraftResult { gained: gained_by_series.values().sum(), balances, quantities })
    }
}
