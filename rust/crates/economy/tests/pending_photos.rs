//! # Feature: photos added to a published collection stay out until a moderator approves them
//!
//! A creator can add photos to a live collection; each one waits for a moderator (`Photo.pendingAt`). Until then it
//! is out of the draw, out of the collection page and out of the completion count, so drop odds and progress don't
//! move. Once approved it enters the draw from its approval (`Photo.releasedAt`), and the fairness verification counts
//! it only from then, so earlier draws stay verifiable.
//!
//! ## What is tested
//! `fulfill_in_tx` (src/draw.rs), `get_collection` / `complete_series_if_done` (src/collection.rs) and `verify_seed`
//! (src/seeds.rs) with pending and released photos. The creator and moderator sides (adding, approving, refusing) are
//! tested in catalog and moderation.
//!
//! ## How
//! The demo collection plus a common photo inserted in SQL with `pendingAt` set; approval is simulated in SQL
//! (`pendingAt` cleared, `releasedAt` set), exactly what `approvePhoto` writes.

mod common;

use common::{setup, Ctx};

async fn add_pending_common(ctx: &Ctx) -> String {
    let id = format!("pending-{}", uuid::Uuid::new_v4());
    ctx.exec(&format!(
        r#"INSERT INTO "Photo" ("id", "seriesId", "number", "title", "rarity", "storageKey", "pendingAt")
           VALUES ('{id}', '{}', 50, 'Fresh', 'COMMON', 'demo/fresh.jpg', now())"#,
        ctx.demo.series_id
    ))
    .await;
    id
}

async fn approve(ctx: &Ctx, id: &str) {
    ctx.exec(&format!(r#"UPDATE "Photo" SET "pendingAt" = NULL, "releasedAt" = now() WHERE "id" = '{id}'"#)).await;
}

/// 50 openings: the pending photo is never drawn; the collection lists 19 photos (18 + bonus) without it.
#[tokio::test]
async fn a_pending_photo_is_never_drawn_nor_listed() {
    let ctx = setup().await;
    let pending = add_pending_common(&ctx).await;
    for _ in 0..5 {
        ctx.buy_and_open(10).await;
    }
    assert_eq!(ctx.count("Opening", &format!(r#""photoId" = '{pending}'"#)).await, 0);
    let coll = ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap();
    assert_eq!((coll.total, coll.photos.len()), (18, 19));
    assert!(coll.photos.iter().all(|p| p.id != pending));
}

/// Owning the 18 released photos completes the collection even with a photo pending (bonus granted).
#[tokio::test]
async fn completion_ignores_pending_photos() {
    let ctx = setup().await;
    add_pending_common(&ctx).await;
    let photos = ctx.photos().await;
    for (id, _) in &photos[..photos.len() - 1] {
        ctx.give(id, 1, "DRAW").await;
    }
    ctx.set_pity(89, 0).await;
    assert!(ctx.buy_and_open(1).await.series_completed);
}

/// After approval the photo is drawn (the fan owns every other common, so the first new common is it) and appears
/// in the collection.
#[tokio::test]
async fn an_approved_photo_enters_the_draw() {
    let ctx = setup().await;
    let pending = add_pending_common(&ctx).await;
    let commons: Vec<String> = ctx.photos().await.into_iter().filter(|(_, r)| r == "COMMON").map(|(id, _)| id).filter(|id| id != &pending).collect();
    for id in &commons {
        ctx.give(id, 1, "DRAW").await;
    }
    approve(&ctx, &pending).await;
    for _ in 0..3 {
        ctx.buy_and_open(10).await;
    }
    assert!(ctx.count("Opening", &format!(r#""photoId" = '{pending}'"#)).await > 0);
    assert!(ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap().photos.iter().any(|p| p.id == pending));
}

/// Draws made before and after the approval all verify: the photo counts in the pool from its `releasedAt` only.
#[tokio::test]
async fn draws_stay_verifiable_across_an_approval() {
    let ctx = setup().await;
    let pending = add_pending_common(&ctx).await;
    for _ in 0..2 {
        ctx.buy_and_open(10).await;
    }
    approve(&ctx, &pending).await;
    for _ in 0..4 {
        ctx.buy_and_open(10).await;
    }
    let report = ctx.eco.rotate_seed(&ctx.user).await.unwrap();
    assert_eq!(report.checked, 60);
    assert!(report.mismatches.is_empty() && report.photo_mismatches.is_empty() && report.photo_unverifiable.is_empty(), "{report:?}");
}
