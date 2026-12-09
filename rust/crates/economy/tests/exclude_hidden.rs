//! # Feature: with `excludeHiddenFromDraws`, a hidden or taken-down photo is never dealt by a new draw
//!
//! While the flag is on, `fulfill_in_tx` leaves out of the pool of the drawn rarity every photo hidden by moderation
//! (`hiddenAt`) or under an active emergency takedown, and records them on the opening (`excludedPhotoIds`), so the
//! verification rebuilds the same pool. The rarity is rolled with the published odds, unchanged. A rarity the draw can
//! reach with no photo left closes the drop (CASE_UNAVAILABLE, nothing charged or spent). Completion no longer needs the
//! photos left out, and a hidden bonus photo is not granted. Off (the default): exactly as before.
//!
//! ## What is tested
//! `fulfill_in_tx` (src/draw.rs) through `Ctx::buy_and_open` and `Economy::craft_case`, `draw_pool` (src/draw_pool.rs),
//! `Economy::create_purchase` (refused before anything is charged), `Economy::rotate_seed` (the draw proof),
//! `Economy::get_collection` (counts and cases offered) and `complete_series_if_done`. The referral, subscription and streak
//! openings go through the same `fulfill_in_tx`. Same cases as `src/server/draw-hidden.test.ts`.
//!
//! ## How
//! Photo #1 is hidden (`hiddenAt`), photo #2 is under an active PHOTO takedown (its `hiddenAt` left empty, to check the
//! takedown alone is enough). With an all-Common case and the other Commons owned, the anti-duplicate rule would pick #1
//! or #2 on every draw without the flag.

mod common;

use common::{code, key, setup, Ctx};
use draw_engine::{DrawConfig, PityConfig};
use economy::draw_pool::{empty_rarities, reachable};
use economy::ErrorCode;

const FLAG: &str = "excludeHiddenFromDraws";
const ALL_COMMON: &str = r#"{"rates":[1,0,0,0,0],"pity":{"softStart":999998,"softStep":0.06,"hard":1000000,"rareEvery":1000000}}"#;

/// (#1 hidden, #2 taken down): sets both up and returns their ids.
async fn hide_two(ctx: &Ctx) -> (String, String) {
    let photos = ctx.photos().await;
    let (hidden, taken_down) = (photos[0].0.clone(), photos[1].0.clone());
    ctx.exec(&format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{hidden}'"#)).await;
    ctx.exec(&format!(
        r#"INSERT INTO "Takedown" ("id", "targetType", "targetId", "targetLabel", "ground", "facts") VALUES ('td1', 'PHOTO', '{taken_down}', '#2', 'CSAM', 'f')"#
    ))
    .await;
    (hidden, taken_down)
}

async fn all_common(ctx: &Ctx) {
    ctx.exec(&format!(r#"UPDATE "Case" SET "drawConfig" = '{ALL_COMMON}'::jsonb WHERE "id" = '{}'"#, ctx.demo.case_id)).await;
}

/// All-Common case, and the fan owns Commons #3 to #7.
async fn own_other_commons(ctx: &Ctx) {
    all_common(ctx).await;
    for (id, _) in &ctx.photos().await[2..7] {
        ctx.give(id, 1, "DRAW").await;
    }
}

async fn excluded_lists(ctx: &Ctx) -> Vec<Vec<String>> {
    sqlx::query_scalar(r#"SELECT "excludedPhotoIds" FROM "Opening" WHERE "userId" = $1 ORDER BY "nonce""#).bind(&ctx.user).fetch_all(ctx.pool()).await.unwrap()
}

#[tokio::test]
async fn off_a_hidden_or_taken_down_photo_is_still_drawn_and_nothing_is_recorded() {
    let ctx = setup().await;
    let (hidden, taken_down) = hide_two(&ctx).await;
    own_other_commons(&ctx).await;
    let res = ctx.buy_and_open(10).await;
    let mut first: Vec<String> = res.openings[..2].iter().map(|o| o.photo.id.clone()).collect();
    first.sort();
    let mut expected = vec![hidden, taken_down];
    expected.sort();
    assert_eq!(first, expected);
    assert!(excluded_lists(&ctx).await.iter().all(Vec::is_empty));
}

#[tokio::test]
async fn on_paid_and_crafted_draws_leave_them_out_and_record_them() {
    let ctx = setup().await;
    let (hidden, taken_down) = hide_two(&ctx).await;
    own_other_commons(&ctx).await;
    ctx.set_flag(FLAG, true).await;
    let mut dealt: Vec<String> = ctx.buy_and_open(10).await.openings.iter().map(|o| o.photo.id.clone()).collect();
    ctx.give_shards(500).await;
    dealt.extend(ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await.unwrap().result.openings.iter().map(|o| o.photo.id.clone()));
    assert_eq!(dealt.len(), 11);
    assert!(!dealt.contains(&hidden) && !dealt.contains(&taken_down));
    // In photo-number order, like the TypeScript service.
    assert!(excluded_lists(&ctx).await.iter().all(|l| *l == vec![hidden.clone(), taken_down.clone()]));
}

#[tokio::test]
async fn on_the_draws_still_verify_and_a_tampered_record_does_not() {
    let ctx = setup().await;
    hide_two(&ctx).await;
    all_common(&ctx).await;
    ctx.set_flag(FLAG, true).await;
    ctx.buy_and_open(10).await;
    ctx.buy_and_open(10).await;
    // The last opening claims its own photo was left out: it no longer verifies (the recorded pool is what the proof
    // replays), and the 19 others do.
    let (id, photo): (String, String) = sqlx::query_as(r#"SELECT "id", "photoId" FROM "Opening" WHERE "userId" = $1 ORDER BY "nonce" DESC LIMIT 1"#)
        .bind(&ctx.user)
        .fetch_one(ctx.pool())
        .await
        .unwrap();
    ctx.exec(r#"ALTER TABLE "Opening" DISABLE TRIGGER "Opening_append_only""#).await;
    ctx.exec(&format!(r#"UPDATE "Opening" SET "excludedPhotoIds" = ARRAY['{photo}'] WHERE "id" = '{id}'"#)).await;
    ctx.exec(r#"ALTER TABLE "Opening" ENABLE TRIGGER "Opening_append_only""#).await;
    let report = ctx.eco.rotate_seed(&ctx.user).await.unwrap();
    assert_eq!(report.checked, 20);
    assert!(report.mismatches.is_empty() && report.photo_unverifiable.is_empty());
    assert_eq!(report.photo_mismatches.iter().map(|m| m.opening_id.clone()).collect::<Vec<_>>(), vec![id]);
}

#[test]
fn the_empty_rarities_are_those_the_draw_can_reach() {
    let tiers = draw_engine::rarity::parse_tiers(&serde_json::json!([
        { "key": "A", "label": "A", "color": "#000000", "shards": 1 }, { "key": "B", "label": "B", "color": "#000000", "shards": 1 }
    ]))
    .unwrap();
    let cfg = DrawConfig { rates: vec![1.0, 0.0], pity: PityConfig { soft_start: 5, soft_step: 0.1, hard: 10, rare_every: 1_000_000, rare_from: Some(1) } };
    assert!(reachable(&cfg, 0) && reachable(&cfg, 1));
    let no_pity = DrawConfig { pity: PityConfig { soft_start: 999_998, hard: 1_000_000, ..cfg.pity.clone() }, ..cfg.clone() };
    assert!(!reachable(&no_pity, 1));
    let photos = [("a", "A"), ("b", "B")];
    let excluded = std::collections::HashSet::from(["b".to_string()]);
    assert_eq!(empty_rarities(&cfg, &tiers, photos.iter().copied(), Some(&excluded)), vec!["B".to_string()]);
    assert!(empty_rarities(&cfg, &tiers, photos.iter().copied(), Some(&Default::default())).is_empty());
}

#[tokio::test]
async fn on_a_rarity_left_without_photos_closes_the_drop_without_charging_anything() {
    let ctx = setup().await;
    let legendary = ctx.photos().await[17].0.clone();
    ctx.exec(&format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{legendary}'"#)).await;
    // Off: the purchase is created as before.
    let k = key();
    ctx.eco.create_purchase(ctx.purchase(1, &k)).await.unwrap();

    ctx.set_flag(FLAG, true).await;
    let k = key();
    assert_eq!(code(ctx.eco.create_purchase(ctx.purchase(1, &k)).await), ErrorCode::CASE_UNAVAILABLE);
    ctx.give_shards(500).await;
    assert_eq!(code(ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await), ErrorCode::CASE_UNAVAILABLE);
    assert_eq!(ctx.balance().await, 500);
    assert_eq!(ctx.count("Purchase", "true").await, 1);
    assert_eq!(ctx.count("Opening", "true").await, 0);
    let collection = ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap();
    assert!(collection.buy_cases.is_empty() && collection.craft_cases.is_empty());

    ctx.exec(&format!(r#"UPDATE "Photo" SET "hiddenAt" = NULL WHERE "id" = '{legendary}'"#)).await;
    assert_eq!(ctx.buy_and_open(10).await.openings.len(), 10);
}

#[tokio::test]
async fn on_completion_no_longer_needs_the_photos_left_out_and_a_hidden_bonus_is_not_granted() {
    let ctx = setup().await;
    let (hidden, taken_down) = hide_two(&ctx).await;
    let bonus = ctx.bonus_photo().await;
    ctx.exec(&format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{bonus}'"#)).await;
    own_other_commons(&ctx).await;
    for (id, _) in &ctx.photos().await[7..] {
        ctx.give(id, 1, "DRAW").await;
    }
    ctx.set_flag(FLAG, true).await;
    assert!(ctx.buy_and_open(1).await.series_completed);
    for id in [&hidden, &taken_down, &bonus] {
        assert_eq!(ctx.quantity(id).await, 0);
    }
    let collection = ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap();
    assert_eq!((collection.owned, collection.total), (16, 16));
}
