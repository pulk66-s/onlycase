//! # Feature: decrafting spare copies into shards
//!
//! A member turns spare copies of a photo back into shards of its collection, each worth what a duplicate of its
//! rarity gives. The last copy of a photo always stays, so progress (completion, the anti-duplicate draw) never moves
//! backwards. Bonus photos and photos of a draft collection cannot be decrafted. A request is all or nothing.
//!
//! ## What is tested
//! `Economy::decraft` (src/decraft.rs), plus the decraft value shown by `get_collection`.
//!
//! ## How
//! Copies are given directly with `Ctx::give`; quantities, balance and the `DECRAFT` ledger are read back. Concurrency:
//! three single-copy decrafts race on a photo owned three times.

mod common;

use common::{code, setup};
use economy::decraft::DecraftItem;
use economy::ErrorCode;

const COMMON: i64 = 1;
const LEGENDARY: i64 = 100;

fn items(list: &[(&str, i64)]) -> Vec<DecraftItem> {
    list.iter().map(|(photo_id, count)| DecraftItem { photo_id: photo_id.to_string(), count: *count }).collect()
}

async fn photo(ctx: &common::Ctx, rarity: &str) -> String {
    ctx.photos().await.into_iter().find(|(_, r)| r == rarity).unwrap().0
}

/// 2 commons (1 shard each) + 1 legendary (100) give 102 shards, the copies left are returned, and each photo has its DECRAFT ledger entry.
#[tokio::test]
async fn turns_spare_copies_into_shards_of_their_rarity_logged_per_photo() {
    let ctx = setup().await;
    let (common, legendary) = (photo(&ctx, "COMMON").await, photo(&ctx, "LEGENDARY").await);
    ctx.give(&common, 4, "DRAW").await;
    ctx.give(&legendary, 2, "DRAW").await;
    let r = ctx.eco.decraft(&ctx.user, &items(&[(&common, 2), (&legendary, 1)])).await.unwrap();
    assert_eq!(r.gained, 2 * COMMON + LEGENDARY);
    assert_eq!(i64::from(r.balances[&ctx.demo.series_id]), 2 * COMMON + LEGENDARY);
    assert_eq!((r.quantities[&common], r.quantities[&legendary]), (2, 1));
    assert_eq!(i64::from(ctx.balance().await), 2 * COMMON + LEGENDARY);
    let log: Vec<(Option<String>, i32)> =
        sqlx::query_as(r#"SELECT "photoId", "delta" FROM "ShardTransaction" WHERE "userId" = $1 AND "reason" = 'DECRAFT' ORDER BY "delta""#)
            .bind(&ctx.user)
            .fetch_all(ctx.pool())
            .await
            .unwrap();
    assert_eq!(log, vec![(Some(common), 2 * COMMON as i32), (Some(legendary), LEGENDARY as i32)]);
}

/// Two entries for the same photo add up: 3 copies − 1 − 1 = 1 left.
#[tokio::test]
async fn adds_repeated_entries_of_the_same_photo_together() {
    let ctx = setup().await;
    let common = photo(&ctx, "COMMON").await;
    ctx.give(&common, 3, "DRAW").await;
    ctx.eco.decraft(&ctx.user, &items(&[(&common, 1), (&common, 1)])).await.unwrap();
    assert_eq!(ctx.quantity(&common).await, 1);
}

/// Decrafting every copy is refused, and a request where one item is not possible decrafts nothing at all.
#[tokio::test]
async fn always_leaves_the_last_copy_and_decrafts_nothing_when_one_item_cant_go() {
    let ctx = setup().await;
    let (common, legendary) = (photo(&ctx, "COMMON").await, photo(&ctx, "LEGENDARY").await);
    ctx.give(&common, 2, "DRAW").await;
    ctx.give(&legendary, 1, "DRAW").await;
    assert_eq!(code(ctx.eco.decraft(&ctx.user, &items(&[(&common, 2)])).await), ErrorCode::NOT_DECRAFTABLE);
    assert_eq!(code(ctx.eco.decraft(&ctx.user, &items(&[(&common, 1), (&legendary, 1)])).await), ErrorCode::NOT_DECRAFTABLE);
    assert_eq!(ctx.quantity(&common).await, 2);
    assert_eq!(ctx.balance().await, 0);
}

/// Not owned, bonus or unknown photo: NOT_DECRAFTABLE. Empty request, count 0 or over 200 copies: INVALID_QUANTITY.
#[tokio::test]
async fn refuses_photos_the_member_doesnt_own_bonus_photos_and_bad_counts() {
    let ctx = setup().await;
    let common = photo(&ctx, "COMMON").await;
    assert_eq!(code(ctx.eco.decraft(&ctx.user, &items(&[(&common, 1)])).await), ErrorCode::NOT_DECRAFTABLE);
    let bonus = ctx.bonus_photo().await;
    ctx.give(&bonus, 2, "REWARD").await;
    assert_eq!(code(ctx.eco.decraft(&ctx.user, &items(&[(&bonus, 1)])).await), ErrorCode::NOT_DECRAFTABLE);
    assert_eq!(code(ctx.eco.decraft(&ctx.user, &items(&[("nope", 1)])).await), ErrorCode::NOT_DECRAFTABLE);
    assert_eq!(code(ctx.eco.decraft(&ctx.user, &[]).await), ErrorCode::INVALID_QUANTITY);
    assert_eq!(code(ctx.eco.decraft(&ctx.user, &items(&[(&common, 0)])).await), ErrorCode::INVALID_QUANTITY);
    assert_eq!(code(ctx.eco.decraft(&ctx.user, &items(&[(&common, 201)])).await), ErrorCode::INVALID_QUANTITY);
}

/// Photos of a collection back in draft cannot be decrafted.
#[tokio::test]
async fn refuses_photos_of_a_draft_series() {
    let ctx = setup().await;
    let common = photo(&ctx, "COMMON").await;
    ctx.give(&common, 3, "DRAW").await;
    ctx.exec(r#"UPDATE "Series" SET "status" = 'DRAFT'"#).await;
    assert_eq!(code(ctx.eco.decraft(&ctx.user, &items(&[(&common, 1)])).await), ErrorCode::NOT_DECRAFTABLE);
}

/// Three single-copy decrafts at once on 3 copies: two go through, one copy stays, 2 shards earned.
#[tokio::test]
async fn never_decrafts_more_than_the_spares_when_requests_race() {
    let ctx = setup().await;
    let common = photo(&ctx, "COMMON").await;
    ctx.give(&common, 3, "DRAW").await;
    let one = items(&[(&common, 1)]);
    let (a, b, c) = tokio::join!(ctx.eco.decraft(&ctx.user, &one), ctx.eco.decraft(&ctx.user, &one), ctx.eco.decraft(&ctx.user, &one));
    assert_eq!([a.is_ok(), b.is_ok(), c.is_ok()].iter().filter(|ok| **ok).count(), 2);
    assert_eq!(ctx.quantity(&common).await, 1);
    assert_eq!(i64::from(ctx.balance().await), 2 * COMMON);
}

/// The collection shows each rarity's decraft value: 1, 3, 10, 30, 100.
#[tokio::test]
async fn the_collection_gives_each_raritys_decraft_value() {
    let ctx = setup().await;
    let coll = ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap();
    assert_eq!(coll.tiers.iter().map(|t| t.shards).collect::<Vec<_>>(), vec![1, 3, 10, 30, 100]);
}
