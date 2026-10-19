//! Public web pages of creators (`src/server/public-creators.ts`): visible without an account, so they only carry text
//! the creator wrote for the shop window (name, bio, collection titles and descriptions, drops and prices). No image is
//! served there: photos, previews and covers stay behind sign-in.

use chrono::NaiveDateTime;
use draw_engine::rarity::parse_tiers;
use platform::time::iso;
use platform::{Error, ErrorCode, Platform, Result};
use serde::Serialize;
use serde_json::Value;

/// Shown before every demo creator's name (`BOT_PREFIX` of `src/lib/demo.ts`).
pub const BOT_PREFIX: &str = "[Bot] ";

/// Seeded demo creators have pages too, but search engines are asked not to index them.
fn is_demo(display_name: &str) -> bool {
    display_name.starts_with(BOT_PREFIX)
}

/// `PUBLIC_CREATOR`: shop open, page on, account in good standing, a collection on sale with an active drop.
const PUBLIC_CREATOR: &str = r#"c."active" = true AND c."publicPage" = true AND u."bannedAt" IS NULL AND u."deletedAt" IS NULL
    AND EXISTS (SELECT 1 FROM "Series" s WHERE s."creatorId" = c."id" AND s."status" = 'LIVE'
                AND EXISTS (SELECT 1 FROM "Case" k WHERE k."seriesId" = s."id" AND k."active" = true))"#;
/// `LIVE_SERIES`.
const LIVE_SERIES: &str = r#"s."status" = 'LIVE' AND EXISTS (SELECT 1 FROM "Case" k WHERE k."seriesId" = s."id" AND k."active" = true)"#;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicCreatorItem {
    pub handle: String,
    pub display_name: String,
    pub bio: Option<String>,
    pub verified: bool,
    pub demo: bool,
    pub series_count: i64,
    pub photo_count: i64,
    #[serde(with = "iso::option")]
    pub updated_at: Option<NaiveDateTime>,
}

/// handle, name, bio, verified, collections, photos, last collection date.
type PublicCreatorRow = (String, String, Option<String>, bool, i64, i64, Option<NaiveDateTime>);

/// `listPublicCreators`: verified creators first, then by name (1000 at most).
pub async fn list_public_creators(p: &Platform) -> Result<Vec<PublicCreatorItem>> {
    let rows: Vec<PublicCreatorRow> = sqlx::query_as(&format!(
        r#"SELECT c."handle", c."displayName", c."bio", c."kycVerifiedAt" IS NOT NULL,
                  (SELECT count(*) FROM "Series" s WHERE s."creatorId" = c."id" AND {LIVE_SERIES}),
                  (SELECT count(*) FROM "Photo" ph JOIN "Series" s ON s."id" = ph."seriesId" WHERE s."creatorId" = c."id" AND {LIVE_SERIES} AND ph."isBonus" = false AND ph."pendingAt" IS NULL),
                  (SELECT max(s."createdAt") FROM "Series" s WHERE s."creatorId" = c."id" AND {LIVE_SERIES})
           FROM "Creator" c JOIN "User" u ON u."id" = c."userId"
           WHERE {PUBLIC_CREATOR}
           ORDER BY c."kycVerifiedAt" ASC NULLS LAST, c."displayName" ASC LIMIT 1000"#
    ))
    .fetch_all(&p.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(handle, display_name, bio, verified, series_count, photo_count, updated_at)| PublicCreatorItem {
            demo: is_demo(&display_name),
            handle,
            display_name,
            bio,
            verified,
            series_count,
            photo_count,
            updated_at,
        })
        .collect())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PublicTier {
    pub label: String,
    pub color: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct PublicCase {
    pub slug: String,
    pub name: String,
    pub price_cents: i32,
    pub bundle_price_cents: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicSeries {
    pub slug: String,
    pub title: String,
    pub description: Option<String>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub photo_count: usize,
    pub has_bonus: bool,
    pub tiers: Vec<PublicTier>,
    pub cases: Vec<PublicCase>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicCreator {
    pub handle: String,
    pub display_name: String,
    pub bio: Option<String>,
    pub verified: bool,
    pub demo: bool,
    #[serde(with = "iso")]
    pub member_since: NaiveDateTime,
    pub series: Vec<PublicSeries>,
    pub photo_count: usize,
    pub from_cents: Option<i32>,
    #[serde(with = "iso::option")]
    pub updated_at: Option<NaiveDateTime>,
}

/// `getPublicCreator`: `NOT_FOUND` for anyone who should not have a public page.
pub async fn get_public_creator(p: &Platform, handle: &str) -> Result<PublicCreator> {
    let c: Option<(String, String, String, Option<String>, bool, NaiveDateTime)> = sqlx::query_as(&format!(
        r#"SELECT c."id", c."handle", c."displayName", c."bio", c."kycVerifiedAt" IS NOT NULL, c."createdAt"
           FROM "Creator" c JOIN "User" u ON u."id" = c."userId" WHERE {PUBLIC_CREATOR} AND c."handle" = $1 LIMIT 1"#
    ))
    .bind(handle.to_lowercase())
    .fetch_optional(&p.pool)
    .await?;
    let (id, handle, display_name, bio, verified, member_since) = c.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let series_rows: Vec<(String, String, String, Option<String>, Value, NaiveDateTime)> = sqlx::query_as(&format!(
        r#"SELECT s."id", s."slug", s."title", s."description", s."rarities", s."createdAt" FROM "Series" s
           WHERE s."creatorId" = $1 AND {LIVE_SERIES} ORDER BY s."createdAt" DESC"#
    ))
    .bind(&id)
    .fetch_all(&p.pool)
    .await?;
    let mut series = Vec::new();
    for (sid, slug, title, description, rarities, created_at) in series_rows {
        let photos: Vec<(String, bool)> = sqlx::query_as(r#"SELECT "rarity", "isBonus" FROM "Photo" WHERE "seriesId" = $1 AND ("isBonus" = true OR "pendingAt" IS NULL)"#).bind(&sid).fetch_all(&p.pool).await?;
        let drawable: Vec<&str> = photos.iter().filter(|(_, b)| !b).map(|(r, _)| r.as_str()).collect();
        let cases: Vec<PublicCase> = sqlx::query_as(
            r#"SELECT "slug", "name", "priceCents", "bundlePriceCents" FROM "Case" WHERE "seriesId" = $1 AND "active" = true ORDER BY "priceCents" ASC"#,
        )
        .bind(&sid)
        .fetch_all(&p.pool)
        .await?;
        series.push(PublicSeries {
            tiers: parse_tiers(&rarities)?
                .into_iter()
                .map(|t| PublicTier { count: drawable.iter().filter(|k| **k == t.key).count(), label: t.label, color: t.color })
                .collect(),
            photo_count: drawable.len(),
            has_bonus: photos.iter().any(|(_, b)| *b),
            slug,
            title,
            description,
            created_at,
            cases,
        });
    }
    let from_cents = series.iter().flat_map(|s| s.cases.iter().map(|c| c.price_cents)).min();
    Ok(PublicCreator {
        demo: is_demo(&display_name),
        photo_count: series.iter().map(|s| s.photo_count).sum(),
        updated_at: series.iter().map(|s| s.created_at).max(),
        handle,
        display_name,
        bio,
        verified,
        member_since,
        series,
        from_cents,
    })
}

/// `setPublicPage`: the studio switch that shows or hides the creator's public page.
pub async fn set_public_page(p: &Platform, user_id: &str, enabled: bool) -> Result<()> {
    let updated = sqlx::query(r#"UPDATE "Creator" SET "publicPage" = $2 WHERE "userId" = $1"#).bind(user_id).bind(enabled).execute(&p.pool).await?;
    if updated.rows_affected() == 0 {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    Ok(())
}
