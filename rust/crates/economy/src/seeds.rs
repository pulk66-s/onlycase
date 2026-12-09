//! Server and client seeds of the verifiable draw (`src/server/seeds.ts`).

use std::collections::{HashMap, HashSet};

use chrono::NaiveDateTime;
use draw_engine::fairness::{derive_server_seed, draw_floats, hash_seed, new_salt};
use draw_engine::foil::is_foil;
use draw_engine::rarity::parse_tiers;
use draw_engine::{pick_photo, roll_rarity, DrawConfig, Pity};
use serde::Serialize;
use serde_json::Value;
use sqlx::PgConnection;

use platform::error::{Error, ErrorCode, Result};
use platform::Platform;
use platform::time::iso;
use platform::db::new_id;
use crate::Economy;

/// Only the salt and hash are stored; the seed stays computable on demand from the master key.
pub struct SeedRecord {
    pub salt: String,
    pub hash: String,
}

pub fn new_seed_record(p: &Platform) -> Result<SeedRecord> {
    let salt = new_salt();
    let hash = hash_seed(&derive_server_seed(&p.settings.seed_master_key()?, &salt));
    Ok(SeedRecord { salt, hash })
}

#[derive(Debug, Clone)]
pub struct ActiveSeed {
    pub id: String,
    /// The seed value (recomputed from the salt), never sent to the user while active.
    pub seed: String,
    pub hash: String,
    pub next_nonce: i32,
    pub client_seed: Option<String>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct SeedRow {
    id: String,
    seed: String,
    salt: Option<String>,
    hash: String,
    next_nonce: i32,
    client_seed: Option<String>,
}

/// Locks (FOR UPDATE) the user's active seed, creating it if needed. Every opening goes through this lock: nonces stay
/// unique and consecutive even when several purchases are processed in parallel.
pub async fn lock_active_seed(conn: &mut PgConnection, p: &Platform, user_id: &str) -> Result<ActiveSeed> {
    let fresh = new_seed_record(p)?;
    sqlx::query(
        r#"INSERT INTO "ServerSeed" ("id", "userId", "seed", "salt", "hash", "nextNonce", "createdAt")
           VALUES ($1, $2, '', $3, $4, 0, $5)
           ON CONFLICT ("userId") WHERE "revealedAt" IS NULL DO NOTHING"#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(&fresh.salt)
    .bind(&fresh.hash)
    .bind(p.now())
    .execute(&mut *conn)
    .await?;
    let row: SeedRow = sqlx::query_as(
        r#"SELECT "id", "seed", "salt", "hash", "nextNonce", "clientSeed" FROM "ServerSeed"
           WHERE "userId" = $1 AND "revealedAt" IS NULL FOR UPDATE"#,
    )
    .bind(user_id)
    .fetch_one(&mut *conn)
    .await?;
    // Legacy seeds keep their plain-text value until rotated.
    let seed = match &row.salt {
        Some(salt) => derive_server_seed(&p.settings.seed_master_key()?, salt),
        None => row.seed,
    };
    Ok(ActiveSeed { id: row.id, seed, hash: row.hash, next_nonce: row.next_nonce, client_seed: row.client_seed })
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct RevealedSeed {
    pub id: String,
    pub seed: String,
    pub hash: String,
    pub next_nonce: i32,
    #[serde(with = "iso::option")]
    pub revealed_at: Option<NaiveDateTime>,
}

/// What the user can see of their verifiable draw (never the active seed).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FairnessState {
    pub active_seed_hash: String,
    pub next_nonce: i32,
    pub client_seed: Option<String>,
    /// false = the client seed is still to be chosen (the browser does it automatically before the next opening).
    pub client_seed_bound: bool,
    pub revealed_seeds: Vec<RevealedSeed>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedSeed {
    pub id: String,
    pub seed: String,
    pub hash: String,
    #[serde(with = "iso::option")]
    pub revealed_at: Option<NaiveDateTime>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RarityMismatch {
    pub opening_id: String,
    pub nonce: i32,
    pub expected: String,
    pub actual: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoMismatch {
    pub opening_id: String,
    pub nonce: i32,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unverifiable {
    pub opening_id: String,
    pub nonce: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoilMismatch {
    pub opening_id: String,
    pub nonce: i32,
    pub expected: bool,
    pub actual: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyReport {
    pub seed: VerifiedSeed,
    pub hash_matches: bool,
    pub checked: usize,
    pub mismatches: Vec<RarityMismatch>,
    pub photo_mismatches: Vec<PhotoMismatch>,
    pub photo_unverifiable: Vec<Unverifiable>,
    pub foil_mismatches: Vec<FoilMismatch>,
}

/// 1 to 64 characters from A-Z, a-z, 0-9, _ and -.
pub fn is_valid_client_seed(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct OpeningRow {
    id: String,
    purchase_id: String,
    index: i32,
    client_seed: String,
    nonce: i32,
    rarity: String,
    photo_id: String,
    is_new: bool,
    foil: bool,
    foil_chance: Option<f64>,
    pity_legendary_before: i32,
    pity_rare_before: i32,
    created_at: NaiveDateTime,
    /// Photos of the drawn rarity the draw left out (hidden by moderation, flag `excludeHiddenFromDraws`).
    excluded_photo_ids: Vec<String>,
    draw_config: Value,
    series_id: String,
    rarities: Value,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct HistoryPhoto {
    id: String,
    rarity: String,
    /// When the photo entered the draw (its creation, or the approval of a photo added after publication).
    released_at: NaiveDateTime,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct HistoryOpening {
    photo_id: String,
    purchase_id: String,
    index: i32,
    created_at: NaiveDateTime,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct HistoryCraft {
    photo_id: String,
    created_at: NaiveDateTime,
}

struct SeriesHistory {
    photos: Vec<HistoryPhoto>,
    openings: Vec<HistoryOpening>,
    crafts: Vec<HistoryCraft>,
}

impl Economy {
    pub async fn fairness_state(&self, user_id: &str) -> Result<FairnessState> {
        let mut tx = self.p.pool.begin().await?;
        let active = lock_active_seed(&mut tx, &self.p, user_id).await?;
        tx.commit().await?;
        let revealed_seeds: Vec<RevealedSeed> = sqlx::query_as(
            r#"SELECT "id", "seed", "hash", "nextNonce", "revealedAt" FROM "ServerSeed"
               WHERE "userId" = $1 AND "revealedAt" IS NOT NULL ORDER BY "revealedAt" DESC LIMIT 10"#,
        )
        .bind(user_id)
        .fetch_all(&self.p.pool)
        .await?;
        Ok(FairnessState {
            active_seed_hash: active.hash,
            next_nonce: active.next_nonce,
            client_seed_bound: active.client_seed.is_some(),
            client_seed: active.client_seed,
            revealed_seeds,
        })
    }

    /// Sets the client seed of the active server seed. It is chosen after the hash is published: the server cannot know it
    /// in advance.
    pub async fn set_client_seed(&self, user_id: &str, client_seed: &str) -> Result<()> {
        if !is_valid_client_seed(client_seed) {
            return Err(Error::with_message(ErrorCode::INVALID_CLIENT_SEED, "1 to 64 characters from A-Z, a-z, 0-9, _ and -"));
        }
        let mut tx = self.p.pool.begin().await?;
        let seed = lock_active_seed(&mut tx, &self.p, user_id).await?;
        sqlx::query(r#"UPDATE "ServerSeed" SET "clientSeed" = $2 WHERE "id" = $1"#).bind(&seed.id).bind(client_seed).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }

    /// Reveals the active seed, creates a new one (without a client seed: it will be chosen after the new hash is
    /// published), and returns the verification of the revealed draws. Not possible while a purchase is in progress.
    pub async fn rotate_seed(&self, user_id: &str) -> Result<VerifyReport> {
        let mut tx = self.p.pool.begin().await?;
        let in_progress: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Purchase" WHERE "userId" = $1 AND "status" IN ('PENDING', 'PAID')"#)
            .bind(user_id)
            .fetch_one(&mut *tx)
            .await?;
        if in_progress > 0 {
            return Err(Error::with_message(ErrorCode::ROTATION_BLOCKED, "A purchase is in progress: try again once it has finished."));
        }
        let current = lock_active_seed(&mut tx, &self.p, user_id).await?;
        sqlx::query(r#"UPDATE "ServerSeed" SET "revealedAt" = $2, "seed" = $3 WHERE "id" = $1"#)
            .bind(&current.id)
            .bind(self.p.now())
            .bind(&current.seed)
            .execute(&mut *tx)
            .await?;
        lock_active_seed(&mut tx, &self.p, user_id).await?;
        tx.commit().await?;
        self.verify_seed(user_id, &current.id).await
    }

    /// Recomputes every opening made with a revealed seed: the rarity (seed + pity), the photo (number u2 + the rarity's
    /// photos + the user's collection at that moment) AND the foil (number u3 + the opening's foil chance). Assumption: a
    /// case's drawConfig and a series' photos no longer change once openings have started, except for photos added after
    /// publication, which enter the computation only from their approval (`releasedAt`), and photos hidden by moderation,
    /// which an opening records as left out (`excludedPhotoIds`, flag `excludeHiddenFromDraws`).
    pub async fn verify_seed(&self, user_id: &str, seed_id: &str) -> Result<VerifyReport> {
        let seed: Option<RevealedSeed> =
            sqlx::query_as(r#"SELECT "id", "seed", "hash", "nextNonce", "revealedAt" FROM "ServerSeed" WHERE "id" = $1 AND "userId" = $2"#)
                .bind(seed_id)
                .bind(user_id)
                .fetch_optional(&self.p.pool)
                .await?;
        let seed = seed.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
        if seed.revealed_at.is_none() {
            return Err(Error::app(ErrorCode::SEED_NOT_REVEALED));
        }

        let openings: Vec<OpeningRow> = sqlx::query_as(
            r#"SELECT o."id", o."purchaseId", o."index", o."clientSeed", o."nonce", o."rarity", o."photoId", o."isNew", o."foil", o."foilChance",
                      o."pityLegendaryBefore", o."pityRareBefore", o."createdAt", COALESCE(o."excludedPhotoIds", '{}') AS "excludedPhotoIds",
                      c."drawConfig", c."seriesId", s."rarities"
               FROM "Opening" o JOIN "Case" c ON c."id" = o."caseId" JOIN "Series" s ON s."id" = c."seriesId"
               WHERE o."serverSeedId" = $1 ORDER BY o."nonce" ASC"#,
        )
        .bind(&seed.id)
        .fetch_all(&self.p.pool)
        .await?;

        let mut mismatches = Vec::new();
        let mut photo_mismatches = Vec::new();
        let mut photo_unverifiable = Vec::new();
        let mut foil_mismatches = Vec::new();
        // Collection history per series, to reconstruct what the user owned at each draw.
        let mut history: HashMap<String, SeriesHistory> = HashMap::new();

        for o in &openings {
            let (u1, u2, u3) = draw_floats(&seed.seed, &o.client_seed, i64::from(o.nonce));
            // The foil roll is independent of the rest of the draw. Openings made before foils existed have none (foilChance null).
            let expected_foil = o.foil_chance.is_some_and(|chance| is_foil(u3, chance));
            if expected_foil != o.foil {
                foil_mismatches.push(FoilMismatch { opening_id: o.id.clone(), nonce: o.nonce, expected: expected_foil, actual: o.foil });
            }
            let pity = Pity { since_legendary: o.pity_legendary_before, since_rare: o.pity_rare_before };
            let tiers = parse_tiers(&o.rarities)?;
            let expected = roll_rarity(u1, pity, &DrawConfig::parse(&o.draw_config)?);
            let expected_key = tiers.get(expected).map(|t| t.key.as_str());
            if expected_key != Some(o.rarity.as_str()) {
                mismatches.push(RarityMismatch {
                    opening_id: o.id.clone(),
                    nonce: o.nonce,
                    expected: expected_key.unwrap_or("?").to_string(),
                    actual: o.rarity.clone(),
                });
                continue; // the photo depends on the rarity: no point comparing it
            }

            if !history.contains_key(&o.series_id) {
                let h = self.load_series_history(user_id, &o.series_id).await?;
                history.insert(o.series_id.clone(), h);
            }
            let h = &history[&o.series_id];

            let pool_at: Vec<&HistoryPhoto> =
                h.photos.iter().filter(|p| p.rarity == o.rarity && p.released_at <= o.created_at && !o.excluded_photo_ids.contains(&p.id)).collect();
            let mut owned_base: HashSet<&str> = h
                .openings
                .iter()
                .filter(|x| x.created_at < o.created_at || (x.created_at == o.created_at && x.purchase_id == o.purchase_id && x.index < o.index))
                .map(|x| x.photo_id.as_str())
                .collect();
            owned_base.extend(h.crafts.iter().filter(|c| c.created_at < o.created_at).map(|c| c.photo_id.as_str()));

            // Craft or another purchase in the same millisecond: the exact order cannot be verified, so both hypotheses are tested.
            let tied: Vec<&str> = h
                .crafts
                .iter()
                .filter(|c| c.created_at == o.created_at)
                .map(|c| c.photo_id.as_str())
                .chain(h.openings.iter().filter(|x| x.created_at == o.created_at && x.purchase_id != o.purchase_id).map(|x| x.photo_id.as_str()))
                .collect();
            let mut variants = vec![owned_base.clone()];
            if !tied.is_empty() {
                let mut with_tied = owned_base;
                with_tied.extend(tied.iter().copied());
                variants.push(with_tied);
            }

            if pool_at.is_empty() {
                photo_mismatches.push(PhotoMismatch { opening_id: o.id.clone(), nonce: o.nonce, reason: "no photo in this rarity".into() });
                continue;
            }
            let ok = variants.iter().any(|owned| {
                let photo = pick_photo(u2, &pool_at, |p| owned.contains(p.id.as_str())).expect("pool is not empty");
                photo.id == o.photo_id && !owned.contains(photo.id.as_str()) == o.is_new
            });
            if ok {
                continue;
            }
            if !tied.is_empty() {
                photo_unverifiable.push(Unverifiable { opening_id: o.id.clone(), nonce: o.nonce });
            } else {
                photo_mismatches.push(PhotoMismatch {
                    opening_id: o.id.clone(),
                    nonce: o.nonce,
                    reason: "photo or “new” status differs from the computation".into(),
                });
            }
        }

        Ok(VerifyReport {
            hash_matches: hash_seed(&seed.seed) == seed.hash,
            seed: VerifiedSeed { id: seed.id, seed: seed.seed, hash: seed.hash, revealed_at: seed.revealed_at },
            checked: openings.len(),
            mismatches,
            photo_mismatches,
            photo_unverifiable,
            foil_mismatches,
        })
    }

    async fn load_series_history(&self, user_id: &str, series_id: &str) -> Result<SeriesHistory> {
        let photos = sqlx::query_as(r#"SELECT "id", "rarity", "releasedAt" FROM "Photo" WHERE "seriesId" = $1 AND "isBonus" = false AND "pendingAt" IS NULL ORDER BY "number" ASC"#)
            .bind(series_id)
            .fetch_all(&self.p.pool)
            .await?;
        let openings = sqlx::query_as(
            r#"SELECT o."photoId", o."purchaseId", o."index", o."createdAt" FROM "Opening" o JOIN "Case" c ON c."id" = o."caseId"
               WHERE o."userId" = $1 AND c."seriesId" = $2"#,
        )
        .bind(user_id)
        .bind(series_id)
        .fetch_all(&self.p.pool)
        .await?;
        let crafts = sqlx::query_as(
            r#"SELECT "photoId", "createdAt" FROM "ShardTransaction"
               WHERE "userId" = $1 AND "seriesId" = $2 AND "reason" = 'CRAFT' AND "photoId" IS NOT NULL"#,
        )
        .bind(user_id)
        .bind(series_id)
        .fetch_all(&self.p.pool)
        .await?;
        Ok(SeriesHistory { photos, openings, crafts })
    }
}
