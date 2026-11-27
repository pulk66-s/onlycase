//! # Feature: dealing the draws of a paid purchase
//!
//! Once a purchase is paid, its draws are dealt in one transaction: rarity from the pity and the fair draw, photo
//! (missing ones first), inventory, shards for duplicates (with their ledger), pity counters, nonce of the server seed,
//! series completion. Dealing is idempotent (a replayed payment webhook returns the same draws) and safe under
//! concurrency (nonces stay unique and consecutive, pity stays replayable). The draw log is append-only.
//!
//! ## What is tested
//! `fulfill_in_tx` through `Economy::confirm_payment` and `Economy::fulfill_purchase` (src/draw.rs,
//! src/collection.rs): the result returned, the rows written, replays, concurrency, pity guarantees, and that what is
//! written is what the pure engine computes.
//!
//! ## How
//! Purchases are made with the mock provider (`Ctx::buy_and_open`). Pity is forced with `Ctx::set_pity` to hit the
//! guarantees on purpose. The database is then inspected in SQL. The last test recomputes every draw with
//! `draw-engine` from the seed derived from the stored salt, and compares.

mod common;

use std::collections::HashSet;

use common::{code, key, setup};
use draw_engine::fairness::{derive_server_seed, draw_floats};
use draw_engine::{next_pity, pick_photo, roll_rarity, DrawConfig, Pity};
use economy::ErrorCode;
use test_support::DEV_MASTER_KEY;

const RARE_OR_BETTER: [&str; 3] = ["RARE", "EPIC", "LEGENDARY"];

/// A purchase that is not paid yet is never drawn (PURCHASE_NOT_PAID); an unknown one is NOT_FOUND.
#[tokio::test]
async fn refuses_to_draw_an_unpaid_purchase() {
    let ctx = setup().await;
    let k = key();
    let p = ctx.eco.create_purchase(ctx.purchase(1, &k)).await.unwrap();
    assert_eq!(code(ctx.eco.fulfill_purchase(&p.id).await), ErrorCode::PURCHASE_NOT_PAID);
    assert_eq!(code(ctx.eco.fulfill_purchase("unknown").await), ErrorCode::NOT_FOUND);
}

/// A ×10 opening: nonces 0..9, Rare+ guarantee met, 10 copies in the inventory (one row per new photo), shard balance = sum of the duplicates = ledger, purchase FULFILLED, seed nonce at 10.
#[tokio::test]
async fn x10_consecutive_nonces_consistent_inventory_shards_and_pity() {
    let ctx = setup().await;
    let res = ctx.buy_and_open(10).await;
    assert_eq!(res.openings.iter().map(|o| o.nonce).collect::<Vec<_>>(), (0..10).collect::<Vec<_>>());
    assert!(res.openings.iter().any(|o| RARE_OR_BETTER.contains(&o.rarity.as_str())), "Rare+ guarantee");

    let copies: i64 = sqlx::query_scalar(r#"SELECT COALESCE(SUM("quantity"), 0)::bigint FROM "InventoryItem" WHERE "userId" = $1"#)
        .bind(&ctx.user)
        .fetch_one(ctx.pool())
        .await
        .unwrap();
    assert_eq!(copies, 10);
    assert_eq!(ctx.count("InventoryItem", &format!(r#""userId" = '{}'"#, ctx.user)).await, res.openings.iter().filter(|o| o.is_new).count() as i64);

    let shards: i32 = res.openings.iter().map(|o| o.shards_gained).sum();
    assert_eq!(res.shard_balance, shards);
    let ledger: i64 = sqlx::query_scalar(r#"SELECT COALESCE(SUM("delta"), 0)::bigint FROM "ShardTransaction" WHERE "userId" = $1"#)
        .bind(&ctx.user)
        .fetch_one(ctx.pool())
        .await
        .unwrap();
    assert_eq!(ledger, i64::from(shards));

    assert_eq!(ctx.count("Purchase", r#""status" = 'FULFILLED'"#).await, 1);
    let next_nonce: i32 = sqlx::query_scalar(r#"SELECT "nextNonce" FROM "ServerSeed" WHERE "userId" = $1 AND "revealedAt" IS NULL"#)
        .bind(&ctx.user)
        .fetch_one(ctx.pool())
        .await
        .unwrap();
    assert_eq!(next_nonce, 10);
}

/// Each draw returned carries its rarity info (legendary = effects level 4), its photo with its image URL, and shards only for duplicates.
#[tokio::test]
async fn each_draw_result_carries_its_tier_and_photo() {
    let ctx = setup().await;
    let res = ctx.buy_and_open(10).await;
    for o in &res.openings {
        assert_eq!(o.tier.key, o.rarity);
        assert_eq!(o.photo.image_url, format!("/api/photos/{}/image", o.photo.id));
        assert_eq!(o.photo.kind, "image");
        assert_eq!(o.shards_gained == 0, o.is_new);
    }
    let legendary_level = res.openings.iter().find(|o| o.rarity == "LEGENDARY").map(|o| o.tier.level);
    assert!(legendary_level.is_none() || legendary_level == Some(4));
}

/// Confirming again or dealing again (even concurrently) returns the same draws and writes nothing more.
#[tokio::test]
async fn is_idempotent_a_replayed_webhook_returns_the_same_draws() {
    let ctx = setup().await;
    let k = key();
    let p = ctx.eco.create_purchase(ctx.purchase(10, &k)).await.unwrap();
    let first = ctx.eco.confirm_payment(&p.id, "ref").await.unwrap();
    let (again, fulfilled) = tokio::join!(ctx.eco.confirm_payment(&p.id, "ref"), ctx.eco.fulfill_purchase(&p.id));
    assert_eq!(again.unwrap().openings, first.openings);
    assert_eq!(fulfilled.unwrap().openings, first.openings);
    assert_eq!(ctx.count("Opening", "").await, 10);
}

/// Five ×10 purchases at once: the 50 nonces are 0..49 without gaps, and the pity recorded before each draw follows the sequence exactly.
#[tokio::test]
async fn simultaneous_purchases_unique_nonces_replayable_pity() {
    let ctx = setup().await;
    let tasks: Vec<_> = (0..5)
        .map(|_| {
            let (eco, user, slug) = (ctx.eco.clone(), ctx.user.clone(), ctx.demo.case_slug.clone());
            tokio::spawn(async move {
                let k = key();
                let p = eco
                    .create_purchase(economy::purchases::CreatePurchase { user_id: &user, case_slug: &slug, quantity: 10, idempotency_key: &k, provider: "mock" })
                    .await
                    .unwrap();
                eco.confirm_payment(&p.id, &format!("ref_{}", p.id)).await.unwrap()
            })
        })
        .collect();
    let mut nonces = Vec::new();
    for t in tasks {
        nonces.extend(t.await.unwrap().openings.iter().map(|o| o.nonce));
    }
    nonces.sort();
    assert_eq!(nonces, (0..50).collect::<Vec<_>>());

    // The pity recorded before each draw must follow the sequence of draws exactly.
    let openings: Vec<(i32, i32, String)> =
        sqlx::query_as(r#"SELECT "pityLegendaryBefore", "pityRareBefore", "rarity" FROM "Opening" WHERE "userId" = $1 ORDER BY "nonce""#)
            .bind(&ctx.user)
            .fetch_all(ctx.pool())
            .await
            .unwrap();
    let (mut leg, mut rare) = (0, 0);
    for (l, r, rarity) in openings {
        assert_eq!((l, r), (leg, rare));
        leg = if rarity == "LEGENDARY" { 0 } else { leg + 1 };
        rare = if RARE_OR_BETTER.contains(&rarity.as_str()) { 0 } else { rare + 1 };
    }
    assert_eq!(ctx.pity().await, (leg, rare));
}

/// 89 openings without a legendary: the next one is legendary and the counter goes back to 0.
#[tokio::test]
async fn hard_pity_the_90th_opening_without_a_legendary_gives_one() {
    let ctx = setup().await;
    ctx.set_pity(89, 0).await;
    let res = ctx.buy_and_open(1).await;
    assert_eq!(res.openings[0].rarity, "LEGENDARY");
    assert_eq!(res.pity.since_legendary, 0);
}

/// 9 openings without Rare+: the next one is Rare, Epic or Legendary.
#[tokio::test]
async fn rare_guarantee_at_the_10th_opening() {
    let ctx = setup().await;
    ctx.set_pity(0, 9).await;
    let res = ctx.buy_and_open(1).await;
    assert!(RARE_OR_BETTER.contains(&res.openings[0].rarity.as_str()));
}

/// UPDATE or DELETE on `Opening` is refused by the database trigger (append-only).
#[tokio::test]
async fn the_draw_log_can_be_neither_modified_nor_deleted() {
    let ctx = setup().await;
    ctx.buy_and_open(1).await;
    let update = sqlx::query(r#"UPDATE "Opening" SET "isNew" = false"#).execute(ctx.pool()).await.unwrap_err();
    assert!(update.to_string().contains("append-only"), "{update}");
    let delete = sqlx::query(r#"DELETE FROM "Opening""#).execute(ctx.pool()).await.unwrap_err();
    assert!(delete.to_string().contains("append-only"), "{delete}");
}

/// A subscription's billing period (kind SUBSCRIPTION) is credited, never drawn: NOT_FOUND and no opening.
#[tokio::test]
async fn a_subscription_period_is_never_drawn() {
    let ctx = setup().await;
    let (user, creator, case) = (&ctx.user, &ctx.demo.creator_id, &ctx.demo.case_id);
    ctx.exec(&format!(
        r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "priceCents", "intervalDays", "casesPerInterval")
           VALUES ('plan', '{creator}', '{case}', 'Monthly', 999, 30, 4)"#
    ))
    .await;
    ctx.exec(&format!(
        r#"INSERT INTO "Subscription" ("id", "userId", "planId", "priceCents", "intervalDays", "casesPerInterval")
           VALUES ('sub', '{user}', 'plan', 999, 30, 4)"#
    ))
    .await;
    ctx.exec(&format!(
        r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "kind", "status", "subscriptionId")
           VALUES ('sub-period', '{user}', '{case}', 4, 999, 'mock', 'sub-period-key', 'SUBSCRIPTION', 'PAID', 'sub')"#
    ))
    .await;
    assert_eq!(code(ctx.eco.fulfill_purchase("sub-period").await), ErrorCode::NOT_FOUND);
    assert_eq!(ctx.count("Opening", "").await, 0);
}

/// What is written in the draw log is exactly what the pure engine computes from the (derived) seed.
/// Recomputing each draw with the pure engine from the seed (derived from the stored salt and the development master key) gives the same rarity, photo, "new" flag and final pity.
#[tokio::test]
async fn the_draws_written_are_those_of_the_pure_engine() {
    let ctx = setup().await;
    let res = ctx.buy_and_open(10).await;
    let salt: String = sqlx::query_scalar(r#"SELECT "salt" FROM "ServerSeed" WHERE "userId" = $1 AND "revealedAt" IS NULL"#)
        .bind(&ctx.user)
        .fetch_one(ctx.pool())
        .await
        .unwrap();
    let seed = derive_server_seed(DEV_MASTER_KEY, &salt);
    let photos = ctx.photos().await;
    let keys = ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"];
    let cfg = DrawConfig::default_config();
    let (mut pity, mut owned) = (Pity::default(), HashSet::new());
    for o in &res.openings {
        let (u1, u2, _) = draw_floats(&seed, "test-seed", i64::from(o.nonce));
        let rarity = roll_rarity(u1, pity, &cfg);
        let pool: Vec<&(String, String)> = photos.iter().filter(|(_, r)| r == keys[rarity]).collect();
        let (id, _) = pick_photo(u2, &pool, |(id, _)| owned.contains(id)).unwrap();
        assert_eq!((o.rarity.as_str(), o.photo.id.as_str()), (keys[rarity], id.as_str()));
        assert_eq!(o.is_new, owned.insert(id.clone()));
        pity = next_pity(pity, rarity, &cfg);
    }
    assert_eq!(res.pity, pity);
}
