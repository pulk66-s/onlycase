//! Creator studio (`src/server/creator.ts`): creator mode, collections, photos, rarities, drops (cases), publication,
//! and the catalogue reads (marketplace, a creator's shop, "my collections", creator search).

use std::collections::{BTreeMap, HashMap};

use chrono::NaiveDateTime;
use draw_engine::config::PITY_DISABLED;
use draw_engine::rarity::{parse_tiers, Tier};
use draw_engine::{DrawConfig, PityConfig};
use economy::draw::FREE_PROVIDERS;
use economy::revenue_share::{creator_share_of_sales, ShareConfig};
use platform::db::new_id;
use platform::i18n::{interpolate, Locale};
use platform::media_url::MediaUrls;
use platform::text::{js_len, js_slice, js_trim};
use platform::{vars, AppState, Error, ErrorCode, Flag, Platform, Result, Vars};
use serde::Serialize;
use serde_json::Value;
use sqlx::PgConnection;

use crate::creator_rules::{is_valid_handle, price_error, MAX_PHOTOS_PER_SERIES, MAX_PREVIEWS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH, MIN_RATE};
use crate::media::media_kind_of;
use crate::model_releases::{check_depicted, delete_release_files, depicted_for_studio, save_depicted, DepictedInput, StudioDepicted};
use crate::opening_fx::{is_default_fx, parse_opening_fx, read_opening_fx, OpeningFx};
use crate::rarity::{default_rates, shard_config_from_tiers, tier_key, unique_slug, MAX_TIERS, MIN_TIERS};
use crate::storage::{delete_image, save_image, stored_size, Kind};
use crate::storage_quota::{assert_draft_room, open_upload};
use crate::util::{js_nums, js_round, js_to_fixed, JsNum};

/// Creator KYC: `KYC_VERIFICATION=mock` (development only) verifies identity at once; otherwise the creator verifies at the
/// configured provider (see [`crate::kyc`]).
fn kyc_mock(p: &Platform) -> bool {
    p.settings.is("KYC_VERIFICATION", "mock") && !p.settings.production()
}

#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub struct CreatorRow {
    pub id: String,
    pub user_id: String,
    pub handle: String,
    pub display_name: String,
    pub bio: Option<String>,
    pub active: bool,
    pub kyc_verified_at: Option<NaiveDateTime>,
    pub public_page: bool,
    pub revenue_share_bps: i32,
    pub created_at: NaiveDateTime,
}

const CREATOR_COLUMNS: &str = r#""id", "userId", "handle", "displayName", "bio", "active", "kycVerifiedAt", "publicPage", "revenueShareBps", "createdAt""#;

#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub struct SeriesRow {
    pub id: String,
    pub creator_id: String,
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub cover_key: Option<String>,
    pub rights_attested_at: Option<NaiveDateTime>,
    pub combat_allowed_at: Option<NaiveDateTime>,
    pub rarities: Value,
    pub status: String,
    pub review_note: Option<String>,
    pub shard_config: Value,
    pub created_at: NaiveDateTime,
}

const SERIES_COLUMNS: &str = r#"s."id", s."creatorId", s."slug", s."title", s."description", s."coverKey", s."rightsAttestedAt", s."combatAllowedAt", s."rarities",
    s."status"::text AS "status", s."reviewNote", s."shardConfig", s."createdAt""#;

async fn find_creator(p: &Platform, user_id: &str) -> Result<Option<CreatorRow>> {
    Ok(sqlx::query_as(&format!(r#"SELECT {CREATOR_COLUMNS} FROM "Creator" WHERE "userId" = $1"#)).bind(user_id).fetch_optional(&p.pool).await?)
}

/// `requireCreator`: the member's creator profile, which must be active.
pub async fn require_creator(p: &Platform, user_id: &str) -> Result<CreatorRow> {
    match find_creator(p, user_id).await? {
        Some(c) if c.active => Ok(c),
        _ => Err(Error::msg(ErrorCode::CREATOR_REQUIRED, "Enable your creator account to continue.")),
    }
}

pub(crate) async fn owned_series(p: &Platform, user_id: &str, series_id: &str) -> Result<(CreatorRow, SeriesRow)> {
    let creator = require_creator(p, user_id).await?;
    let series: Option<SeriesRow> = sqlx::query_as(&format!(r#"SELECT {SERIES_COLUMNS} FROM "Series" s WHERE s."id" = $1 AND s."creatorId" = $2"#))
        .bind(series_id)
        .bind(&creator.id)
        .fetch_optional(&p.pool)
        .await?;
    let series = series.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    not_taken_down(p, series_id).await?;
    Ok((creator, series))
}

/// `notTakenDown`: a collection under an emergency takedown (`moderation::legal`) is frozen in the studio; the creator is
/// not told why.
async fn not_taken_down(p: &Platform, series_id: &str) -> Result<()> {
    let down: Option<bool> = sqlx::query_scalar(r#"SELECT "takenDownAt" IS NOT NULL FROM "Series" WHERE "id" = $1"#).bind(series_id).fetch_optional(&p.pool).await?;
    if down == Some(true) {
        return Err(Error::msg(ErrorCode::SERIES_LOCKED, "This collection can't be changed right now."));
    }
    Ok(())
}

fn require_draft(status: &str) -> Result<()> {
    if status != "DRAFT" {
        return Err(Error::msg(
            ErrorCode::SERIES_LOCKED,
            "This collection is submitted or published: its photos and their rarities can no longer change. Create a new collection.",
        ));
    }
    Ok(())
}

/// `input?.trim().slice(0, max) || null`.
fn trimmed_or_null(s: Option<&str>, max: usize) -> Option<String> {
    platform::text::note(s, max)
}

/* ---------- Creator mode ---------- */

#[derive(Debug, Clone, Default)]
pub struct EnableCreatorInput {
    pub handle: String,
    pub display_name: String,
    pub bio: Option<String>,
    pub accept_terms: bool,
}

/// `enableCreator`: terms accepted, verified age, valid handle and name; creates the profile or re-opens it (same handle).
pub async fn enable_creator(p: &Platform, user_id: &str, input: EnableCreatorInput) -> Result<()> {
    if !input.accept_terms {
        return Err(Error::msg(ErrorCode::CONSENT_REQUIRED, "Accept the creator terms to continue."));
    }
    let user: (Option<NaiveDateTime>, String) = sqlx::query_as(r#"SELECT "ageVerifiedAt", "role"::text FROM "User" WHERE "id" = $1"#)
        .bind(user_id)
        .fetch_optional(&p.pool)
        .await?
        .ok_or_else(|| Error::internal("No User found"))?;
    p.flags.assert_age_verified_with(user.0, Some("Your age must be verified to become a creator.")).await?;

    let existing = find_creator(p, user_id).await?;
    let handle = js_trim(existing.as_ref().map(|c| c.handle.as_str()).unwrap_or(&input.handle)).to_lowercase();
    if !is_valid_handle(&handle) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Handle: 3 to 24 characters (a-z, 0-9, _)."));
    }
    let display_name = js_trim(&input.display_name).to_string();
    if js_len(&display_name) < 2 || js_len(&display_name) > 40 {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Display name: 2 to 40 characters."));
    }
    let bio = trimmed_or_null(input.bio.as_deref(), 300);
    let now = p.now();
    let kyc_now = kyc_mock(p).then_some(now);

    let result: Result<()> = async {
        let mut tx = p.pool.begin().await?;
        match &existing {
            Some(c) => {
                sqlx::query(r#"UPDATE "Creator" SET "active" = true, "displayName" = $2, "bio" = $3, "kycVerifiedAt" = $4 WHERE "id" = $1"#)
                    .bind(&c.id)
                    .bind(&display_name)
                    .bind(&bio)
                    .bind(c.kyc_verified_at.or(kyc_now))
                    .execute(&mut *tx)
                    .await?;
            }
            None => {
                sqlx::query(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName", "bio", "kycVerifiedAt") VALUES ($1, $2, $3, $4, $5, $6)"#)
                    .bind(new_id())
                    .bind(user_id)
                    .bind(&handle)
                    .bind(&display_name)
                    .bind(&bio)
                    .bind(kyc_now)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        if user.1 == "USER" {
            sqlx::query(r#"UPDATE "User" SET "role" = 'CREATOR' WHERE "id" = $1"#).bind(user_id).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(())
    }
    .await;
    match result {
        Err(e) if e.is_unique_violation() => Err(Error::msg(ErrorCode::HANDLE_TAKEN, "This handle is already taken.")),
        other => other,
    }
}

/// `disableCreator`: back to a regular account. Drops and plans go off sale; buyers' collections stay intact.
pub async fn disable_creator(p: &Platform, user_id: &str) -> Result<()> {
    let Some(creator) = find_creator(p, user_id).await? else { return Ok(()) };
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"UPDATE "Creator" SET "active" = false WHERE "id" = $1"#).bind(&creator.id).execute(&mut *tx).await?;
    sqlx::query(r#"UPDATE "Case" SET "active" = false WHERE "seriesId" IN (SELECT "id" FROM "Series" WHERE "creatorId" = $1)"#)
        .bind(&creator.id)
        .execute(&mut *tx)
        .await?;
    // Subscriptions stop renewing at the end of their period; subscribers keep the openings already credited.
    sqlx::query(r#"UPDATE "SubscriptionPlan" SET "active" = false WHERE "creatorId" = $1"#).bind(&creator.id).execute(&mut *tx).await?;
    sqlx::query(r#"UPDATE "User" SET "role" = 'USER' WHERE "id" = $1 AND "role" = 'CREATOR'"#).bind(user_id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

/* ---------- Collections (series) ---------- */

fn default_tiers_json() -> Value {
    serde_json::to_value(draw_engine::rarity::default_tiers()).expect("tiers")
}

fn check_title(t: &str) -> Result<()> {
    if js_len(t) < 2 || js_len(t) > 60 {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Title: 2 to 60 characters."));
    }
    Ok(())
}

/// `createSeries`: a draft collection with the default rarities. Returns `(id, slug)`.
pub async fn create_series(p: &Platform, user_id: &str, title: &str, description: Option<&str>) -> Result<(String, String)> {
    let creator = require_creator(p, user_id).await?;
    let title = js_trim(title);
    check_title(title)?;
    assert_draft_room(p, user_id, &creator.id).await?;
    let (id, slug) = (new_id(), unique_slug(title));
    let tiers = draw_engine::rarity::default_tiers();
    sqlx::query(
        r#"INSERT INTO "Series" ("id", "creatorId", "slug", "title", "description", "status", "rarities", "shardConfig")
           VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7)"#,
    )
    .bind(&id)
    .bind(&creator.id)
    .bind(&slug)
    .bind(title)
    .bind(trimmed_or_null(description, 500))
    .bind(default_tiers_json())
    .bind(serde_json::to_value(shard_config_from_tiers(&tiers)).expect("shards"))
    .execute(&p.pool)
    .await?;
    Ok((id, slug))
}

/// `updateSeries`: `description` is `None` when absent, `Some(None)` to clear it.
/// `combat_allowed`: the creator's consent to card combat with this collection's photos (off by default). Only the creator
/// of the collection switches it (`owned_series`); the date is set when it turns on, kept while unchanged, cleared when off.
pub async fn update_series(
    p: &Platform,
    user_id: &str,
    series_id: &str,
    title: Option<&str>,
    description: Option<Option<&str>>,
    combat_allowed: Option<bool>,
) -> Result<()> {
    let (creator, _) = owned_series(p, user_id, series_id).await?;
    let title = match title {
        Some(t) => {
            let t = js_trim(t);
            check_title(t)?;
            Some(t.to_string())
        }
        None => None,
    };
    let description = description.map(|d| trimmed_or_null(d, 500));
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    // A legal consent: every real switch is recorded in CombatConsent (collection, creator, member who acted, on/off, date).
    if let Some(allowed) = combat_allowed {
        // Deleted meanwhile (after the ownership check): NOT_FOUND, like Prisma's P2025 in the TypeScript.
        let current: Option<NaiveDateTime> = sqlx::query_scalar(r#"SELECT "combatAllowedAt" FROM "Series" WHERE "id" = $1 FOR UPDATE"#)
            .bind(series_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| Error::app(ErrorCode::NOT_FOUND))?;
        if allowed != current.is_some() {
            sqlx::query(r#"INSERT INTO "CombatConsent" ("id", "seriesId", "creatorId", "userId", "allowed", "createdAt") VALUES ($1, $2, $3, $4, $5, $6)"#)
                .bind(new_id())
                .bind(series_id)
                .bind(&creator.id)
                .bind(user_id)
                .bind(allowed)
                .bind(now)
                .execute(&mut *tx)
                .await?;
        }
    }
    let updated = sqlx::query(
        r#"UPDATE "Series" SET "title" = COALESCE($2, "title"), "description" = CASE WHEN $3 THEN $4 ELSE "description" END,
           "combatAllowedAt" = CASE WHEN $5::boolean IS NULL THEN "combatAllowedAt" WHEN NOT $5 THEN NULL ELSE COALESCE("combatAllowedAt", $6) END
           WHERE "id" = $1"#,
    )
    .bind(series_id)
    .bind(title)
    .bind(description.is_some())
    .bind(description.flatten())
    .bind(combat_allowed)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    // A collection deleted meanwhile matches no row (Prisma's P2025 in the TypeScript): NOT_FOUND.
    if updated.rows_affected() == 0 {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    tx.commit().await?;
    Ok(())
}

/// `deleteSeries`: a draft without purchases, with its photos, drops and files.
pub async fn delete_series(p: &Platform, user_id: &str, series_id: &str) -> Result<()> {
    let (_, series) = owned_series(p, user_id, series_id).await?;
    require_draft(&series.status)?;
    // Evidence under a legal hold or a takedown (`moderation::legal`) is never destroyed; the creator is not told why.
    {
        let mut conn = p.pool.acquire().await?;
        if platform::legal_hold::is_series_held(&mut conn, series_id).await? {
            return Err(Error::msg(ErrorCode::SERIES_LOCKED, "This collection can't be deleted right now."));
        }
    }
    let keys: Vec<String> = sqlx::query_scalar(r#"SELECT "storageKey" FROM "Photo" WHERE "seriesId" = $1"#).bind(series_id).fetch_all(&p.pool).await?;
    let purchases: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Purchase" p JOIN "Case" c ON c."id" = p."caseId" WHERE c."seriesId" = $1"#)
        .bind(series_id)
        .fetch_one(&p.pool)
        .await?;
    if purchases > 0 {
        return Err(Error::msg(ErrorCode::SERIES_LOCKED, "This collection already has purchases."));
    }
    // A draft never went online: its model releases (if any) go with it. The rows cascade; the encrypted files are removed below.
    let releases: Vec<String> = sqlx::query_scalar(r#"SELECT "storageKey" FROM "ModelRelease" WHERE "seriesId" = $1"#).bind(series_id).fetch_all(&p.pool).await?;
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"DELETE FROM "Case" WHERE "seriesId" = $1"#).bind(series_id).execute(&mut *tx).await?;
    sqlx::query(r#"DELETE FROM "Photo" WHERE "seriesId" = $1"#).bind(series_id).execute(&mut *tx).await?;
    let deleted = sqlx::query(r#"DELETE FROM "Series" WHERE "id" = $1"#).bind(series_id).execute(&mut *tx).await?;
    // Deleted meanwhile (Prisma's P2025 in the TypeScript): NOT_FOUND, nothing else removed.
    if deleted.rows_affected() == 0 {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    tx.commit().await?;
    for k in &keys {
        delete_image(p, Some(k)).await;
    }
    delete_image(p, series.cover_key.as_deref()).await;
    delete_release_files(p, &releases).await;
    Ok(())
}

/// `setCover`: stores the new cover, then removes the old file.
pub async fn set_cover(p: &Platform, user_id: &str, series_id: &str, image: Vec<u8>) -> Result<()> {
    let (_, series) = owned_series(p, user_id, series_id).await?;
    let quota = open_upload(p, user_id, "cover", image.len() as i64).await?;
    let key = save_image(p, image, Kind::Cover).await?;
    if let Some(gate) = &quota {
        let counted = async { gate.commit(p, stored_size(p, &key).await? as i64).await }.await;
        if let Err(e) = counted {
            delete_image(p, Some(&key)).await;
            return Err(e);
        }
    }
    // Never leave an orphan file behind: the new cover goes if the collection can't point at it.
    // A collection deleted meanwhile matches no row (Prisma's P2025 in the TypeScript): same cleanup, NOT_FOUND.
    match sqlx::query(r#"UPDATE "Series" SET "coverKey" = $2 WHERE "id" = $1"#).bind(series_id).bind(&key).execute(&p.pool).await {
        Ok(done) if done.rows_affected() > 0 => {}
        Ok(_) => {
            delete_image(p, Some(&key)).await;
            return Err(Error::app(ErrorCode::NOT_FOUND));
        }
        Err(e) => {
            delete_image(p, Some(&key)).await;
            return Err(e.into());
        }
    }
    delete_image(p, series.cover_key.as_deref()).await;
    Ok(())
}

/* ---------- Photos ---------- */

#[derive(Debug, Clone, Default)]
pub struct AddPhotoMeta {
    pub title: Option<String>,
    pub rarity: Option<String>,
    pub is_bonus: Option<bool>,
}

async fn count_photos(p: &Platform, series_id: &str, filter: &str) -> Result<i64> {
    Ok(sqlx::query_scalar(&format!(r#"SELECT count(*) FROM "Photo" WHERE "seriesId" = $1 {filter}"#)).bind(series_id).fetch_one(&p.pool).await?)
}

/// `assertAddableRarity`: a photo added to a live collection joins a rarity that already has photos, so the drops'
/// odds per rarity stay the same (the photo only shares its rarity's chance) and stay verifiable.
async fn assert_addable_rarity(p: &Platform, series_id: &str, rarity: &str) -> Result<()> {
    let n: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Photo" WHERE "seriesId" = $1 AND "rarity" = $2 AND "isBonus" = false AND "pendingAt" IS NULL"#)
        .bind(series_id)
        .bind(rarity)
        .fetch_one(&p.pool)
        .await?;
    if n == 0 {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "After publication, a photo can only join a rarity that already has photos (the drop odds are locked)."));
    }
    Ok(())
}

/// `addPhoto`: one photo (60 at most, one bonus) in a draft collection, or in a live one where it waits for a
/// moderator (`pendingAt`): in a rarity that already has photos, never as the bonus. Returns `(id, number)`.
pub async fn add_photo(p: &AppState, user_id: &str, series_id: &str, image: Vec<u8>, meta: AddPhotoMeta) -> Result<(String, i32)> {
    add_photo_attested(p, user_id, series_id, image, meta, None).await
}

/// `addPhoto` with `meta.depicted`: with the `modelReleases` flag on, a photo added to a live collection comes with the
/// people depicted, attested again; without them it is refused. Ignored for drafts and while the flag is off.
pub async fn add_photo_attested(p: &AppState, user_id: &str, series_id: &str, image: Vec<u8>, meta: AddPhotoMeta, depicted: Option<&[DepictedInput]>) -> Result<(String, i32)> {
    let (creator, series) = owned_series(p, user_id, series_id).await?;
    // Live collection: the photo waits for a moderator before members can see or draw it.
    let after_publication = series.status == "LIVE";
    if series.status == "IN_REVIEW" {
        return Err(Error::msg(ErrorCode::SERIES_LOCKED, "This collection is being reviewed: withdraw it from review to change it."));
    }
    if !after_publication {
        require_draft(&series.status)?;
    }
    let depicted = if after_publication && p.flags.is_enabled(Flag::ModelReleases).await? { Some(check_depicted(depicted)?) } else { None };
    let count = count_photos(p, series_id, "").await?;
    if count >= MAX_PHOTOS_PER_SERIES {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "A collection can hold at most {max} photos.", vars! { "max" => MAX_PHOTOS_PER_SERIES }));
    }
    let is_bonus = meta.is_bonus.unwrap_or(false);
    if is_bonus && after_publication {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "The bonus photo can't change after publication."));
    }
    if is_bonus && count_photos(p, series_id, r#"AND "isBonus" = true"#).await? > 0 {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "There can only be one bonus photo per collection."));
    }
    let tiers = parse_tiers(&series.rarities)?;
    if let Some(r) = &meta.rarity {
        if !tiers.iter().any(|t| &t.key == r) {
            return Err(Error::msg(ErrorCode::INVALID_INPUT, "Unknown rarity for this collection."));
        }
    }
    if after_publication {
        assert_addable_rarity(p, series_id, meta.rarity.as_deref().unwrap_or(&tiers[0].key)).await?;
    }
    let already_pending = after_publication && count_photos(p, series_id, r#"AND "pendingAt" IS NOT NULL"#).await? > 0;
    let quota = open_upload(p, user_id, "photo", image.len() as i64).await?;
    // The image is checked (and stored) first: a refused file never records an attestation.
    let key = save_image(p, image, Kind::Photo).await?;
    if let Some(gate) = &quota {
        let counted = async { gate.commit(p, stored_size(p, &key).await? as i64).await }.await;
        if let Err(e) = counted {
            delete_image(p, Some(&key)).await;
            return Err(e);
        }
    }
    if let Some(list) = &depicted {
        let saved = async {
            let mut tx = p.pool.begin().await?;
            save_depicted(&mut tx, series_id, list, user_id, p.now()).await?;
            tx.commit().await?;
            Ok::<(), Error>(())
        }
        .await;
        if let Err(e) = saved {
            delete_image(p, Some(&key)).await;
            return Err(e);
        }
    }
    let title = js_slice(js_trim(meta.title.as_deref().unwrap_or("")), 60).to_string();
    let title = if title.is_empty() { format!("Photo {}", count + 1) } else { title };
    let rarity = if is_bonus { tiers[tiers.len() - 1].key.clone() } else { meta.rarity.clone().unwrap_or_else(|| tiers[0].key.clone()) };
    // Numbering is unique per collection; on a race, we retry with the next number.
    for _ in 0..5 {
        let last: Option<i32> = sqlx::query_scalar(r#"SELECT max("number") FROM "Photo" WHERE "seriesId" = $1"#).bind(series_id).fetch_one(&p.pool).await?;
        let id = new_id();
        let number = last.unwrap_or(0) + 1;
        let now = p.now();
        let inserted = sqlx::query(
            r#"INSERT INTO "Photo" ("id", "seriesId", "number", "title", "rarity", "storageKey", "isBonus", "pendingAt", "releasedAt", "createdAt")
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)"#,
        )
        .bind(&id)
        .bind(series_id)
        .bind(number)
        .bind(&title)
        .bind(&rarity)
        .bind(&key)
        .bind(is_bonus)
        .bind(after_publication.then_some(now))
        .bind(now)
        .execute(&p.pool)
        .await
        .map_err(Error::from);
        match inserted {
            Ok(_) => {
                if after_publication {
                    // A new photo replaces the reason a previous one was refused for.
                    if series.review_note.is_some() {
                        sqlx::query(r#"UPDATE "Series" SET "reviewNote" = NULL WHERE "id" = $1"#).bind(series_id).execute(&p.pool).await?;
                    }
                    // One email per batch: only the first photo waiting in this collection alerts the moderators.
                    if !already_pending {
                        let (title, display_name, handle) = (series.title.clone(), creator.display_name.clone(), creator.handle.clone());
                        let subject_title = title.clone();
                        mail::review_alerts::spawn_notify_review(
                            p,
                            mail::review_alerts::ReviewAlert {
                                kind: "PHOTOS_SUBMITTED",
                                section: mail::review_alerts::ReviewSection::Review,
                                subject: Box::new(move |l| platform::i18n::translate(l, "New photos to review: {title}", &vars! { "title" => &subject_title })),
                                lines: Box::new(move |l| {
                                    vec![Some(platform::i18n::translate(
                                        l,
                                        "{creator} (@{handle}) added photos to the live collection \"{title}\".",
                                        &vars! { "creator" => &display_name, "handle" => &handle, "title" => &title },
                                    ))]
                                }),
                            },
                        );
                    }
                }
                return Ok((id, number));
            }
            Err(e) if e.is_unique_violation() => continue,
            Err(e) => {
                delete_image(p, Some(&key)).await;
                return Err(e);
            }
        }
    }
    delete_image(p, Some(&key)).await;
    Err(Error::msg(ErrorCode::INVALID_INPUT, "Could not add the photo, try again."))
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct OwnedPhoto {
    series_id: String,
    title: String,
    storage_key: String,
    is_bonus: bool,
    is_preview: bool,
    rarity: String,
    pending_at: Option<NaiveDateTime>,
    series_status: String,
    rarities: Value,
}

async fn owned_photo(p: &Platform, user_id: &str, photo_id: &str) -> Result<OwnedPhoto> {
    let creator = require_creator(p, user_id).await?;
    let photo: Option<OwnedPhoto> = sqlx::query_as(
        r#"SELECT ph."seriesId", ph."title", ph."storageKey", ph."isBonus", ph."isPreview", ph."rarity", ph."pendingAt", s."status"::text AS "seriesStatus", s."rarities"
           FROM "Photo" ph JOIN "Series" s ON s."id" = ph."seriesId" WHERE ph."id" = $1 AND s."creatorId" = $2"#,
    )
    .bind(photo_id)
    .bind(&creator.id)
    .fetch_optional(&p.pool)
    .await?;
    let photo = photo.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    not_taken_down(p, &photo.series_id).await?;
    Ok(photo)
}

#[derive(Debug, Clone, Default)]
pub struct UpdatePhotoInput {
    pub title: Option<String>,
    pub rarity: Option<String>,
    pub is_bonus: Option<bool>,
    pub is_preview: Option<bool>,
}

/// `updatePhoto`: the title and the teaser flag stay editable; rarity and bonus only while the collection is a draft.
pub async fn update_photo(p: &Platform, user_id: &str, photo_id: &str, input: UpdatePhotoInput) -> Result<()> {
    let photo = owned_photo(p, user_id, photo_id).await?;
    let mut title = None;
    let mut is_preview = None;
    let mut is_bonus = None;
    let mut rarity = None;
    if let Some(t) = &input.title {
        let t = js_slice(js_trim(t), 60).to_string();
        title = Some(if t.is_empty() { photo.title.clone() } else { t });
    }
    // The teaser doesn't affect the draw, so it stays editable after publication.
    if let Some(want) = input.is_preview.filter(|w| *w != photo.is_preview) {
        if want && photo.pending_at.is_some() {
            return Err(Error::msg(ErrorCode::INVALID_INPUT, "A photo waiting for review can't be a teaser yet."));
        }
        if want && count_photos(p, &photo.series_id, r#"AND "isPreview" = true"#).await? >= MAX_PREVIEWS_PER_SERIES {
            return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} photos can be used as a preview.", vars! { "max" => MAX_PREVIEWS_PER_SERIES }));
        }
        is_preview = Some(want);
    }
    if photo.pending_at.is_some() && (input.rarity.is_some() || input.is_bonus.is_some()) {
        // Not in the draw yet: its rarity can still change, among those that already have photos.
        if input.is_bonus == Some(true) {
            return Err(Error::msg(ErrorCode::INVALID_INPUT, "The bonus photo can't change after publication."));
        }
        if let Some(r) = input.rarity.as_ref().filter(|r| **r != photo.rarity) {
            if !parse_tiers(&photo.rarities)?.iter().any(|t| &t.key == r) {
                return Err(Error::msg(ErrorCode::INVALID_INPUT, "Unknown rarity for this collection."));
            }
            assert_addable_rarity(p, &photo.series_id, r).await?;
            rarity = Some(r.clone());
        }
    } else if input.rarity.is_some() || input.is_bonus.is_some() {
        require_draft(&photo.series_status)?;
        if let Some(want) = input.is_bonus.filter(|w| *w != photo.is_bonus) {
            if want && count_photos(p, &photo.series_id, r#"AND "isBonus" = true"#).await? > 0 {
                return Err(Error::msg(ErrorCode::INVALID_INPUT, "There can only be one bonus photo per collection."));
            }
            is_bonus = Some(want);
            if want {
                let t = parse_tiers(&photo.rarities)?;
                rarity = Some(t[t.len() - 1].key.clone());
            }
        }
        if let Some(r) = &input.rarity {
            if !input.is_bonus.unwrap_or(photo.is_bonus) {
                if !parse_tiers(&photo.rarities)?.iter().any(|t| &t.key == r) {
                    return Err(Error::msg(ErrorCode::INVALID_INPUT, "Unknown rarity for this collection."));
                }
                rarity = Some(r.clone());
            }
        }
    }
    let updated = sqlx::query(
        r#"UPDATE "Photo" SET "title" = COALESCE($2, "title"), "isPreview" = COALESCE($3, "isPreview"), "isBonus" = COALESCE($4, "isBonus"),
           "rarity" = COALESCE($5, "rarity") WHERE "id" = $1"#,
    )
    .bind(photo_id)
    .bind(title)
    .bind(is_preview)
    .bind(is_bonus)
    .bind(rarity)
    .execute(&p.pool)
    .await?;
    // A photo deleted meanwhile matches no row (Prisma's P2025 in the TypeScript): NOT_FOUND.
    if updated.rows_affected() == 0 {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    Ok(())
}

/// `deletePhoto`: only in a draft collection, or a photo still waiting for review (never drawn); the files go too.
pub async fn delete_photo(p: &Platform, user_id: &str, photo_id: &str) -> Result<()> {
    let photo = owned_photo(p, user_id, photo_id).await?;
    if photo.pending_at.is_none() {
        require_draft(&photo.series_status)?;
    }
    if platform::legal_hold::is_photo_held(&mut *p.pool.acquire().await?, photo_id).await? {
        return Err(Error::msg(ErrorCode::SERIES_LOCKED, "This photo can't be deleted right now."));
    }
    let deleted = sqlx::query(r#"DELETE FROM "Photo" WHERE "id" = $1"#).bind(photo_id).execute(&p.pool).await?;
    // Deleted meanwhile (Prisma's P2025 in the TypeScript): NOT_FOUND; whoever deleted the row removes its files.
    if deleted.rows_affected() == 0 {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    delete_image(p, Some(&photo.storage_key)).await;
    Ok(())
}

/* ---------- Collection rarities ---------- */

/// `TierInput`: `key` is kept when valid and unused, otherwise made from the label.
#[derive(Debug, Clone, PartialEq)]
pub struct TierInput {
    pub key: Option<String>,
    pub label: String,
    pub color: String,
    pub shards: f64,
}

fn is_tier_key(k: &str) -> bool {
    (1..=24).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

async fn photo_counts_by(conn: &mut PgConnection, series_id: &str) -> Result<HashMap<String, i64>> {
    Ok(sqlx::query_as::<_, (String, i64)>(r#"SELECT "rarity", count(*) FROM "Photo" WHERE "seriesId" = $1 AND "isBonus" = false AND "pendingAt" IS NULL GROUP BY "rarity""#)
        .bind(series_id)
        .fetch_all(conn)
        .await?
        .into_iter()
        .collect())
}

/// `setRarities`: replaces a draft collection's rarities; `reassign` says where the photos of a removed rarity go. When
/// the order or number of rarities changes, the drops' odds are reset to the suggestion (they are indexed by rarity).
/// Returns `ratesReset`.
pub async fn set_rarities(p: &Platform, user_id: &str, series_id: &str, input: &[TierInput], reassign: &BTreeMap<String, String>) -> Result<bool> {
    let (_, series) = owned_series(p, user_id, series_id).await?;
    require_draft(&series.status)?;
    let old = parse_tiers(&series.rarities)?;

    let mut taken: Vec<String> = Vec::new();
    let mut raw = Vec::new();
    for t in input {
        let key = match &t.key {
            Some(k) if is_tier_key(k) && !taken.contains(k) => k.clone(),
            _ => tier_key(&t.label, &taken),
        };
        taken.push(key.clone());
        raw.push(serde_json::json!({ "key": key, "label": js_trim(&t.label), "color": t.color, "shards": JsNum(t.shards) }));
    }
    let invalid = || Error::with_vars(ErrorCode::INVALID_INPUT, "Rarities: {min} to {max}, each with a unique name, a color and shards per duplicate.", vars! { "min" => MIN_TIERS, "max" => MAX_TIERS });
    let tiers: Vec<Tier> = parse_tiers(&Value::Array(raw.clone())).map_err(|_| invalid())?;
    // What is stored is the mapped input (keys made, labels trimmed), as in Node.
    let stored = Value::Array(raw);

    let removed: Vec<&Tier> = old.iter().filter(|o| !tiers.iter().any(|t| t.key == o.key)).collect();
    let mut moves: Vec<(String, String)> = Vec::new();
    for r in removed {
        let target = reassign.get(&r.key);
        let used: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Photo" WHERE "seriesId" = $1 AND "rarity" = $2"#)
            .bind(series_id)
            .bind(&r.key)
            .fetch_one(&p.pool)
            .await?;
        if used > 0 {
            match target {
                Some(t) if tiers.iter().any(|x| &x.key == t) => moves.push((r.key.clone(), t.clone())),
                _ => {
                    return Err(Error::with_vars(
                        ErrorCode::INVALID_INPUT,
                        "Some photos still use the \"{label}\" rarity: pick another rarity for them.",
                        vars! { "label" => &r.label },
                    ))
                }
            }
        }
    }

    let same_layout = old.len() == tiers.len() && old.iter().zip(&tiers).all(|(o, t)| o.key == t.key);
    let mut tx = p.pool.begin().await?;
    for (from, to) in &moves {
        sqlx::query(r#"UPDATE "Photo" SET "rarity" = $3 WHERE "seriesId" = $1 AND "rarity" = $2"#).bind(series_id).bind(from).bind(to).execute(&mut *tx).await?;
    }
    sqlx::query(r#"UPDATE "Series" SET "rarities" = $2, "shardConfig" = $3 WHERE "id" = $1"#)
        .bind(series_id)
        .bind(&stored)
        .bind(serde_json::to_value(shard_config_from_tiers(&tiers)).expect("shards"))
        .execute(&mut *tx)
        .await?;
    if !same_layout {
        let counts = photo_counts_by(&mut tx, series_id).await?;
        let cfg = suggested_config(&tiers, &counts);
        sqlx::query(r#"UPDATE "Case" SET "drawConfig" = $2 WHERE "seriesId" = $1"#).bind(series_id).bind(crate::util::draw_config_json(&cfg)).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(!same_layout)
}

/* ---------- Drops (cases) ---------- */

fn check_prices(price_cents: f64, bundle_price_cents: f64) -> Result<()> {
    match price_error(price_cents, bundle_price_cents, Locale::EN) {
        Some(err) => Err(Error::msg(ErrorCode::INVALID_PRICE, err)),
        None => Ok(()),
    }
}

fn index_of_max(rates: &[f64]) -> usize {
    let max = rates.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    rates.iter().position(|r| *r == max).unwrap_or(0)
}

/// `suggestedConfig`: default rates (each tier ~2.5x less frequent) only on the rarities that have photos; the
/// highest-rarity guarantee at 90 if it has photos; "rare or better" every 10 if an intermediate rarity has some.
pub fn suggested_config(tiers: &[Tier], counts: &HashMap<String, i64>) -> DrawConfig {
    let n = tiers.len();
    let present: Vec<bool> = tiers.iter().map(|t| counts.get(&t.key).copied().unwrap_or(0) > 0).collect();
    let m = present.iter().filter(|x| **x).count();
    let sub = default_rates(m.max(1));
    let mut k = 0;
    let mut rates: Vec<f64> = if m == 0 {
        default_rates(n)
    } else {
        present
            .iter()
            .map(|p| {
                if *p {
                    k += 1;
                    sub[k - 1]
                } else {
                    0.0
                }
            })
            .collect()
    };
    if m > 0 {
        let i = index_of_max(&rates);
        let sum = rates.iter().fold(0.0, |a, b| a + b);
        rates[i] += 1.0 - sum;
    }
    let rare_from = (n / 2).max(1);
    let mid_on = if m == 0 { rare_from + 2 <= n } else { rare_from < n.saturating_sub(1) && rates[rare_from..n - 1].iter().any(|r| *r > 0.0) };
    let top_on = m == 0 || present[n - 1];
    DrawConfig {
        rates,
        pity: PityConfig {
            soft_start: if top_on { 75 } else { PITY_DISABLED - 2 },
            soft_step: 0.06,
            hard: if top_on { 90 } else { PITY_DISABLED },
            rare_every: if mid_on { 10 } else { PITY_DISABLED },
            rare_from: Some(rare_from),
        },
    }
}

/// `PityInput` of the studio: `null` disables a guarantee.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PityInput {
    pub top_hard: Option<f64>,
    pub guarantee_every: Option<f64>,
    pub guarantee_from: f64,
}

fn is_integer(x: f64) -> bool {
    x.is_finite() && x.fract() == 0.0
}

/// `buildDrawConfig`: rates in % (sum 100) and pity entered by the creator → validated draw configuration.
pub fn build_draw_config(tiers_count: usize, rates_percent: &[f64], pity_in: PityInput) -> Result<DrawConfig> {
    if rates_percent.len() != tiers_count {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "One rate per rarity is required."));
    }
    if rates_percent.iter().any(|r| !r.is_finite() || *r < 0.0) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Rates must be positive."));
    }
    let sum = rates_percent.iter().fold(0.0, |a, b| a + b);
    if (sum - 100.0).abs() > 0.011 {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "Rates must total 100 % (currently {sum} %).", vars! { "sum" => js_to_fixed(sum, 2) }));
    }
    let mut rates: Vec<f64> = rates_percent.iter().map(|r| r / 100.0).collect();
    // Absorbs input rounding into the largest rate so the sum is exactly 1.
    let big = index_of_max(&rates);
    let total = rates.iter().fold(0.0, |a, b| a + b);
    rates[big] += 1.0 - total;

    let hard = pity_in.top_hard;
    if let Some(h) = hard {
        if !is_integer(h) || !(10.0..=1000.0).contains(&h) {
            return Err(Error::msg(ErrorCode::INVALID_INPUT, "The highest-rarity guarantee must be between 10 and 1000 openings."));
        }
    }
    if let Some(e) = pity_in.guarantee_every {
        if !is_integer(e) || !(2.0..=1000.0).contains(&e) {
            return Err(Error::msg(ErrorCode::INVALID_INPUT, "The “rare or better” guarantee must be between 2 and 1000 openings."));
        }
    }
    let soft = match hard {
        None => (PITY_DISABLED - 2) as f64,
        Some(h) => js_round(h * 0.83).max(1.0),
    };
    let soft_step = match hard {
        None => 0.06,
        Some(h) => {
            let step: f64 = js_to_fixed(0.9 / (h - soft).max(1.0), 3).parse().expect("number");
            step.clamp(0.001, 1.0)
        }
    };
    let invalid = || Error::msg(ErrorCode::INVALID_INPUT, "Invalid pity: the “rare or better” guarantee must cover at least one intermediate rarity with a rate > 0.");
    // zod: `rareFrom` is an integer >= 1.
    if !is_integer(pity_in.guarantee_from) || pity_in.guarantee_from < 1.0 {
        return Err(invalid());
    }
    let cfg = DrawConfig {
        rates,
        pity: PityConfig {
            soft_start: soft as i64,
            soft_step,
            hard: hard.map(|h| h as i64).unwrap_or(PITY_DISABLED),
            rare_every: pity_in.guarantee_every.map(|e| e as i64).unwrap_or(PITY_DISABLED),
            rare_from: Some(pity_in.guarantee_from as usize),
        },
    };
    cfg.validate().map_err(|_| invalid())?;
    Ok(cfg)
}

/// The problems of a drop as translatable templates (`caseIssuesRaw`).
pub fn case_issues_raw(tiers: &[Tier], counts: &HashMap<String, i64>, cfg: &DrawConfig) -> Vec<(String, Vars)> {
    let mut out = Vec::new();
    for (i, t) in tiers.iter().enumerate() {
        let count = counts.get(&t.key).copied().unwrap_or(0);
        let rate = cfg.rates.get(i).copied();
        // `cfg.rates[i] < MIN_RATE` / `> 0` are false for a missing rate (undefined), as in JavaScript.
        if count > 0 && rate.is_some_and(|r| r < MIN_RATE) {
            out.push((
                "\"{label}\" has photos but a rate below {min}%: they would never come up.".into(),
                vars! { "label" => &t.label, "min" => crate::util::js_string(MIN_RATE * 100.0) },
            ));
        }
        if count == 0 && rate.is_some_and(|r| r > 0.0) {
            out.push(("\"{label}\" has a rate but no photos.".into(), vars! { "label" => &t.label }));
        }
    }
    out
}

/// `caseIssues`: what prevents publishing / selling a drop, given the collection's photos (English text).
pub fn case_issues(tiers: &[Tier], counts: &HashMap<String, i64>, cfg: &DrawConfig) -> Vec<String> {
    case_issues_raw(tiers, counts, cfg).iter().map(|(t, v)| interpolate(t, v)).collect()
}

#[derive(Debug, Clone, Default)]
pub struct CaseInput {
    pub name: String,
    pub price_cents: f64,
    pub bundle_price_cents: f64,
    pub rates: Option<Vec<f64>>,
    pub pity: Option<PityInput>,
}

fn check_case_name(n: &str) -> Result<()> {
    if js_len(n) < 2 || js_len(n) > 60 {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Draw name: 2 to 60 characters."));
    }
    Ok(())
}

/// `createCase`: returns `(id, slug)`. Without rates and pity, the odds suggested for the current photos.
pub async fn create_case(p: &Platform, user_id: &str, series_id: &str, input: CaseInput) -> Result<(String, String)> {
    let (_, series) = owned_series(p, user_id, series_id).await?;
    let name = js_trim(&input.name);
    check_case_name(name)?;
    check_prices(input.price_cents, input.bundle_price_cents)?;
    let tiers = parse_tiers(&series.rarities)?;
    let mut conn = p.pool.acquire().await?;
    let draw_config = match (&input.rates, &input.pity) {
        (Some(r), Some(pi)) => build_draw_config(tiers.len(), r, *pi)?,
        _ => suggested_config(&tiers, &photo_counts_by(&mut conn, series_id).await?),
    };
    if series.status == "LIVE" {
        let issues = case_issues_raw(&tiers, &photo_counts_by(&mut conn, series_id).await?, &draw_config);
        if let Some((template, vars)) = issues.into_iter().next() {
            return Err(Error::with_vars(ErrorCode::SERIES_NOT_READY, template, vars));
        }
    }
    let (id, slug) = (new_id(), unique_slug(name));
    sqlx::query(
        r#"INSERT INTO "Case" ("id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "drawConfig", "active") VALUES ($1, $2, $3, $4, $5, $6, $7, true)"#,
    )
    .bind(&id)
    .bind(series_id)
    .bind(&slug)
    .bind(name)
    .bind(input.price_cents as i32)
    .bind(input.bundle_price_cents as i32)
    .bind(crate::util::draw_config_json(&draw_config))
    .execute(&mut *conn)
    .await?;
    Ok((id, slug))
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct OwnedCase {
    id: String,
    series_id: String,
    price_cents: i32,
    bundle_price_cents: i32,
    rarities: Value,
    series_status: String,
}

async fn owned_case(p: &Platform, user_id: &str, case_id: &str) -> Result<OwnedCase> {
    let creator = require_creator(p, user_id).await?;
    let kase: Option<OwnedCase> = sqlx::query_as(
        r#"SELECT c."id", c."seriesId", c."priceCents", c."bundlePriceCents", s."rarities", s."status"::text AS "seriesStatus"
           FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."id" = $1 AND s."creatorId" = $2"#,
    )
    .bind(case_id)
    .bind(&creator.id)
    .fetch_optional(&p.pool)
    .await?;
    let kase = kase.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    not_taken_down(p, &kase.series_id).await?;
    Ok(kase)
}

/// `updateCase` input: every field optional; `opening_fx: Some(Value::Null)` resets the effects to the defaults.
#[derive(Debug, Clone, Default)]
pub struct UpdateCaseInput {
    pub name: Option<String>,
    pub price_cents: Option<f64>,
    pub bundle_price_cents: Option<f64>,
    pub active: Option<bool>,
    pub rates: Option<Vec<f64>>,
    pub pity: Option<PityInput>,
    pub opening_fx: Option<Value>,
}

/// `updateCase`: price, name, availability and effects can change at any time; rates and pity only while the drop has
/// no purchase (after that they are frozen so draw verification stays valid).
pub async fn update_case(p: &Platform, user_id: &str, case_id: &str, input: UpdateCaseInput) -> Result<()> {
    let kase = owned_case(p, user_id, case_id).await?;
    let price_cents = input.price_cents.unwrap_or(f64::from(kase.price_cents));
    let bundle_price_cents = input.bundle_price_cents.unwrap_or(f64::from(kase.bundle_price_cents));
    if input.price_cents.is_some() || input.bundle_price_cents.is_some() {
        check_prices(price_cents, bundle_price_cents)?;
    }
    let name = match &input.name {
        Some(n) => {
            let n = js_trim(n);
            check_case_name(n)?;
            Some(n.to_string())
        }
        None => None,
    };
    // Opening effects are cosmetic: they can change at any time, even after purchases. null resets to the defaults.
    let opening_fx: Option<Option<Value>> = match &input.opening_fx {
        None => None,
        Some(Value::Null) => Some(None),
        Some(raw) => {
            let fx: OpeningFx = parse_opening_fx(raw).map_err(|_| Error::msg(ErrorCode::INVALID_INPUT, "Invalid opening effects."))?;
            Some(if is_default_fx(&fx) { None } else { Some(fx.to_json()) })
        }
    };
    let mut draw_config = None;
    if input.rates.is_some() || input.pity.is_some() {
        let (Some(rates), Some(pity)) = (&input.rates, &input.pity) else {
            return Err(Error::msg(ErrorCode::INVALID_INPUT, "Send the rates and the pity together."));
        };
        let purchases: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Purchase" WHERE "caseId" = $1"#).bind(case_id).fetch_one(&p.pool).await?;
        if purchases > 0 {
            return Err(Error::msg(
                ErrorCode::SERIES_LOCKED,
                "This draw already has purchases: its rates are frozen. Create a new draw to change the probabilities.",
            ));
        }
        let tiers = parse_tiers(&kase.rarities)?;
        let cfg = build_draw_config(tiers.len(), rates, *pity)?;
        if kase.series_status == "LIVE" {
            let mut conn = p.pool.acquire().await?;
            let issues = case_issues_raw(&tiers, &photo_counts_by(&mut conn, &kase.series_id).await?, &cfg);
            if let Some((template, vars)) = issues.into_iter().next() {
                return Err(Error::with_vars(ErrorCode::SERIES_NOT_READY, template, vars));
            }
        }
        draw_config = Some(crate::util::draw_config_json(&cfg));
    }
    sqlx::query(
        r#"UPDATE "Case" SET "priceCents" = $2, "bundlePriceCents" = $3, "name" = COALESCE($4, "name"), "active" = COALESCE($5, "active"),
           "openingFx" = CASE WHEN $6 THEN $7 ELSE "openingFx" END, "drawConfig" = COALESCE($8, "drawConfig") WHERE "id" = $1"#,
    )
    .bind(&kase.id)
    .bind(price_cents as i32)
    .bind(bundle_price_cents as i32)
    .bind(name)
    .bind(input.active)
    .bind(opening_fx.is_some())
    .bind(opening_fx.flatten())
    .bind(draw_config)
    .execute(&p.pool)
    .await?;
    Ok(())
}

/// `deleteCase`: only a drop without purchases and that no subscription plan gives.
pub async fn delete_case(p: &Platform, user_id: &str, case_id: &str) -> Result<()> {
    let kase = owned_case(p, user_id, case_id).await?;
    let purchases: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Purchase" WHERE "caseId" = $1"#).bind(&kase.id).fetch_one(&p.pool).await?;
    if purchases > 0 {
        return Err(Error::msg(ErrorCode::SERIES_LOCKED, "This draw already has purchases: deactivate it instead of deleting it."));
    }
    let plans: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "SubscriptionPlan" WHERE "caseId" = $1"#).bind(&kase.id).fetch_one(&p.pool).await?;
    if plans > 0 {
        return Err(Error::msg(ErrorCode::SERIES_LOCKED, "A subscription gives openings of this draw: delete or withdraw the subscription first."));
    }
    sqlx::query(r#"DELETE FROM "Case" WHERE "id" = $1"#).bind(case_id).execute(&p.pool).await?;
    Ok(())
}

/* ---------- Publication ---------- */

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Readiness {
    pub photos: bool,
    pub photo_count: i64,
    pub cases: bool,
    pub kyc: bool,
    pub issues: Vec<String>,
}

/// `seriesReadiness`.
pub async fn series_readiness(p: &Platform, creator_kyc: bool, series_id: &str) -> Result<Readiness> {
    let rarities: Value = sqlx::query_scalar(r#"SELECT "rarities" FROM "Series" WHERE "id" = $1"#)
        .bind(series_id)
        .fetch_optional(&p.pool)
        .await?
        .ok_or_else(|| Error::internal("No Series found"))?;
    let cases: Vec<(String, Value)> = sqlx::query_as(r#"SELECT "name", "drawConfig" FROM "Case" WHERE "seriesId" = $1"#).bind(series_id).fetch_all(&p.pool).await?;
    let tiers = parse_tiers(&rarities)?;
    let mut conn = p.pool.acquire().await?;
    let counts = photo_counts_by(&mut conn, series_id).await?;
    let photo_count: i64 = counts.values().sum();
    let mut issues = Vec::new();
    for (name, cfg) in &cases {
        for m in case_issues(&tiers, &counts, &DrawConfig::parse(cfg)?) {
            issues.push(format!("{name}: {m}"));
        }
    }
    Ok(Readiness { photos: photo_count >= MIN_PHOTOS_TO_PUBLISH, photo_count, cases: !cases.is_empty(), kyc: creator_kyc, issues })
}

/// `publishSeries`: submits a draft for review; it goes live once a moderator approves it.
pub async fn publish_series(p: &AppState, user_id: &str, series_id: &str, attest_rights: bool) -> Result<()> {
    publish_series_with(p, user_id, series_id, attest_rights, None).await
}

/// `publishSeries(…, depicted)`: with the `modelReleases` flag on, the single certification is not enough: `depicted`
/// lists the people depicted (an adult who consented each), recorded with the submission. Flag off: ignored.
pub async fn publish_series_with(p: &AppState, user_id: &str, series_id: &str, attest_rights: bool, depicted: Option<&[DepictedInput]>) -> Result<()> {
    let (creator, series) = owned_series(p, user_id, series_id).await?;
    require_draft(&series.status)?;
    if !attest_rights {
        return Err(Error::msg(ErrorCode::CONSENT_REQUIRED, "Certify the rights and the consent of the people depicted in order to publish."));
    }
    let depicted = if p.flags.is_enabled(Flag::ModelReleases).await? { Some(check_depicted(depicted)?) } else { None };
    let kyc = creator.kyc_verified_at.is_some() || !p.flags.is_enabled(Flag::KycVerification).await?;
    let r = series_readiness(p, kyc, series_id).await?;
    if !r.kyc {
        return Err(Error::msg(ErrorCode::KYC_REQUIRED, "Your identity must be verified before publishing."));
    }
    if !r.photos {
        return Err(Error::with_vars(
            ErrorCode::SERIES_NOT_READY,
            "At least {min} collectible photos are required (excluding the bonus).",
            vars! { "min" => MIN_PHOTOS_TO_PUBLISH },
        ));
    }
    if !r.cases {
        return Err(Error::msg(ErrorCode::SERIES_NOT_READY, "Define at least one draw (price) before publishing."));
    }
    if !r.issues.is_empty() {
        let tiers = parse_tiers(&series.rarities)?;
        let mut conn = p.pool.acquire().await?;
        let counts = photo_counts_by(&mut conn, series_id).await?;
        let cases: Vec<(String, Value)> =
            sqlx::query_as(r#"SELECT "name", "drawConfig" FROM "Case" WHERE "seriesId" = $1 ORDER BY "createdAt" ASC"#).bind(series_id).fetch_all(&mut *conn).await?;
        for (name, cfg) in cases {
            if let Some((template, vars)) = case_issues_raw(&tiers, &counts, &DrawConfig::parse(&cfg)?).into_iter().next() {
                return Err(Error::with_vars(ErrorCode::SERIES_NOT_READY, format!("{{name}}: {template}"), vars.with("name", name)));
            }
        }
    }
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    if let Some(list) = &depicted {
        save_depicted(&mut tx, series_id, list, user_id, now).await?;
    }
    sqlx::query(r#"UPDATE "Series" SET "status" = 'IN_REVIEW', "rightsAttestedAt" = $2, "reviewNote" = NULL WHERE "id" = $1"#)
        .bind(series_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let (title, display_name, handle, n) = (series.title.clone(), creator.display_name.clone(), creator.handle.clone(), r.photo_count);
    let subject_title = title.clone();
    mail::review_alerts::spawn_notify_review(
        p,
        mail::review_alerts::ReviewAlert {
            kind: "SERIES_SUBMITTED",
            section: mail::review_alerts::ReviewSection::Review,
            subject: Box::new(move |l| platform::i18n::translate(l, "Collection to review: {title}", &vars! { "title" => &subject_title })),
            lines: Box::new(move |l| {
                vec![Some(platform::i18n::translate(
                    l,
                    "{creator} (@{handle}) submitted the collection \"{title}\" ({n} photos).",
                    &vars! { "creator" => &display_name, "handle" => &handle, "title" => &title, "n" => n },
                ))]
            }),
        },
    );
    Ok(())
}

/// `withdrawSeries`: takes a collection back from review to draft, to change it before resubmitting.
pub async fn withdraw_series(p: &Platform, user_id: &str, series_id: &str) -> Result<()> {
    let (_, series) = owned_series(p, user_id, series_id).await?;
    if series.status != "IN_REVIEW" {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "This collection is not being reviewed."));
    }
    let updated = sqlx::query(r#"UPDATE "Series" SET "status" = 'DRAFT' WHERE "id" = $1 AND "status" = 'IN_REVIEW'"#).bind(series_id).execute(&p.pool).await?;
    // Prisma's update with a status condition throws P2025 when the row changed meanwhile.
    if updated.rows_affected() == 0 {
        return Err(Error::internal("No record was found for an update."));
    }
    Ok(())
}

/* ---------- Reading ---------- */

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioCreator {
    pub handle: String,
    pub display_name: String,
    pub bio: Option<String>,
    pub active: bool,
    pub kyc_verified: bool,
    #[serde(flatten)]
    pub kyc: crate::kyc::KycState,
    pub revenue_share_bps: i32,
    pub public_page: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioPity {
    pub top_hard: Option<i64>,
    pub guarantee_every: Option<i64>,
    pub guarantee_from: usize,
}

impl StudioPity {
    fn of(cfg: &DrawConfig) -> Self {
        StudioPity {
            top_hard: (cfg.pity.hard < PITY_DISABLED).then_some(cfg.pity.hard),
            guarantee_every: (cfg.pity.rare_every < PITY_DISABLED).then_some(cfg.pity.rare_every),
            guarantee_from: cfg.rare_from(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggested {
    #[serde(serialize_with = "js_nums")]
    pub rates_percent: Vec<f64>,
    pub pity: StudioPity,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioPhoto {
    pub id: String,
    pub number: i32,
    pub title: String,
    pub rarity: String,
    pub is_bonus: bool,
    pub is_preview: bool,
    pub hidden: bool,
    /// Added to a live collection, waiting for a moderator.
    pub pending: bool,
    pub image_url: String,
    pub kind: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioCase {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub price_cents: i32,
    pub bundle_price_cents: i32,
    pub active: bool,
    #[serde(serialize_with = "js_nums")]
    pub rates_percent: Vec<f64>,
    pub pity: StudioPity,
    pub opening_fx: Option<OpeningFx>,
    pub locked: bool,
    pub issues: Vec<String>,
    pub purchases: i64,
    pub openings: i64,
    pub gross_cents: i64,
    pub creator_share_cents: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioSeries {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    pub status: String,
    pub review_note: Option<String>,
    pub cover_url: Option<String>,
    pub rights_attested: bool,
    pub combat_allowed: bool,
    /// The people depicted (flag `modelReleases`), see [`crate::model_releases`].
    pub depicted: Vec<StudioDepicted>,
    pub tiers: Vec<Tier>,
    pub suggested: Suggested,
    pub photos: Vec<StudioPhoto>,
    pub cases: Vec<StudioCase>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Studio {
    pub creator: Option<StudioCreator>,
    pub series: Vec<StudioSeries>,
}

fn percent(rates: &[f64]) -> Vec<f64> {
    rates.iter().map(|r| js_round(r * 10_000.0) / 100.0).collect()
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct PhotoRow {
    id: String,
    series_id: String,
    number: i32,
    title: String,
    rarity: String,
    is_bonus: bool,
    is_preview: bool,
    hidden_at: Option<NaiveDateTime>,
    pending_at: Option<NaiveDateTime>,
    storage_key: String,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct CaseRow {
    id: String,
    series_id: String,
    slug: String,
    name: String,
    price_cents: i32,
    bundle_price_cents: i32,
    active: bool,
    draw_config: Value,
    opening_fx: Option<Value>,
}

fn cover_url(slug: &str, cover_key: &Option<String>) -> Option<String> {
    cover_key.as_ref().map(|_| platform::media_url::series_cover_url(slug))
}

/// `getStudio`: everything the creator studio shows (profile, collections with photos and drops, sales).
pub async fn get_studio(p: &Platform, user_id: &str) -> Result<Studio> {
    let Some(creator) = find_creator(p, user_id).await? else { return Ok(Studio { creator: None, series: Vec::new() }) };
    let series: Vec<SeriesRow> = sqlx::query_as(&format!(r#"SELECT {SERIES_COLUMNS} FROM "Series" s WHERE s."creatorId" = $1 ORDER BY s."createdAt" DESC"#))
        .bind(&creator.id)
        .fetch_all(&p.pool)
        .await?;
    let ids: Vec<String> = series.iter().map(|s| s.id.clone()).collect();
    let photos: Vec<PhotoRow> = sqlx::query_as(
        r#"SELECT "id", "seriesId", "number", "title", "rarity", "isBonus", "isPreview", "hiddenAt", "pendingAt", "storageKey" FROM "Photo" WHERE "seriesId" = ANY($1) ORDER BY "number" ASC"#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?;
    let cases: Vec<CaseRow> = sqlx::query_as(
        r#"SELECT "id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "active", "drawConfig", "openingFx" FROM "Case" WHERE "seriesId" = ANY($1) ORDER BY "createdAt" ASC"#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?;
    let case_ids: Vec<String> = cases.iter().map(|c| c.id.clone()).collect();
    let free: Vec<String> = FREE_PROVIDERS.iter().map(|s| s.to_string()).collect();
    let sales: HashMap<String, (i64, i64)> = sqlx::query_as::<_, (String, i64, i64)>(
        r#"SELECT "caseId", COALESCE(SUM("amountCents"), 0)::bigint, count(*) FROM "Purchase"
           WHERE "caseId" = ANY($1) AND "status" = 'FULFILLED' AND NOT ("provider" = ANY($2)) GROUP BY "caseId""#,
    )
    .bind(&case_ids)
    .bind(&free)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .map(|(id, sum, n)| (id, (sum, n)))
    .collect();
    // Per (case, amount, invoice net): the creator's share is taken per purchase, excluding VAT and PSP fees.
    let mut priced: HashMap<String, Vec<(i64, Option<i64>, i64)>> = HashMap::new();
    for (case_id, amount, net, n) in sqlx::query_as::<_, (String, i64, Option<i64>, i64)>(
        r#"SELECT p."caseId", p."amountCents"::bigint, i."netCents"::bigint, count(*) FROM "Purchase" p LEFT JOIN "Invoice" i ON i."purchaseId" = p."id"
           WHERE p."caseId" = ANY($1) AND p."status" = 'FULFILLED' AND NOT (p."provider" = ANY($2)) GROUP BY 1, 2, 3"#,
    )
    .bind(&case_ids)
    .bind(&free)
    .fetch_all(&p.pool)
    .await?
    {
        priced.entry(case_id).or_default().push((amount, net, n));
    }
    let share_cfg = ShareConfig::from_settings(&p.settings);
    let openings: HashMap<String, i64> =
        sqlx::query_as::<_, (String, i64)>(r#"SELECT "caseId", count(*) FROM "Opening" WHERE "caseId" = ANY($1) GROUP BY "caseId""#)
            .bind(&case_ids)
            .fetch_all(&p.pool)
            .await?
            .into_iter()
            .collect();

    let urls = MediaUrls::for_user(p, user_id).await?;
    let mut depicted = depicted_for_studio(p, &ids).await?;
    let mut out = Vec::new();
    for s in series {
        let tiers = parse_tiers(&s.rarities)?;
        let s_photos: Vec<&PhotoRow> = photos.iter().filter(|ph| ph.series_id == s.id).collect();
        let mut counts: HashMap<String, i64> = HashMap::new();
        for ph in &s_photos {
            if !ph.is_bonus && ph.pending_at.is_none() {
                *counts.entry(ph.rarity.clone()).or_default() += 1;
            }
        }
        let suggested = suggested_config(&tiers, &counts);
        let mut s_cases = Vec::new();
        for c in cases.iter().filter(|c| c.series_id == s.id) {
            let (gross, n) = sales.get(&c.id).copied().unwrap_or((0, 0));
            let cfg = DrawConfig::parse(&c.draw_config)?;
            s_cases.push(StudioCase {
                id: c.id.clone(),
                slug: c.slug.clone(),
                name: c.name.clone(),
                price_cents: c.price_cents,
                bundle_price_cents: c.bundle_price_cents,
                active: c.active,
                rates_percent: percent(&cfg.rates),
                pity: StudioPity::of(&cfg),
                opening_fx: read_opening_fx(c.opening_fx.as_ref()),
                locked: n > 0,
                issues: case_issues(&tiers, &counts, &cfg),
                purchases: n,
                openings: openings.get(&c.id).copied().unwrap_or(0),
                gross_cents: gross,
                creator_share_cents: creator_share_of_sales(priced.get(&c.id).into_iter().flatten(), creator.revenue_share_bps, &share_cfg),
            });
        }
        out.push(StudioSeries {
            cover_url: cover_url(&s.slug, &s.cover_key),
            rights_attested: s.rights_attested_at.is_some(),
            combat_allowed: s.combat_allowed_at.is_some(),
            depicted: depicted.remove(&s.id).unwrap_or_default(),
            suggested: Suggested { rates_percent: percent(&suggested.rates), pity: StudioPity::of(&suggested) },
            photos: s_photos
                .iter()
                .map(|ph| StudioPhoto {
                    id: ph.id.clone(),
                    number: ph.number,
                    title: ph.title.clone(),
                    rarity: ph.rarity.clone(),
                    is_bonus: ph.is_bonus,
                    is_preview: ph.is_preview,
                    hidden: ph.hidden_at.is_some(),
                    pending: ph.pending_at.is_some(),
                    image_url: urls.photo(&ph.id),
                    kind: media_kind_of(&ph.storage_key),
                })
                .collect(),
            cases: s_cases,
            tiers,
            id: s.id,
            slug: s.slug,
            title: s.title,
            description: s.description,
            status: s.status,
            review_note: s.review_note,
        });
    }
    Ok(Studio {
        creator: Some(StudioCreator {
            handle: creator.handle,
            display_name: creator.display_name,
            bio: creator.bio,
            active: creator.active,
            kyc_verified: creator.kyc_verified_at.is_some(),
            kyc: crate::kyc::kyc_state(p, &creator.id, creator.kyc_verified_at.is_some()).await?,
            revenue_share_bps: creator.revenue_share_bps,
            public_page: creator.public_page,
        }),
        series: out,
    })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketSeries {
    pub slug: String,
    pub title: String,
    pub photo_count: usize,
    pub cover_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketCreator {
    pub handle: String,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MarketTier {
    pub label: String,
    pub color: String,
    pub count: usize,
}

/// A drop on sale (`listMarketplace` item).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Market {
    pub slug: String,
    pub name: String,
    pub price_cents: i32,
    pub bundle_price_cents: i32,
    pub series: MarketSeries,
    pub creator: MarketCreator,
    pub tiers: Vec<MarketTier>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct MarketRow {
    slug: String,
    name: String,
    price_cents: i32,
    bundle_price_cents: i32,
    series_id: String,
    series_slug: String,
    series_title: String,
    cover_key: Option<String>,
    rarities: Value,
    handle: String,
    display_name: String,
}

/// `listMarketplace`: drops on sale (active, collection LIVE, creator active), newest first.
pub async fn list_marketplace(p: &Platform) -> Result<Vec<Market>> {
    let rows: Vec<MarketRow> = sqlx::query_as(
        r#"SELECT c."slug", c."name", c."priceCents", c."bundlePriceCents", s."id" AS "seriesId", s."slug" AS "seriesSlug", s."title" AS "seriesTitle",
                  s."coverKey", s."rarities", cr."handle", cr."displayName"
           FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId"
           WHERE c."active" = true AND s."status" = 'LIVE' AND cr."active" = true ORDER BY c."createdAt" DESC"#,
    )
    .fetch_all(&p.pool)
    .await?;
    let ids: Vec<String> = rows.iter().map(|r| r.series_id.clone()).collect();
    let rarities: Vec<(String, String)> =
        sqlx::query_as(r#"SELECT "seriesId", "rarity" FROM "Photo" WHERE "seriesId" = ANY($1) AND "isBonus" = false AND "pendingAt" IS NULL"#).bind(&ids).fetch_all(&p.pool).await?;
    rows.into_iter()
        .map(|r| {
            let photos: Vec<&str> = rarities.iter().filter(|(s, _)| *s == r.series_id).map(|(_, k)| k.as_str()).collect();
            let tiers = parse_tiers(&r.rarities)?
                .into_iter()
                .map(|t| MarketTier { count: photos.iter().filter(|k| **k == t.key).count(), label: t.label, color: t.color })
                .collect();
            Ok(Market {
                series: MarketSeries { photo_count: photos.len(), cover_url: cover_url(&r.series_slug, &r.cover_key), slug: r.series_slug, title: r.series_title },
                creator: MarketCreator { handle: r.handle, display_name: r.display_name },
                slug: r.slug,
                name: r.name,
                price_cents: r.price_cents,
                bundle_price_cents: r.bundle_price_cents,
                tiers,
            })
        })
        .collect()
}

/// `getCreatorPublic`: a creator's shop for signed-in members (the API adds plans and streak).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatorShop {
    #[serde(skip)]
    pub creator_id: String,
    pub handle: String,
    pub display_name: String,
    pub bio: Option<String>,
    pub verified: bool,
    pub cases: Vec<Market>,
}

pub async fn get_creator_public(p: &Platform, handle: &str) -> Result<CreatorShop> {
    let creator: Option<CreatorRow> =
        sqlx::query_as(&format!(r#"SELECT {CREATOR_COLUMNS} FROM "Creator" WHERE "handle" = $1"#)).bind(handle.to_lowercase()).fetch_optional(&p.pool).await?;
    let creator = creator.filter(|c| c.active).ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let all = list_marketplace(p).await?;
    Ok(CreatorShop {
        cases: all.into_iter().filter(|c| c.creator.handle == creator.handle).collect(),
        creator_id: creator.id,
        handle: creator.handle,
        display_name: creator.display_name,
        bio: creator.bio,
        verified: creator.kyc_verified_at.is_some(),
    })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionCreator {
    pub display_name: String,
    pub handle: String,
}

/// One of "my collections".
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyCollection {
    pub slug: String,
    pub title: String,
    pub creator: CollectionCreator,
    pub owned: i64,
    pub total: i64,
    pub cover_url: Option<String>,
    pub shard_balance: i32,
    #[serde(with = "platform::time::iso::option")]
    pub completed_at: Option<NaiveDateTime>,
    /// Spare copies (bonus excluded).
    pub duplicates: i64,
    /// Thumbnails of the (up to) 4 photos obtained last (images still online), for the cover.
    pub thumb_urls: Vec<String>,
    /// Photos owned out of the total per rarity (bonus excluded), from most common to rarest.
    pub tiers: Vec<MyCollectionTier>,
}

/// One rarity of "my collections": photos owned out of the total (bonus excluded).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MyCollectionTier {
    pub key: String,
    pub label: String,
    pub color: String,
    pub owned: i64,
    pub total: i64,
}

/// id, slug, title, cover key, creator name and handle, rarities.
type CollectionRow = (String, String, String, Option<String>, String, String, Value);

/// `listMyCollections`: collections in which the member owns at least one photo, most recently obtained first, each with
/// its shard balance, its completion, its spare copies, the photos owned out of the total per rarity (bonus excluded) and
/// the thumbnails of the (up to) 4 photos obtained last.
pub async fn list_my_collections(p: &Platform, user_id: &str) -> Result<Vec<MyCollection>> {
    let owned: Vec<(String, i64, i64)> = sqlx::query_as(
        r#"SELECT p."seriesId", count(*) AS owned, sum(i."quantity" - 1)::bigint AS spares
           FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId"
           WHERE i."userId" = $1 AND p."isBonus" = false
           GROUP BY p."seriesId" ORDER BY max(i."firstObtainedAt") DESC"#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    if owned.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<String> = owned.iter().map(|(id, _, _)| id.clone()).collect();
    let series: Vec<CollectionRow> = sqlx::query_as(
        r#"SELECT s."id", s."slug", s."title", s."coverKey", cr."displayName", cr."handle", s."rarities"
           FROM "Series" s JOIN "Creator" cr ON cr."id" = s."creatorId" WHERE s."id" = ANY($1) AND s."takenDownAt" IS NULL"#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?;
    // (series, rarity) -> drawable released photos, and photos the member owns.
    let totals: HashMap<(String, String), i64> = sqlx::query_as::<_, (String, String, i64)>(
        r#"SELECT "seriesId", "rarity", count(*) FROM "Photo"
           WHERE "seriesId" = ANY($1) AND "isBonus" = false AND "pendingAt" IS NULL GROUP BY "seriesId", "rarity""#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .map(|(s, r, n)| ((s, r), n))
    .collect();
    let mine: HashMap<(String, String), i64> = sqlx::query_as::<_, (String, String, i64)>(
        r#"SELECT p."seriesId", p."rarity", count(*)
           FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId"
           WHERE i."userId" = $1 AND p."isBonus" = false GROUP BY p."seriesId", p."rarity""#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .map(|(s, r, n)| ((s, r), n))
    .collect();
    let balances: HashMap<String, i32> = sqlx::query_as(r#"SELECT "seriesId", "balance" FROM "ShardBalance" WHERE "userId" = $1 AND "seriesId" = ANY($2)"#)
        .bind(user_id)
        .bind(&ids)
        .fetch_all(&p.pool)
        .await?
        .into_iter()
        .collect();
    let completions: HashMap<String, NaiveDateTime> =
        sqlx::query_as(r#"SELECT "seriesId", "completedAt" FROM "SeriesCompletion" WHERE "userId" = $1 AND "seriesId" = ANY($2)"#)
            .bind(user_id)
            .bind(&ids)
            .fetch_all(&p.pool)
            .await?
            .into_iter()
            .collect();
    // Owned photos still online, most recently obtained first: the first 4 images of each collection go on its cover.
    let recent: Vec<(String, String, String)> = sqlx::query_as(
        r#"SELECT p."seriesId", p."id", p."storageKey"
           FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId"
           WHERE i."userId" = $1 AND p."seriesId" = ANY($2) AND p."isBonus" = false AND p."hiddenAt" IS NULL
           ORDER BY i."firstObtainedAt" DESC, p."number" ASC"#,
    )
    .bind(user_id)
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?;
    let urls = MediaUrls::for_user(p, user_id).await?;
    let mut thumbs: HashMap<String, Vec<String>> = HashMap::new();
    for (series_id, photo_id, key) in recent {
        let list = thumbs.entry(series_id).or_default();
        if list.len() < 4 && media_kind_of(&key) == "image" {
            list.push(urls.thumb(&photo_id));
        }
    }
    let mut out = Vec::with_capacity(owned.len());
    for (id, n, spares) in owned {
        let Some(s) = series.iter().find(|s| s.0 == id) else { continue };
        let tiers = parse_tiers(&s.6)?
            .into_iter()
            .map(|t| {
                let k = (id.clone(), t.key.clone());
                MyCollectionTier {
                    owned: mine.get(&k).copied().unwrap_or(0),
                    total: totals.get(&k).copied().unwrap_or(0),
                    key: t.key,
                    label: t.label,
                    color: t.color,
                }
            })
            .collect::<Vec<_>>();
        out.push(MyCollection {
            slug: s.1.clone(),
            title: s.2.clone(),
            creator: CollectionCreator { display_name: s.4.clone(), handle: s.5.clone() },
            owned: n,
            total: totals.iter().filter(|((sid, _), _)| *sid == id).map(|(_, n)| n).sum(),
            cover_url: cover_url(&s.1, &s.3),
            shard_balance: balances.get(&id).copied().unwrap_or(0),
            completed_at: completions.get(&id).copied(),
            duplicates: spares,
            thumb_urls: thumbs.remove(&id).unwrap_or_default(),
            tiers,
        });
    }
    Ok(out)
}

pub const CREATOR_SEARCH_LIMIT: i64 = 20;

#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct CreatorHit {
    pub handle: String,
    pub display_name: String,
    pub verified: bool,
    pub series_count: i64,
}

/// `searchCreators` (Prisma `contains` + insensitive = `ILIKE '%' || q || '%'`, wildcards not escaped): by handle (`@handle`) or display name, case-insensitive; only active creators with a published
/// (LIVE or ARCHIVED) collection, 20 at most.
pub async fn search_creators(p: &Platform, query: &str) -> Result<Vec<CreatorHit>> {
    let q = js_trim(query);
    let q = js_slice(q.strip_prefix('@').unwrap_or(q), 50).to_string();
    Ok(sqlx::query_as(
        r#"SELECT c."handle", c."displayName", c."kycVerifiedAt" IS NOT NULL AS "verified",
                  (SELECT count(*) FROM "Series" s WHERE s."creatorId" = c."id" AND s."status" IN ('LIVE', 'ARCHIVED')) AS "seriesCount"
           FROM "Creator" c
           WHERE c."active" = true AND EXISTS (SELECT 1 FROM "Series" s WHERE s."creatorId" = c."id" AND s."status" IN ('LIVE', 'ARCHIVED'))
             AND ($1 = '' OR c."handle" ILIKE ('%' || $1 || '%') OR c."displayName" ILIKE ('%' || $1 || '%'))
           ORDER BY c."displayName" ASC, c."handle" ASC LIMIT $2"#,
    )
    .bind(&q)
    .bind(CREATOR_SEARCH_LIMIT)
    .fetch_all(&p.pool)
    .await?)
}
