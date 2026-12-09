//! Dealing the draws of a paid purchase (`src/server/draw.ts`).

use std::collections::{HashMap, HashSet};

use chrono::NaiveDateTime;
use draw_engine::fairness::draw_floats;
use draw_engine::foil::{is_foil, spare_regular, FOIL_CHANCE};
use draw_engine::rarity::{parse_tiers, tier_info, Tier, TierInfo};
use draw_engine::{case_craft_cost, next_pity, pick_photo, roll_rarity, DrawConfig, Pity, ShardConfig};
use serde::Serialize;
use serde_json::Value;
use sqlx::PgConnection;

use crate::collection::{complete_series_if_done, media_kind};
use crate::draw_pool::{draw_exclusions, empty_rarities};
use platform::media_url::MediaUrls;
use platform::error::{Error, ErrorCode, Result};
use crate::seeds::lock_active_seed;
use platform::{Flag, Platform};
use platform::db::new_id;
use crate::Economy;

/// `Purchase.provider` of a case crafted with shards instead of being paid for (amount 0, shards debited at fulfilment).
pub const SHARDS_PROVIDER: &str = "shards";
/// `Purchase.provider` of an opening redeemed from a subscription's credits.
pub const SUBSCRIPTION_PROVIDER: &str = "subscription";
/// `Purchase.provider` of a free subscription's period.
pub const FREE_PLAN_PROVIDER: &str = "free";
/// `Purchase.provider` of an opening redeemed from a streak reward.
pub const STREAK_PROVIDER: &str = "streak";
/// `Purchase.provider` of an opening paid with referral credits.
pub const REFERRAL_PROVIDER: &str = "referral";
/// Openings that are not a sale: excluded from purchase counts and from invoices.
pub const FREE_PROVIDERS: [&str; 5] = [SHARDS_PROVIDER, SUBSCRIPTION_PROVIDER, FREE_PLAN_PROVIDER, STREAK_PROVIDER, REFERRAL_PROVIDER];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawnPhoto {
    pub id: String,
    pub number: i32,
    pub title: String,
    pub image_url: String,
    pub kind: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawResult {
    pub index: i32,
    pub nonce: i32,
    pub rarity: String,
    /// Name, color and effects level of the rarity (specific to the collection).
    pub tier: TierInfo,
    pub photo: DrawnPhoto,
    pub is_new: bool,
    /// Shiny version of the photo.
    pub foil: bool,
    /// Shards credited by the draw itself: what a duplicate gives, or 0 for a new photo (and for a duplicate decraft can
    /// take while `shardsOnDecraftOnly` and `decraft` are both on).
    pub shards_gained: i32,
    /// Only on a duplicate that earned nothing at draw time because of `shardsOnDecraftOnly` (absent otherwise, so the
    /// answer is unchanged while the flag is off): the shards decrafting a copy of it gives, for the opening screen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decraft_value: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FulfillResult {
    pub purchase_id: String,
    pub openings: Vec<DrawResult>,
    pub pity: Pity,
    pub shard_balance: i32,
    pub series_completed: bool,
}

#[derive(Debug, Clone, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub struct LockedPurchase {
    pub id: String,
    pub status: String,
    pub kind: String,
    pub user_id: String,
    pub case_id: String,
    pub quantity: i32,
    pub provider: String,
    pub subscription_id: Option<String>,
}

pub async fn lock_purchase(conn: &mut PgConnection, purchase_id: &str) -> Result<LockedPurchase> {
    sqlx::query_as(
        r#"SELECT "id", "status"::text AS "status", "kind"::text AS "kind", "userId", "caseId", "quantity", "provider", "subscriptionId"
           FROM "Purchase" WHERE "id" = $1 FOR UPDATE"#,
    )
    .bind(purchase_id)
    .fetch_optional(conn)
    .await?
    .ok_or(Error::app(ErrorCode::NOT_FOUND))
}

pub async fn lock_shard_balance(conn: &mut PgConnection, user_id: &str, series_id: &str) -> Result<i32> {
    sqlx::query(r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES ($1, $2, 0) ON CONFLICT DO NOTHING"#)
        .bind(user_id)
        .bind(series_id)
        .execute(&mut *conn)
        .await?;
    Ok(sqlx::query_scalar(r#"SELECT "balance" FROM "ShardBalance" WHERE "userId" = $1 AND "seriesId" = $2 FOR UPDATE"#)
        .bind(user_id)
        .bind(series_id)
        .fetch_one(conn)
        .await?)
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct CaseRow {
    series_id: String,
    draw_config: Value,
    shard_config: Value,
    rarities: Value,
}

#[derive(Debug, Clone, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct PhotoRow {
    id: String,
    number: i32,
    title: String,
    rarity: String,
    storage_key: String,
}

impl PhotoRow {
    fn drawn(&self, urls: &MediaUrls) -> DrawnPhoto {
        DrawnPhoto { id: self.id.clone(), number: self.number, title: self.title.clone(), image_url: urls.photo(&self.id), kind: media_kind(&self.storage_key) }
    }
}

struct Draw {
    index: i32,
    nonce: i32,
    rarity: String,
    photo: PhotoRow,
    is_new: bool,
    foil: bool,
    shards_gained: i32,
    decraft_value: Option<i32>,
    pity_before: Pity,
    /// Photos of the drawn rarity this draw left out (flag `excludeHiddenFromDraws`), recorded for the verification.
    excluded_photo_ids: Vec<String>,
}

/// Deals the draws of a paid purchase, inside the caller's transaction. Idempotent: an already-dealt purchase returns its
/// draws.
///
/// Lock order: Purchase → PityState → ServerSeed → ShardBalance. A case crafted with shards goes through this same
/// function (its shards are debited here, after the balance lock), so crafts and purchases can never deadlock each other.
pub async fn fulfill_in_tx(conn: &mut PgConnection, p: &Platform, purchase_id: &str) -> Result<FulfillResult> {
    let purchase = lock_purchase(&mut *conn, purchase_id).await?;
    let urls = MediaUrls::for_user(p, &purchase.user_id).await?;
    // A subscription period is fulfilled by crediting the subscription, never by drawing.
    if purchase.kind != "CASES" {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    if purchase.status == "FULFILLED" {
        return load_fulfilled(conn, &purchase, &urls).await;
    }
    if purchase.status != "PAID" {
        return Err(Error::app(ErrorCode::PURCHASE_NOT_PAID));
    }

    let (user_id, case_id) = (purchase.user_id.as_str(), purchase.case_id.as_str());
    let kase: CaseRow = sqlx::query_as(
        r#"SELECT c."seriesId", c."drawConfig", s."shardConfig", s."rarities" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."id" = $1"#,
    )
    .bind(case_id)
    .fetch_one(&mut *conn)
    .await?;
    let photos: Vec<PhotoRow> = sqlx::query_as(
        r#"SELECT "id", "number", "title", "rarity", "storageKey" FROM "Photo" WHERE "seriesId" = $1 AND "isBonus" = false AND "pendingAt" IS NULL ORDER BY "number" ASC"#,
    )
    .bind(&kase.series_id)
    .fetch_all(&mut *conn)
    .await?;
    let draw_cfg = DrawConfig::parse(&kase.draw_config)?;
    let shard_cfg = ShardConfig::parse(&kase.shard_config)?;
    let tiers = parse_tiers(&kase.rarities)?;
    let series_id = kase.series_id.as_str();

    sqlx::query(r#"INSERT INTO "PityState" ("userId", "caseId") VALUES ($1, $2) ON CONFLICT DO NOTHING"#)
        .bind(user_id)
        .bind(case_id)
        .execute(&mut *conn)
        .await?;
    let (since_legendary, since_rare): (i32, i32) =
        sqlx::query_as(r#"SELECT "sinceLegendary", "sinceRare" FROM "PityState" WHERE "userId" = $1 AND "caseId" = $2 FOR UPDATE"#)
            .bind(user_id)
            .bind(case_id)
            .fetch_one(&mut *conn)
            .await?;
    let seed = lock_active_seed(&mut *conn, p, user_id).await?;
    let balance_before = lock_shard_balance(&mut *conn, user_id, series_id).await?;
    let craft_cost = if purchase.provider == SHARDS_PROVIDER { case_craft_cost(&draw_cfg, &shard_cfg) } else { 0 };
    if balance_before < craft_cost {
        return Err(Error::app(ErrorCode::INSUFFICIENT_SHARDS));
    }

    // Normally impossible: the purchase already rejects a seed without a client seed, and rotation is blocked while a
    // purchase is in progress.
    let client_seed = seed.client_seed.clone().ok_or(Error::app(ErrorCode::CLIENT_SEED_REQUIRED))?;
    let items: Vec<(String, i32, i32)> = sqlx::query_as(
        r#"SELECT i."photoId", i."quantity", i."foils" FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId" WHERE i."userId" = $1 AND p."seriesId" = $2"#,
    )
    .bind(user_id)
    .bind(series_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut owned: HashSet<String> = items.iter().map(|(id, _, _)| id.clone()).collect();
    // Copies and foils held of each photo, followed draw by draw: tells whether a drawn copy can ever be decrafted.
    let mut held: HashMap<String, (i32, i32)> = items.into_iter().map(|(id, quantity, foils)| (id, (quantity, foils))).collect();

    // Foil roll of these draws; None while the `foils` flag is off: no roll at all, like the openings made before foils.
    let foil_chance = if p.flags.is_enabled(Flag::Foils).await? { Some(FOIL_CHANCE) } else { None };
    // Read once for the whole purchase, so a ×10 never mixes both rules. With `shardsOnDecraftOnly` and `decraft` both on,
    // a duplicate that decrafting can take credits nothing now: its shards come when the member decrafts the copy (which
    // still joins the inventory), so it is never paid twice. Otherwise (either flag off, or a copy decraft can never take)
    // the duplicate credits its value at once, as before.
    let shards_on_decraft_only = p.flags.is_enabled(Flag::ShardsOnDecraftOnly).await? && p.flags.is_enabled(Flag::Decraft).await?;
    // Photos hidden by moderation, left out of these draws while `excludeHiddenFromDraws` is on (None while off: nothing is
    // left out, as before). A rarity the draw can reach with no photo left closes the drop rather than changing its odds.
    let excluded = draw_exclusions(&mut *conn, &p.flags, series_id).await?;
    if let Some(ex) = &excluded {
        if !empty_rarities(&draw_cfg, &tiers, photos.iter().map(|p| (p.id.as_str(), p.rarity.as_str())), Some(ex)).is_empty() {
            return Err(Error::app(ErrorCode::CASE_UNAVAILABLE));
        }
    }

    // 1. Draws (pure computation, nothing written yet)
    let mut pity = Pity { since_legendary, since_rare };
    let mut draws = Vec::with_capacity(purchase.quantity as usize);
    for index in 0..purchase.quantity {
        let nonce = seed.next_nonce + index;
        let (u1, u2, u3) = draw_floats(&seed.seed, &client_seed, i64::from(nonce));
        let rarity = roll_rarity(u1, pity, &draw_cfg);
        let tier = tiers.get(rarity).ok_or_else(|| Error::Internal(format!("Series {series_id} has no rarity #{rarity}")))?;
        let in_rarity: Vec<&PhotoRow> = photos.iter().filter(|p| p.rarity == tier.key).collect();
        let is_excluded = |p: &PhotoRow| excluded.as_ref().is_some_and(|e| e.contains(&p.id));
        let pool: Vec<&PhotoRow> = in_rarity.iter().copied().filter(|p| !is_excluded(p)).collect();
        let excluded_photo_ids: Vec<String> = in_rarity.iter().filter(|p| is_excluded(p)).map(|p| p.id.clone()).collect();
        let photo = (*pick_photo(u2, &pool, |p| owned.contains(&p.id)).ok_or_else(|| Error::Internal(format!("Series {series_id} has no {} photo", tier.key)))?).clone();
        let is_new = owned.insert(photo.id.clone());
        let foil = foil_chance.is_some_and(|chance| is_foil(u3, chance));
        let duplicate_value = if is_new { 0 } else { shard_cfg.shards(rarity) };
        let paid_on_decraft = shards_on_decraft_only && adds_spare_copy(&mut held, &photo.id, foil);
        draws.push(Draw {
            index,
            nonce,
            rarity: tier.key.clone(),
            is_new,
            foil,
            shards_gained: if paid_on_decraft { 0 } else { duplicate_value },
            decraft_value: (paid_on_decraft && duplicate_value > 0).then_some(duplicate_value),
            pity_before: pity,
            excluded_photo_ids,
            photo,
        });
        pity = next_pity(pity, rarity, &draw_cfg);
    }

    // 2. Writes
    let now = p.now();
    let mut opening_ids = Vec::with_capacity(draws.len());
    for d in &draws {
        let id = new_id();
        sqlx::query(
            r#"INSERT INTO "Opening" ("id", "purchaseId", "index", "userId", "caseId", "serverSeedId", "clientSeed", "nonce", "rarity",
                                      "photoId", "isNew", "foil", "foilChance", "shardsGained", "pityLegendaryBefore", "pityRareBefore", "createdAt",
                                      "excludedPhotoIds")
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)"#,
        )
        .bind(&id)
        .bind(purchase_id)
        .bind(d.index)
        .bind(user_id)
        .bind(case_id)
        .bind(&seed.id)
        .bind(&client_seed)
        .bind(d.nonce)
        .bind(&d.rarity)
        .bind(&d.photo.id)
        .bind(d.is_new)
        .bind(d.foil)
        .bind(foil_chance)
        .bind(d.shards_gained)
        .bind(d.pity_before.since_legendary)
        .bind(d.pity_before.since_rare)
        .bind(now)
        .bind(&d.excluded_photo_ids)
        .execute(&mut *conn)
        .await?;
        opening_ids.push(id);
    }

    // Copies, foil copies and copies credited although `shardsOnDecraftOnly` is on (decraft can never take them, so it
    // must never pay them again, even once traded: see `credited_left`) per photo, in draw order.
    let mut per_photo: Vec<(&str, i32, i32, i32)> = Vec::new();
    for d in &draws {
        let f = i32::from(d.foil);
        let c = i32::from(shards_on_decraft_only && d.shards_gained > 0);
        match per_photo.iter_mut().find(|(id, _, _, _)| *id == d.photo.id) {
            Some((_, n, foils, credited)) => {
                *n += 1;
                *foils += f;
                *credited += c;
            }
            None => per_photo.push((&d.photo.id, 1, f, c)),
        }
    }
    for (photo_id, count, foils, credited) in per_photo {
        sqlx::query(
            r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "foils", "creditedCopies", "source", "firstObtainedAt") VALUES ($1, $2, $3, $4, $6, 'DRAW', $5)
               ON CONFLICT ("userId", "photoId") DO UPDATE SET "quantity" = "InventoryItem"."quantity" + EXCLUDED."quantity",
                                                               "foils" = "InventoryItem"."foils" + EXCLUDED."foils",
                                                               "creditedCopies" = "InventoryItem"."creditedCopies" + EXCLUDED."creditedCopies""#,
        )
        .bind(user_id)
        .bind(photo_id)
        .bind(count)
        .bind(foils)
        .bind(now)
        .bind(credited)
        .execute(&mut *conn)
        .await?;
    }

    let shards_total: i32 = draws.iter().map(|d| d.shards_gained).sum();
    let balance: i32 = sqlx::query_scalar(
        r#"UPDATE "ShardBalance" SET "balance" = "balance" + $3 WHERE "userId" = $1 AND "seriesId" = $2 RETURNING "balance""#,
    )
    .bind(user_id)
    .bind(series_id)
    .bind(shards_total - craft_cost)
    .fetch_one(&mut *conn)
    .await?;
    if craft_cost > 0 {
        insert_shard_transaction(&mut *conn, user_id, series_id, -craft_cost, "CRAFT", None, now).await?;
    }
    for (d, opening_id) in draws.iter().zip(&opening_ids) {
        if d.shards_gained > 0 {
            insert_shard_transaction(&mut *conn, user_id, series_id, d.shards_gained, "DUPLICATE", Some(opening_id), now).await?;
        }
    }

    sqlx::query(r#"UPDATE "PityState" SET "sinceLegendary" = $3, "sinceRare" = $4, "updatedAt" = $5 WHERE "userId" = $1 AND "caseId" = $2"#)
        .bind(user_id)
        .bind(case_id)
        .bind(pity.since_legendary)
        .bind(pity.since_rare)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    sqlx::query(r#"UPDATE "ServerSeed" SET "nextNonce" = $2 WHERE "id" = $1"#)
        .bind(&seed.id)
        .bind(seed.next_nonce + draws.len() as i32)
        .execute(&mut *conn)
        .await?;
    sqlx::query(r#"UPDATE "Purchase" SET "status" = 'FULFILLED', "fulfilledAt" = $2 WHERE "id" = $1"#)
        .bind(purchase_id)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    let series_completed = complete_series_if_done(&mut *conn, &p.flags, user_id, series_id, now).await?;

    Ok(FulfillResult {
        purchase_id: purchase_id.to_string(),
        openings: draws
            .iter()
            .map(|d| DrawResult {
                index: d.index,
                nonce: d.nonce,
                rarity: d.rarity.clone(),
                tier: tier_info(&tiers, &d.rarity),
                photo: d.photo.drawn(&urls),
                is_new: d.is_new,
                foil: d.foil,
                shards_gained: d.shards_gained,
                decraft_value: d.decraft_value,
            })
            .collect(),
        pity,
        shard_balance: balance,
        series_completed,
    })
}

async fn insert_shard_transaction(
    conn: &mut PgConnection,
    user_id: &str,
    series_id: &str,
    delta: i32,
    reason: &str,
    opening_id: Option<&str>,
    now: NaiveDateTime,
) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO "ShardTransaction" ("id", "userId", "seriesId", "delta", "reason", "openingId", "createdAt")
           VALUES ($1, $2, $3, $4, $5::"ShardReason", $6, $7)"#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(series_id)
    .bind(delta)
    .bind(reason)
    .bind(opening_id)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct FulfilledPurchase {
    fulfilled_at: Option<NaiveDateTime>,
    series_id: String,
    rarities: Value,
    shard_config: Value,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct FulfilledOpening {
    index: i32,
    nonce: i32,
    #[sqlx(rename = "openingRarity")]
    rarity: String,
    is_new: bool,
    foil: bool,
    shards_gained: i32,
    #[sqlx(flatten)]
    photo: PhotoRow,
}

/// Adds a drawn copy to `held` (copies, foils) and tells whether it gives one more copy that decraft can take
/// (`addsSpareCopy`, the very rule of decraft: the member keeps one copy and every foil). A regular duplicate always
/// does; a foil duplicate only while no foil was held; a new photo never does.
pub fn adds_spare_copy(held: &mut HashMap<String, (i32, i32)>, photo_id: &str, foil: bool) -> bool {
    let (quantity, foils) = held.get(photo_id).copied().unwrap_or((0, 0));
    let after = (quantity + 1, foils + i32::from(foil));
    held.insert(photo_id.to_string(), after);
    spare_regular(after.0, after.1) > spare_regular(quantity, foils)
}

/// `decraftValue` of a replayed draw (`replayedDecraftValue`). A duplicate that credited nothing although its rarity is
/// worth shards was drawn under `shardsOnDecraftOnly` (with the flag off, a duplicate always credits its value), so it
/// gets the same field as when it was dealt; any other draw gets none, as before the flag existed.
pub fn replayed_decraft_value(is_new: bool, shards_gained: i32, value: i32) -> Option<i32> {
    (!is_new && shards_gained == 0 && value > 0).then_some(value)
}

/// Response for an already-dealt purchase (replayed webhook or request).
async fn load_fulfilled(conn: &mut PgConnection, purchase: &LockedPurchase, urls: &MediaUrls) -> Result<FulfillResult> {
    let p: FulfilledPurchase = sqlx::query_as(
        r#"SELECT p."fulfilledAt", c."seriesId", s."rarities", s."shardConfig" FROM "Purchase" p JOIN "Case" c ON c."id" = p."caseId" JOIN "Series" s ON s."id" = c."seriesId"
           WHERE p."id" = $1"#,
    )
    .bind(&purchase.id)
    .fetch_one(&mut *conn)
    .await?;
    let openings: Vec<FulfilledOpening> = sqlx::query_as(
        r#"SELECT o."index", o."nonce", o."rarity" AS "openingRarity", o."isNew", o."foil", o."shardsGained", ph."id", ph."number", ph."title", ph."rarity", ph."storageKey"
           FROM "Opening" o JOIN "Photo" ph ON ph."id" = o."photoId" WHERE o."purchaseId" = $1 ORDER BY o."index" ASC"#,
    )
    .bind(&purchase.id)
    .fetch_all(&mut *conn)
    .await?;
    let tiers: Vec<Tier> = parse_tiers(&p.rarities)?;
    let shard_cfg = ShardConfig::parse(&p.shard_config)?;
    let (since_legendary, since_rare): (i32, i32) =
        sqlx::query_as(r#"SELECT "sinceLegendary", "sinceRare" FROM "PityState" WHERE "userId" = $1 AND "caseId" = $2"#)
            .bind(&purchase.user_id)
            .bind(&purchase.case_id)
            .fetch_one(&mut *conn)
            .await?;
    let balance: Option<i32> = sqlx::query_scalar(r#"SELECT "balance" FROM "ShardBalance" WHERE "userId" = $1 AND "seriesId" = $2"#)
        .bind(&purchase.user_id)
        .bind(&p.series_id)
        .fetch_optional(&mut *conn)
        .await?;
    let completed_at: Option<NaiveDateTime> =
        sqlx::query_scalar(r#"SELECT "completedAt" FROM "SeriesCompletion" WHERE "userId" = $1 AND "seriesId" = $2"#)
            .bind(&purchase.user_id)
            .bind(&p.series_id)
            .fetch_optional(&mut *conn)
            .await?;
    Ok(FulfillResult {
        purchase_id: purchase.id.clone(),
        openings: openings
            .iter()
            .map(|o| DrawResult {
                index: o.index,
                nonce: o.nonce,
                rarity: o.rarity.clone(),
                tier: tier_info(&tiers, &o.rarity),
                photo: o.photo.drawn(urls),
                is_new: o.is_new,
                foil: o.foil,
                shards_gained: o.shards_gained,
                decraft_value: replayed_decraft_value(
                    o.is_new,
                    o.shards_gained,
                    tiers.iter().position(|t| t.key == o.rarity).map_or(0, |i| shard_cfg.shards(i)),
                ),
            })
            .collect(),
        pity: Pity { since_legendary, since_rare },
        shard_balance: balance.unwrap_or(0),
        series_completed: completed_at.is_some() && completed_at == p.fulfilled_at,
    })
}

impl Economy {
    /// Deals the draws of a paid purchase in its own transaction. Idempotent.
    pub async fn fulfill_purchase(&self, purchase_id: &str) -> Result<FulfillResult> {
        let mut tx = self.p.pool.begin().await?;
        let result = fulfill_in_tx(&mut tx, &self.p, purchase_id).await?;
        tx.commit().await?;
        Ok(result)
    }
}
