//! The Golden Hour demo collection (`src/server/demo.ts`): the prototype series and its case.

use draw_engine::config::{DrawConfig, ShardConfig};
use draw_engine::rarity::default_tiers;
use platform::db::new_id;
use platform::{AppState, Result};

use crate::data::data;

/// The 18 photos of the prototype series: 7 common, 5 uncommon, 3 rare, 2 epic, 1 legendary.
pub fn demo_photos() -> &'static [(String, usize)] {
    &data().photos
}

#[derive(Debug, Clone, PartialEq)]
pub struct DemoSeries {
    pub creator_user_id: String,
    pub creator_id: String,
    pub series_id: String,
    pub case_id: String,
}

/// `createDemoSeries`: a creator, the Golden Hour series (LIVE, 18 photos + the bonus) and its case (2.99 € / 26.90 €).
pub async fn create_demo_series(p: &AppState, suffix: &str, draw_config: Option<&DrawConfig>) -> Result<DemoSeries> {
    let now = p.now();
    let mut conn = p.pool.acquire().await?;
    let user = identity::create_user(
        p,
        &mut conn,
        identity::NewUser {
            email: &format!("luna{suffix}@onlycase.local"),
            username: &format!("lunarivera{suffix}"),
            age_verified_at: Some(now),
            weekly_spend_limit_cents: None,
            withdrawal_waived_at: None,
        },
    )
    .await?;
    let creator_id = new_id();
    sqlx::query(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName", "kycVerifiedAt", "createdAt") VALUES ($1, $2, $3, '[Bot] Luna Rivera', $4, $4)"#)
        .bind(&creator_id)
        .bind(&user.id)
        .bind(format!("lunarivera{suffix}"))
        .bind(now)
        .execute(&mut *conn)
        .await?;

    let tiers = default_tiers();
    let series_id = new_id();
    let mut tx = p.pool.begin().await?;
    sqlx::query(
        r#"INSERT INTO "Series" ("id", "creatorId", "slug", "title", "status", "shardConfig", "rarities", "createdAt")
           VALUES ($1, $2, $3, 'Golden Hour', 'LIVE', $4, $5, $6)"#,
    )
    .bind(&series_id)
    .bind(&creator_id)
    .bind(format!("golden-hour{suffix}"))
    .bind(serde_json::to_value(ShardConfig::default_config()).expect("json"))
    .bind(serde_json::to_value(&tiers).expect("json"))
    .bind(now)
    .execute(&mut *tx)
    .await?;
    for (i, (title, rarity)) in demo_photos().iter().enumerate() {
        sqlx::query(
            r#"INSERT INTO "Photo" ("id", "seriesId", "number", "title", "rarity", "storageKey", "isPreview", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"#,
        )
        .bind(new_id())
        .bind(&series_id)
        .bind(i as i32 + 1)
        .bind(title)
        .bind(&tiers[*rarity].key)
        .bind(format!("demo/golden-hour/{}.jpg", i + 1))
        .bind(i < 3)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        r#"INSERT INTO "Photo" ("id", "seriesId", "number", "title", "rarity", "storageKey", "isBonus", "createdAt")
           VALUES ($1, $2, 99, 'Backstage — Exclusive bonus', 'LEGENDARY', 'demo/golden-hour/bonus.jpg', true, $3)"#,
    )
    .bind(new_id())
    .bind(&series_id)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let case_id = new_id();
    let cfg = draw_config.cloned().unwrap_or_else(DrawConfig::default_config);
    sqlx::query(
        r#"INSERT INTO "Case" ("id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "drawConfig", "createdAt")
           VALUES ($1, $2, $3, 'Case Golden Hour', 299, 2690, $4, $5)"#,
    )
    .bind(&case_id)
    .bind(&series_id)
    .bind(format!("golden-hour{suffix}"))
    .bind(catalog::util::draw_config_json(&cfg))
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(DemoSeries { creator_user_id: user.id, creator_id, series_id, case_id })
}
