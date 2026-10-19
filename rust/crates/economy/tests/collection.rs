//! # Feature: a member's collection
//!
//! The collection page shows every photo of a collection, but only gives the image of the photos the member owns (and
//! that a moderator has not hidden). It also shows the shard balance, completion, each rarity's decraft value and the
//! cases the member can craft (never their own).
//!
//! ## What is tested
//! `Economy::get_collection` (src/collection.rs).
//!
//! ## How
//! Copies are given with `Ctx::give` or by real openings; the returned structure is compared field by field.

mod common;

use common::{code, setup};
use economy::ErrorCode;

/// 19 photos listed (18 + bonus), 1 owned out of 18: only the owned one has an image and thumbnail URL.
#[tokio::test]
async fn shows_every_photo_but_only_gives_images_of_owned_ones() {
    let ctx = setup().await;
    let photos = ctx.photos().await;
    ctx.give(&photos[0].0, 2, "DRAW").await;
    let coll = ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap();
    assert_eq!((coll.owned, coll.total, coll.photos.len()), (1, 18, 19));
    let owned = &coll.photos[0];
    assert_eq!(owned.quantity, 2);
    assert_eq!(owned.image_url.as_deref(), Some(format!("/api/photos/{}/image", owned.id).as_str()));
    assert_eq!(owned.thumb_url.as_deref(), Some(format!("/api/photos/{}/image?size=thumb", owned.id).as_str()));
    assert!(coll.photos[1..].iter().all(|p| p.image_url.is_none() && p.thumb_url.is_none()));
    assert!(coll.photos.last().unwrap().is_bonus);
    assert_eq!(coll.completed_at, None);
}

/// A photo hidden by a moderator is marked removed and its image is no longer given, even to its owner.
#[tokio::test]
async fn a_hidden_photo_is_marked_removed_and_never_served() {
    let ctx = setup().await;
    let photos = ctx.photos().await;
    ctx.give(&photos[0].0, 1, "DRAW").await;
    ctx.exec(&format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{}'"#, photos[0].0)).await;
    let coll = ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap();
    assert!(coll.photos[0].removed);
    assert_eq!(coll.photos[0].image_url, None);
}

/// The fan sees the demo case as craftable for 46 shards; the creator sees no craftable case in their own collection.
#[tokio::test]
async fn lists_the_craftable_cases_except_for_the_creator() {
    let ctx = setup().await;
    let coll = ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap();
    assert_eq!(coll.craft_cases.iter().map(|c| (c.slug.as_str(), c.cost)).collect::<Vec<_>>(), vec![(ctx.demo.case_slug.as_str(), 46)]);
    let mine = ctx.eco.get_collection(&ctx.demo.creator_user_id, &ctx.demo.series_slug).await.unwrap();
    assert!(mine.craft_cases.is_empty());
}

/// After a ×10 opening, the collection shows the same shard balance and as many owned photos as new draws.
#[tokio::test]
async fn reports_the_shard_balance_and_the_completion() {
    let ctx = setup().await;
    let res = ctx.buy_and_open(10).await;
    let coll = ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap();
    assert_eq!(coll.shard_balance, res.shard_balance);
    assert_eq!(coll.owned, res.openings.iter().filter(|o| o.is_new).count());
}

/// An unknown collection, or one back in draft, is NOT_FOUND.
#[tokio::test]
async fn a_draft_or_unknown_series_is_not_found() {
    let ctx = setup().await;
    assert_eq!(code(ctx.eco.get_collection(&ctx.user, "nope").await), ErrorCode::NOT_FOUND);
    ctx.exec(r#"UPDATE "Series" SET "status" = 'DRAFT'"#).await;
    assert_eq!(code(ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await), ErrorCode::NOT_FOUND);
}
