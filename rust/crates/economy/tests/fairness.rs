//! # Feature: the provably fair draw, end to end
//!
//! The member sees the hash of their active server seed, chooses their client seed afterwards, and can rotate: the
//! seed is revealed, a new one is created, and every opening made with the old one is recomputed (rarity AND photo,
//! crafted openings included). Tampering with the draw log is detected. The active seed is never stored in plain text
//! (it is derived from a salt and the master key), and rotation is refused while a purchase is in progress.
//!
//! ## What is tested
//! `Economy::fairness_state`, `set_client_seed`, `rotate_seed`, `verify_seed` (src/seeds.rs).
//!
//! ## How
//! Real openings, then rotation and verification. Tampering is simulated by disabling the append-only trigger of
//! `Opening` for one UPDATE, as the TypeScript test does.

mod common;

use common::{code, key, setup};
use draw_engine::fairness::hash_seed;
use economy::ErrorCode;

async fn active_seed(ctx: &common::Ctx) -> (String, String, String) {
    sqlx::query_as(r#"SELECT "id", "hash", "seed" FROM "ServerSeed" WHERE "userId" = $1 AND "revealedAt" IS NULL"#)
        .bind(&ctx.user)
        .fetch_one(ctx.pool())
        .await
        .unwrap()
}

/// After 20 openings with two client seeds, rotation reveals the seed whose hash was published, all 20 draws verify, a new seed is active and nonces restart at 0.
#[tokio::test]
async fn rotation_reveals_the_seed_and_all_draws_verify() {
    let ctx = setup().await;
    ctx.buy_and_open(10).await;
    ctx.eco.set_client_seed(&ctx.user, "my-seed").await.unwrap();
    ctx.buy_and_open(10).await;
    let (_, before_hash, _) = active_seed(&ctx).await;

    let report = ctx.eco.rotate_seed(&ctx.user).await.unwrap();
    assert_eq!(report.seed.hash, before_hash);
    assert!(report.hash_matches);
    assert_eq!(report.checked, 20);
    assert!(report.mismatches.is_empty() && report.photo_mismatches.is_empty() && report.photo_unverifiable.is_empty());

    let (_, after_hash, _) = active_seed(&ctx).await;
    assert_ne!(after_hash, before_hash);
    ctx.eco.set_client_seed(&ctx.user, "after-rotation").await.unwrap();
    assert_eq!(ctx.buy_and_open(1).await.openings[0].nonce, 0);
}

/// While active, the seed column is empty and only the 64-character salt is stored; after rotation the 64-character seed is stored and matches the published hash.
#[tokio::test]
async fn the_active_seed_is_never_in_plain_text_in_the_database_it_is_after_reveal() {
    let ctx = setup().await;
    ctx.buy_and_open(1).await;
    let (id, hash, seed) = active_seed(&ctx).await;
    assert_eq!(seed, "");
    let salt: String = sqlx::query_scalar(r#"SELECT "salt" FROM "ServerSeed" WHERE "id" = $1"#).bind(&id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(salt.len(), 64);
    assert!(ctx.eco.rotate_seed(&ctx.user).await.unwrap().hash_matches);
    let revealed: String = sqlx::query_scalar(r#"SELECT "seed" FROM "ServerSeed" WHERE "id" = $1"#).bind(&id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(revealed.len(), 64);
    assert_eq!(hash_seed(&revealed), hash);
}

/// Rotation clears the client seed: purchases are refused until the member chooses a new one.
#[tokio::test]
async fn the_client_seed_is_chosen_after_the_hash_rejected_until_set_cleared_by_rotation() {
    let ctx = setup().await;
    assert!(ctx.eco.fairness_state(&ctx.user).await.unwrap().client_seed_bound);
    ctx.eco.rotate_seed(&ctx.user).await.unwrap();
    let state = ctx.eco.fairness_state(&ctx.user).await.unwrap();
    assert!(!state.client_seed_bound);
    assert_eq!(state.client_seed, None);
    assert_eq!(state.revealed_seeds.len(), 1);
    let k = key();
    assert_eq!(code(ctx.eco.create_purchase(ctx.purchase(1, &k)).await), ErrorCode::CLIENT_SEED_REQUIRED);
    ctx.eco.set_client_seed(&ctx.user, "chosen-after").await.unwrap();
    assert_eq!(ctx.buy_and_open(1).await.openings.len(), 1);
}

/// A PENDING purchase blocks rotation (ROTATION_BLOCKED).
#[tokio::test]
async fn refuses_rotation_while_a_purchase_is_in_progress() {
    let ctx = setup().await;
    let k = key();
    ctx.eco.create_purchase(ctx.purchase(1, &k)).await.unwrap();
    assert_eq!(code(ctx.eco.rotate_seed(&ctx.user).await), ErrorCode::ROTATION_BLOCKED);
}

/// Crafted openings between two purchases are verified too: 22 openings, no mismatch.
#[tokio::test]
async fn verification_covers_openings_crafted_with_shards_between_purchases() {
    let ctx = setup().await;
    ctx.buy_and_open(10).await;
    ctx.give_shards(500).await;
    ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await.unwrap();
    ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await.unwrap();
    ctx.buy_and_open(10).await;
    let (seed_id, _, _) = active_seed(&ctx).await;
    ctx.eco.rotate_seed(&ctx.user).await.unwrap();
    let report = ctx.eco.verify_seed(&ctx.user, &seed_id).await.unwrap();
    assert_eq!(report.checked, 22);
    assert!(report.mismatches.is_empty());
    assert!(report.photo_mismatches.is_empty());
}

/// Swapping the photo of a logged draw for another of the same rarity is reported as a photo mismatch.
#[tokio::test]
async fn detects_a_tampered_photo_in_the_draw_log() {
    let ctx = setup().await;
    ctx.buy_and_open(10).await;
    let (seed_id, _, _) = active_seed(&ctx).await;
    ctx.eco.rotate_seed(&ctx.user).await.unwrap();
    let (opening_id, photo_id, rarity): (String, String, String) =
        sqlx::query_as(r#"SELECT "id", "photoId", "rarity" FROM "Opening" WHERE "serverSeedId" = $1 ORDER BY "nonce" LIMIT 1"#)
            .bind(&seed_id)
            .fetch_one(ctx.pool())
            .await
            .unwrap();
    let other: String = sqlx::query_scalar(r#"SELECT "id" FROM "Photo" WHERE "rarity" = $1 AND "isBonus" = false AND "id" <> $2 LIMIT 1"#)
        .bind(&rarity)
        .bind(&photo_id)
        .fetch_one(ctx.pool())
        .await
        .unwrap();
    // The trigger forbids modification: it is disabled for the duration of the test to simulate a tampered database.
    ctx.exec(r#"ALTER TABLE "Opening" DISABLE TRIGGER "Opening_append_only""#).await;
    ctx.exec(&format!(r#"UPDATE "Opening" SET "photoId" = '{other}' WHERE "id" = '{opening_id}'"#)).await;
    ctx.exec(r#"ALTER TABLE "Opening" ENABLE TRIGGER "Opening_append_only""#).await;
    let report = ctx.eco.verify_seed(&ctx.user, &seed_id).await.unwrap();
    assert!(report.photo_mismatches.iter().any(|m| m.opening_id == opening_id));
}

/// Changing the rarity of a logged draw is reported with the expected and the stored rarity.
#[tokio::test]
async fn detects_a_tampered_rarity_in_the_draw_log() {
    let ctx = setup().await;
    ctx.buy_and_open(10).await;
    let (seed_id, _, _) = active_seed(&ctx).await;
    ctx.eco.rotate_seed(&ctx.user).await.unwrap();
    let (opening_id, rarity): (String, String) =
        sqlx::query_as(r#"SELECT "id", "rarity" FROM "Opening" WHERE "serverSeedId" = $1 ORDER BY "nonce" LIMIT 1"#)
            .bind(&seed_id)
            .fetch_one(ctx.pool())
            .await
            .unwrap();
    let forged = if rarity == "LEGENDARY" { "COMMON" } else { "LEGENDARY" };
    ctx.exec(r#"ALTER TABLE "Opening" DISABLE TRIGGER "Opening_append_only""#).await;
    ctx.exec(&format!(r#"UPDATE "Opening" SET "rarity" = '{forged}' WHERE "id" = '{opening_id}'"#)).await;
    ctx.exec(r#"ALTER TABLE "Opening" ENABLE TRIGGER "Opening_append_only""#).await;
    let report = ctx.eco.verify_seed(&ctx.user, &seed_id).await.unwrap();
    let m = report.mismatches.iter().find(|m| m.opening_id == opening_id).expect("rarity mismatch reported");
    assert_eq!((m.expected.as_str(), m.actual.as_str()), (rarity.as_str(), forged));
}

/// Client seeds: 1 to 64 characters from A-Z a-z 0-9 _ - (INVALID_CLIENT_SEED otherwise).
#[tokio::test]
async fn rejects_an_invalid_client_seed() {
    let ctx = setup().await;
    for bad in ["no spaces allowed", "", &"x".repeat(65), "é"] {
        assert_eq!(code(ctx.eco.set_client_seed(&ctx.user, bad).await), ErrorCode::INVALID_CLIENT_SEED, "{bad:?}");
    }
}

/// An active seed cannot be verified (SEED_NOT_REVEALED), nor another member's seed (NOT_FOUND).
#[tokio::test]
async fn an_active_seed_or_someone_elses_seed_can_not_be_verified() {
    let ctx = setup().await;
    let (seed_id, _, _) = active_seed(&ctx).await;
    assert_eq!(code(ctx.eco.verify_seed(&ctx.user, &seed_id).await), ErrorCode::SEED_NOT_REVEALED);
    ctx.eco.rotate_seed(&ctx.user).await.unwrap();
    let stranger = test_support::create_fan(ctx.pool(), "s@test.local", "s").await;
    assert_eq!(code(ctx.eco.verify_seed(&stranger, &seed_id).await), ErrorCode::NOT_FOUND);
}
