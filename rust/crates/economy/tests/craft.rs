//! # Feature: crafting a case with shards
//!
//! Duplicates give shards of their collection. Shards open a case of that collection for free ("craft"), for ten
//! average duplicates' worth. A crafted case is a normal opening (same fair draw, pity and log), recorded as a free
//! purchase with provider "shards", and the shards are debited in the same transaction. The same checks as a purchase
//! apply (age, self-exclusion, client seed, case on sale, not one's own), it is idempotent per key, and it never counts
//! as spending.
//!
//! ## What is tested
//! `Economy::craft_case` (src/craft.rs) and the shard debit in `fulfill_in_tx` (src/draw.rs).
//!
//! ## How
//! The balance is set with `Ctx::give_shards`; the purchase, shard ledger and inventory rows are then read back.
//! Concurrency: two crafts run at once with shards for only one.

mod common;

use common::{code, key, setup};
use draw_engine::{case_craft_cost, DrawConfig, ShardConfig};
use economy::ErrorCode;
use test_support::{create_fan, create_user, NewUser};

/// Default odds and shard values: 10 x (0.6*1 + 0.25*3 + 0.1*10 + 0.04*30 + 0.01*100) = 45.5, rounded up.
const COST: i32 = 46;

/// The craft cost of the demo case is 46 shards.
#[test]
fn costs_ten_average_duplicates_of_the_case() {
    assert_eq!(case_craft_cost(&DrawConfig::default_config(), &ShardConfig::default_config()), COST);
}

/// With one shard too few: INSUFFICIENT_SHARDS, balance unchanged, no purchase and no opening left behind.
#[tokio::test]
async fn refuses_without_enough_shards_and_leaves_no_trace() {
    let ctx = setup().await;
    ctx.give_shards(COST - 1).await;
    assert_eq!(code(ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await), ErrorCode::INSUFFICIENT_SHARDS);
    assert_eq!(ctx.balance().await, COST - 1);
    assert_eq!(ctx.count("Purchase", "").await, 0);
    assert_eq!(ctx.count("Opening", "").await, 0);
}

/// With enough shards: one opening, balance = before − cost + shards of that draw, a FULFILLED purchase "shards" at 0 €, one CRAFT ledger entry.
#[tokio::test]
async fn debits_the_cost_and_deals_one_normal_opening_recorded_as_a_free_shards_purchase() {
    let ctx = setup().await;
    ctx.give_shards(100).await;
    let res = ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await.unwrap();
    assert_eq!(res.cost, COST);
    assert_eq!(res.result.openings.len(), 1);
    assert_eq!(res.result.shard_balance, 100 - COST + res.result.openings[0].shards_gained);

    let (provider, amount, quantity, status): (String, i32, i32, String) =
        sqlx::query_as(r#"SELECT "provider", "amountCents", "quantity", "status"::text FROM "Purchase" WHERE "id" = $1"#)
            .bind(&res.result.purchase_id)
            .fetch_one(ctx.pool())
            .await
            .unwrap();
    assert_eq!((provider.as_str(), amount, quantity, status.as_str()), ("shards", 0, 1, "FULFILLED"));
    assert_eq!(ctx.count("ShardTransaction", &format!(r#""reason" = 'CRAFT' AND "delta" = {}"#, -COST)).await, 1);
    assert_eq!(ctx.count("InventoryItem", "").await, 1);
}

/// Replaying a craft with the same key returns the same draw and spends nothing more.
#[tokio::test]
async fn is_idempotent_per_key_a_replay_returns_the_same_draw_without_spending_again() {
    let ctx = setup().await;
    ctx.give_shards(200).await;
    let k = key();
    let first = ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &k).await.unwrap();
    let after = ctx.balance().await;
    let again = ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &k).await.unwrap();
    assert_eq!(again.result.purchase_id, first.result.purchase_id);
    assert_eq!(again.result.openings, first.result.openings);
    assert_eq!(ctx.balance().await, after);
    assert_eq!(ctx.count("Opening", "").await, 1);
}

/// A key already used by a paid purchase cannot be reused for a craft (IDEMPOTENCY_CONFLICT).
#[tokio::test]
async fn a_key_already_used_by_a_paid_purchase_is_a_conflict() {
    let ctx = setup().await;
    ctx.give_shards(200).await;
    let k = key();
    ctx.eco.create_purchase(ctx.purchase(1, &k)).await.unwrap();
    assert_eq!(code(ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &k).await), ErrorCode::IDEMPOTENCY_CONFLICT);
}

/// Two crafts at once with shards for only one: exactly one opening, the other gets INSUFFICIENT_SHARDS.
#[tokio::test]
async fn simultaneous_crafts_with_shards_for_only_one_exactly_one_goes_through() {
    let ctx = setup().await;
    ctx.give_shards(COST + 10).await;
    let (k1, k2) = (key(), key());
    let (a, b) = tokio::join!(ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &k1), ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &k2));
    let results = [a, b];
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert!(results.iter().any(|r| r.as_ref().err().and_then(|e| e.code()) == Some(ErrorCode::INSUFFICIENT_SHARDS)));
    assert_eq!(ctx.count("Opening", "").await, 1);
}

/// A craft counts as 0 € of weekly spending.
#[tokio::test]
async fn does_not_count_towards_the_weekly_spending_limit() {
    let ctx = setup().await;
    ctx.give_shards(500).await;
    ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await.unwrap();
    assert_eq!(ctx.eco.weekly_spend_cents(&ctx.user).await.unwrap(), 0);
}

/// A crafted opening moves the pity counters like a paid one.
#[tokio::test]
async fn advances_the_pity_counters_like_any_other_opening() {
    let ctx = setup().await;
    ctx.give_shards(500).await;
    ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await.unwrap();
    let (leg, rare) = ctx.pity().await;
    assert!(leg + rare > 0);
}

/// Case off sale: CASE_UNAVAILABLE; the creator crafting their own case: OWN_CASE.
#[tokio::test]
async fn refuses_an_unavailable_case_and_the_creators_own_case() {
    let ctx = setup().await;
    ctx.give_shards(500).await;
    ctx.exec(r#"UPDATE "Case" SET "active" = false"#).await;
    assert_eq!(code(ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await), ErrorCode::CASE_UNAVAILABLE);
    ctx.exec(r#"UPDATE "Case" SET "active" = true"#).await;
    let creator = ctx.demo.creator_user_id.clone();
    ctx.eco.set_client_seed(&creator, "creator-seed").await.unwrap();
    assert_eq!(code(ctx.eco.craft_case(&creator, &ctx.demo.case_slug, &key()).await), ErrorCode::OWN_CASE);
}

/// Same member checks as a purchase: AGE_NOT_VERIFIED, CLIENT_SEED_REQUIRED, SELF_EXCLUDED.
#[tokio::test]
async fn requires_a_verified_age_a_client_seed_and_no_self_exclusion() {
    let ctx = setup().await;
    let minor = create_user(ctx.pool(), NewUser { email: "m@test.local", username: "m", ..Default::default() }).await;
    ctx.eco.set_client_seed(&minor, "minor-seed").await.unwrap();
    assert_eq!(code(ctx.eco.craft_case(&minor, &ctx.demo.case_slug, &key()).await), ErrorCode::AGE_NOT_VERIFIED);
    let no_seed = create_fan(ctx.pool(), "n@test.local", "n").await;
    assert_eq!(code(ctx.eco.craft_case(&no_seed, &ctx.demo.case_slug, &key()).await), ErrorCode::CLIENT_SEED_REQUIRED);
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() + interval '1 day' WHERE "id" = '{}'"#, ctx.user)).await;
    ctx.give_shards(500).await;
    assert_eq!(code(ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await), ErrorCode::SELF_EXCLUDED);
}

/// Owning all but the legendary and forcing hard pity, the craft completes the collection: bonus photo granted (source REWARD) once; a later opening does not complete again; replaying the completing craft still reports it.
#[tokio::test]
async fn completing_the_series_by_a_crafted_opening_grants_the_bonus_photo_only_once() {
    let ctx = setup().await;
    let photos = ctx.photos().await;
    for (id, _) in &photos[..photos.len() - 1] {
        ctx.give(id, 1, "DRAW").await;
    }
    ctx.give_shards(500).await;
    ctx.set_pity(89, 0).await; // the next opening is the guaranteed legendary: the one missing photo
    let res = ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await.unwrap();
    assert_eq!(res.result.openings[0].photo.id, photos.last().unwrap().0);
    assert!(res.result.series_completed);

    let bonus = ctx.bonus_photo().await;
    let source: String = sqlx::query_scalar(r#"SELECT "source"::text FROM "InventoryItem" WHERE "userId" = $1 AND "photoId" = $2"#)
        .bind(&ctx.user)
        .bind(&bonus)
        .fetch_one(ctx.pool())
        .await
        .unwrap();
    assert_eq!(source, "REWARD");
    assert_eq!(ctx.count("SeriesCompletion", "").await, 1);
    assert!(!ctx.buy_and_open(1).await.series_completed);

    // A replay of the completing craft still reports the completion.
    let replay = ctx.eco.fulfill_purchase(&res.result.purchase_id).await.unwrap();
    assert!(replay.series_completed);
}
