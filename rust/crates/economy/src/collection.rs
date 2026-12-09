//! A member's collection and series completion (`src/server/collection.ts`).

use std::collections::HashMap;

use chrono::NaiveDateTime;
use draw_engine::foil::paid_spares;
use draw_engine::rarity::parse_tiers;
use draw_engine::{case_craft_cost, DrawConfig, ShardConfig};
use serde::Serialize;
use serde_json::Value;
use sqlx::PgConnection;

use platform::error::{Error, ErrorCode, Result};
use platform::media_url::MediaUrls;
use platform::time::iso;
use platform::{Flag, Flags};

use crate::draw_pool::{draw_exclusions, empty_rarities};
use crate::Economy;


/// Videos are stored as .mp4/.webm; everything else (images, animated GIFs converted to WebP) is an <img>.
pub fn media_kind(storage_key: &str) -> &'static str {
    if storage_key.ends_with(".mp4") || storage_key.ends_with(".webm") {
        "video"
    } else {
        "image"
    }
}

/// Records series completion if the user owns every drawable photo, and grants them the bonus photos. Returns true only
/// the first time. While `excludeHiddenFromDraws` is on, a photo the draws leave out (hidden by moderation) is no longer
/// needed, and a hidden bonus photo is not granted (`draw_pool`); while it is off, every released photo counts, as before.
pub async fn complete_series_if_done(conn: &mut PgConnection, flags: &Flags, user_id: &str, series_id: &str, now: NaiveDateTime) -> Result<bool> {
    let excluded: Vec<String> = draw_exclusions(&mut *conn, flags, series_id).await?.map(|e| e.into_iter().collect()).unwrap_or_default();
    let total: i64 = sqlx::query_scalar(
        r#"SELECT count(*) FROM "Photo" WHERE "seriesId" = $1 AND "isBonus" = false AND "pendingAt" IS NULL AND NOT ("id" = ANY($2))"#,
    )
        .bind(series_id)
        .bind(&excluded)
        .fetch_one(&mut *conn)
        .await?;
    let owned: i64 = sqlx::query_scalar(
        r#"SELECT count(*) FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId"
           WHERE i."userId" = $1 AND p."seriesId" = $2 AND p."isBonus" = false AND NOT (p."id" = ANY($3))"#,
    )
    .bind(user_id)
    .bind(series_id)
    .bind(&excluded)
    .fetch_one(&mut *conn)
    .await?;
    if owned < total {
        return Ok(false);
    }
    let created = sqlx::query(r#"INSERT INTO "SeriesCompletion" ("userId", "seriesId", "completedAt") VALUES ($1, $2, $3) ON CONFLICT DO NOTHING"#)
        .bind(user_id)
        .bind(series_id)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    if created.rows_affected() == 0 {
        return Ok(false);
    }
    sqlx::query(
        r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source", "firstObtainedAt")
           SELECT $1, "id", 1, 'REWARD', $3 FROM "Photo" WHERE "seriesId" = $2 AND "isBonus" = true AND NOT ("id" = ANY($4))
           ON CONFLICT ("userId", "photoId") DO NOTHING"#,
    )
    .bind(user_id)
    .bind(series_id)
    .bind(now)
    .bind(&excluded)
    .execute(&mut *conn)
    .await?;
    Ok(true)
}

#[derive(Debug, Clone, Serialize)]
pub struct SeriesRef {
    pub id: String,
    pub slug: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CollectionTier {
    pub key: String,
    pub label: String,
    pub color: String,
    /// What a spare copy of this rarity gives when decrafted (= a duplicate's shards).
    pub shards: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CraftCase {
    pub slug: String,
    pub name: String,
    pub cost: i32,
    /// Cosmetic opening effects, normalised like `readOpeningFx` (null when absent or invalid).
    pub opening_fx: Option<Value>,
}

/// A case of the collection that can be bought straight from it: only what the case page already shows publicly.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuyCase {
    pub slug: String,
    pub name: String,
    pub price_cents: i32,
    pub bundle_price_cents: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionPhoto {
    pub id: String,
    pub number: i32,
    pub title: String,
    pub rarity: String,
    pub is_bonus: bool,
    pub quantity: i32,
    /// How many of these copies are foil.
    pub foils: i32,
    /// Spare copies whose shards were already credited at draw time: decrafting them gives nothing. Only when > 0, and
    /// only while `shardsOnDecraftOnly` and `decraft` are on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paid_spares: Option<i32>,
    pub removed: bool,
    /// Only for owned photos that are not hidden.
    pub image_url: Option<String>,
    pub kind: &'static str,
    pub thumb_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub series: SeriesRef,
    pub tiers: Vec<CollectionTier>,
    pub owned: usize,
    pub total: usize,
    /// Photos owned in foil at least once.
    pub foils: usize,
    pub shard_balance: i32,
    #[serde(with = "iso::option")]
    pub completed_at: Option<NaiveDateTime>,
    pub craft_cases: Vec<CraftCase>,
    pub buy_cases: Vec<BuyCase>,
    pub photos: Vec<CollectionPhoto>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct SeriesRow {
    id: String,
    slug: String,
    title: String,
    status: String,
    rarities: Value,
    shard_config: Value,
    creator_active: bool,
    creator_user_id: String,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct PhotoRow {
    id: String,
    number: i32,
    title: String,
    rarity: String,
    is_bonus: bool,
    hidden_at: Option<NaiveDateTime>,
    storage_key: String,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct CaseRow {
    slug: String,
    name: String,
    price_cents: i32,
    bundle_price_cents: i32,
    draw_config: Value,
    opening_fx: Option<Value>,
}

impl Economy {
    /// A user's collection. The image URL is only provided for owned photos.
    pub async fn get_collection(&self, user_id: &str, series_slug: &str) -> Result<Collection> {
        let series: Option<SeriesRow> = sqlx::query_as(
            r#"SELECT s."id", s."slug", s."title", s."status"::text AS "status", s."rarities", s."shardConfig",
                      cr."active" AS "creatorActive", cr."userId" AS "creatorUserId"
               FROM "Series" s JOIN "Creator" cr ON cr."id" = s."creatorId" WHERE s."slug" = $1 AND s."takenDownAt" IS NULL"#,
        )
        .bind(series_slug)
        .fetch_optional(&self.p.pool)
        .await?;
        let series = series
            .filter(|s| s.status != "DRAFT" && !platform::auth::hidden_in_review_for(&s.status, &s.creator_user_id, user_id))
            .ok_or(Error::app(ErrorCode::NOT_FOUND))?;

        let photos: Vec<PhotoRow> = sqlx::query_as(
            r#"SELECT "id", "number", "title", "rarity", "isBonus", "hiddenAt", "storageKey" FROM "Photo" WHERE "seriesId" = $1 AND "pendingAt" IS NULL ORDER BY "number" ASC"#,
        )
        .bind(&series.id)
        .fetch_all(&self.p.pool)
        .await?;
        let cases: Vec<CaseRow> = sqlx::query_as(
            r#"SELECT "slug", "name", "priceCents", "bundlePriceCents", "drawConfig", "openingFx" FROM "Case" WHERE "seriesId" = $1 AND "active" = true ORDER BY "priceCents" ASC, "slug" ASC"#,
        )
        .bind(&series.id)
        .fetch_all(&self.p.pool)
        .await?;
        let quantities: HashMap<String, (i32, i32, i32)> = sqlx::query_as::<_, (String, i32, i32, i32)>(
            r#"SELECT i."photoId", i."quantity", i."foils", i."creditedCopies" FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId" WHERE i."userId" = $1 AND p."seriesId" = $2"#,
        )
        .bind(user_id)
        .bind(&series.id)
        .fetch_all(&self.p.pool)
        .await?
        .into_iter()
        .map(|(id, quantity, foils, credited)| (id, (quantity, foils, credited)))
        .collect();
        // Decrafting pays nothing for a copy already paid at draw time only while `shardsOnDecraftOnly` (and decraft) are on.
        let credited_counts = self.p.flags.is_enabled(Flag::ShardsOnDecraftOnly).await? && self.p.flags.is_enabled(Flag::Decraft).await?;
        let balance: Option<i32> = sqlx::query_scalar(r#"SELECT "balance" FROM "ShardBalance" WHERE "userId" = $1 AND "seriesId" = $2"#)
            .bind(user_id)
            .bind(&series.id)
            .fetch_optional(&self.p.pool)
            .await?;
        let completed_at: Option<NaiveDateTime> =
            sqlx::query_scalar(r#"SELECT "completedAt" FROM "SeriesCompletion" WHERE "userId" = $1 AND "seriesId" = $2"#)
                .bind(user_id)
                .bind(&series.id)
                .fetch_optional(&self.p.pool)
                .await?;

        let tiers = parse_tiers(&series.rarities)?;
        let shard_cfg = ShardConfig::parse(&series.shard_config)?;
        let urls = MediaUrls::for_user(&self.p, user_id).await?;
        let photos: Vec<CollectionPhoto> = photos
            .into_iter()
            .map(|p| {
                let (quantity, foils, credited) = quantities.get(&p.id).copied().unwrap_or((0, 0, 0));
                let paid = if credited_counts { paid_spares(quantity, foils, credited) } else { 0 };
                let visible = quantity > 0 && p.hidden_at.is_none();
                let kind = media_kind(&p.storage_key);
                CollectionPhoto {
                    image_url: visible.then(|| urls.photo(&p.id)),
                    thumb_url: (visible && kind == "image").then(|| urls.thumb(&p.id)),
                    removed: p.hidden_at.is_some(),
                    kind,
                    quantity,
                    foils,
                    paid_spares: (paid > 0).then_some(paid),
                    id: p.id,
                    number: p.number,
                    title: p.title,
                    rarity: p.rarity,
                    is_bonus: p.is_bonus,
                }
            })
            .collect();
        // While `excludeHiddenFromDraws` is on, the photos the draws leave out are not counted (completion no longer needs
        // them), and a case with a rarity left without photos can't be opened (`draw_pool`); while it is off (None),
        // everything is as before.
        let excluded = draw_exclusions(&mut *self.p.pool.acquire().await?, &self.p.flags, &series.id).await?;
        let is_excluded = |id: &str| excluded.as_ref().is_some_and(|e| e.contains(id));
        let drawable: Vec<&CollectionPhoto> = photos.iter().filter(|p| !p.is_bonus && !is_excluded(&p.id)).collect();
        let cases: Vec<&CaseRow> = match &excluded {
            None => cases.iter().collect(),
            Some(ex) => {
                let in_draw = || photos.iter().filter(|p| !p.is_bonus).map(|p| (p.id.as_str(), p.rarity.as_str()));
                let mut open = Vec::new();
                for c in &cases {
                    if empty_rarities(&DrawConfig::parse(&c.draw_config)?, &tiers, in_draw(), Some(ex)).is_empty() {
                        open.push(c);
                    }
                }
                open
            }
        };

        // Cases the user can craft with this collection's shards (a creator can't open their own).
        let craftable = series.status == "LIVE" && series.creator_active && series.creator_user_id != user_id;
        let craft_cases = if craftable {
            cases
                .iter()
                .map(|c| Ok(CraftCase { cost: case_craft_cost(&DrawConfig::parse(&c.draw_config)?, &shard_cfg), slug: c.slug.clone(), name: c.name.clone(), opening_fx: draw_engine::opening_fx::read_opening_fx(c.opening_fx.as_ref()).map(|fx| fx.to_json()) }))
                .collect::<Result<Vec<_>>>()?
        } else {
            Vec::new()
        };
        // The same cases, bought straight from the collection: only what the case page already shows publicly (name, prices).
        let buy_cases = if craftable {
            cases
                .iter()
                .map(|c| BuyCase { slug: c.slug.clone(), name: c.name.clone(), price_cents: c.price_cents, bundle_price_cents: c.bundle_price_cents })
                .collect()
        } else {
            Vec::new()
        };

        Ok(Collection {
            tiers: tiers
                .iter()
                .enumerate()
                .map(|(i, t)| CollectionTier { key: t.key.clone(), label: t.label.clone(), color: t.color.clone(), shards: shard_cfg.shards(i) })
                .collect(),
            owned: drawable.iter().filter(|p| p.quantity > 0).count(),
            total: drawable.len(),
            foils: photos.iter().filter(|p| p.foils > 0).count(),
            shard_balance: balance.unwrap_or(0),
            completed_at,
            craft_cases,
            buy_cases,
            series: SeriesRef { id: series.id, slug: series.slug, title: series.title },
            photos,
        })
    }
}
