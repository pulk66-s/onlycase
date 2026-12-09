//! # Feature: a member's collection
//!
//! The collection page shows every photo of a collection, but only gives the image of the photos the member owns (and
//! that a moderator has not hidden). It also shows the shard balance, completion, each rarity's decraft value and the
//! cases the member can craft (never their own) or buy straight from the collection (same rule).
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

/// Adds cases to the demo collection, copying its draw config: (id, slug, price, bundle price, on sale).
async fn add_cases(ctx: &common::Ctx, cases: &[(&str, &str, i32, i32, bool)]) {
    for (id, slug, price, bundle, active) in cases {
        ctx.exec(&format!(
            r#"INSERT INTO "Case" ("id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "drawConfig", "active")
               SELECT '{id}', "seriesId", '{slug}', 'Extra', {price}, {bundle}, "drawConfig", {active} FROM "Case" WHERE "id" = '{demo}'"#,
            demo = ctx.demo.case_id
        ))
        .await;
    }
}

/// The fan can buy the collection's active cases, cheapest first, with their prices; never an inactive one.
#[tokio::test]
async fn lists_the_buyable_cases_with_their_prices() {
    let ctx = setup().await;
    add_cases(&ctx, &[("case_premium", "premium", 500, 4500, true), ("case_retired", "retired", 100, 900, false)]).await;
    let coll = ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap();
    let buy = coll.buy_cases.iter().map(|c| (c.slug.as_str(), c.name.as_str(), c.price_cents, c.bundle_price_cents)).collect::<Vec<_>>();
    assert_eq!(buy, vec![(ctx.demo.case_slug.as_str(), "Case Golden Hour", 299, 2690), ("premium", "Extra", 500, 4500)]);
    assert_eq!(coll.buy_cases.iter().map(|c| &c.slug).collect::<Vec<_>>(), coll.craft_cases.iter().map(|c| &c.slug).collect::<Vec<_>>());
}

/// Cases at the same price are ordered by slug, for crafting and buying alike.
#[tokio::test]
async fn cases_at_the_same_price_are_ordered_by_slug() {
    let ctx = setup().await;
    add_cases(&ctx, &[("case_b", "tied-b", 500, 4500, true), ("case_a", "tied-a", 500, 4000, true)]).await;
    let coll = ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap();
    let expected = vec![ctx.demo.case_slug.as_str(), "tied-a", "tied-b"];
    assert_eq!(coll.buy_cases.iter().map(|c| c.slug.as_str()).collect::<Vec<_>>(), expected);
    assert_eq!(coll.craft_cases.iter().map(|c| c.slug.as_str()).collect::<Vec<_>>(), expected);
}

/// No case to buy in the creator's own collection, in a collection that is no longer live, or when the creator is inactive.
#[tokio::test]
async fn no_buyable_case_for_the_creator_off_live_or_inactive_creator() {
    let ctx = setup().await;
    let mine = ctx.eco.get_collection(&ctx.demo.creator_user_id, &ctx.demo.series_slug).await.unwrap();
    assert!(mine.buy_cases.is_empty());
    // In review: the collection itself is a 404 for another member (a_collection_in_review_is_only_for_its_creator).
    for status in ["ARCHIVED", "SUSPENDED"] {
        ctx.exec(&format!(r#"UPDATE "Series" SET "status" = '{status}'"#)).await;
        assert!(ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap().buy_cases.is_empty(), "{status}");
    }
    ctx.exec(r#"UPDATE "Series" SET "status" = 'LIVE'"#).await;
    assert_eq!(ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap().buy_cases.len(), 1);
    ctx.exec(r#"UPDATE "Creator" SET "active" = false"#).await;
    assert!(ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await.unwrap().buy_cases.is_empty());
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

/// Authorization audit: a collection in review can't be opened by another member; its creator still sees it.
#[tokio::test]
async fn a_collection_in_review_is_only_for_its_creator() {
    let ctx = setup().await;
    ctx.exec(r#"UPDATE "Series" SET "status" = 'IN_REVIEW'"#).await;
    assert_eq!(code(ctx.eco.get_collection(&ctx.user, &ctx.demo.series_slug).await), ErrorCode::NOT_FOUND);
    assert!(ctx.eco.get_collection(&ctx.demo.creator_user_id, &ctx.demo.series_slug).await.is_ok());
}
