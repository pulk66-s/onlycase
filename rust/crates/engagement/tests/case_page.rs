//! # Feature: the case page
//!
//! `GET /api/cases/{slug}` shows the drop (price, bundle, on sale or not, opening effects normalised), its collection
//! (photo count, cover), its creator, each rarity with its base and real (pity included) rate and photo count, the teaser
//! photos (never hidden ones), the pity rules, the top and guaranteed tiers, and the open plans. A signed-in viewer also
//! gets their pity and spending, a summary of their collection, their subscriptions and streak rewards with credits on
//! this drop, their referral credits (0 on their own drop), and whether they may report the collection (on public view
//! and not theirs). A draft collection is not found.
//!
//! ## What is tested
//! `case_page::case_page` (src/case_page.rs), the composition of `src/app/api/cases/[slug]/route.ts`.
//!
//! ## How
//! The demo collection; viewer state written in SQL or through the services; the JSON compared field by field.

mod common;

use common::{code, setup, user};
use engagement::case_page::case_page;
use platform::ErrorCode;
use serde_json::{json, Value};

/// Signed out: the drop, its odds and teasers; no personal data, empty credits.
#[tokio::test]
async fn signed_out_the_page_shows_the_drop_and_its_odds() {
    let ctx = setup().await;
    let page = case_page(&ctx.p, &ctx.demo.case_slug, None).await.unwrap();
    assert_eq!(page["case"], json!({ "slug": "golden-hour", "name": "Case Golden Hour", "active": true, "priceCents": 299, "bundlePriceCents": 2690, "currency": "EUR", "openingFx": null }));
    assert_eq!(page["series"], json!({ "slug": "golden-hour", "title": "Golden Hour", "description": null, "photoCount": 18, "coverUrl": null, "canReport": false }));
    assert_eq!(page["creator"], json!({ "handle": "lunarivera", "displayName": "[Bot] Luna Rivera" }));
    let rarities = page["rarities"].as_array().unwrap();
    assert_eq!(rarities.iter().map(|r| r["photoCount"].as_i64().unwrap()).collect::<Vec<_>>(), vec![7, 5, 3, 2, 1]);
    assert_eq!(rarities[0]["baseRate"], json!(0.6));
    assert!((rarities[4]["consolidatedRate"].as_f64().unwrap() - 0.018).abs() < 0.002);
    assert_eq!(page["previews"].as_array().unwrap().len(), 3);
    assert_eq!(page["previews"][0]["rarity"], json!({ "key": "COMMON", "label": "Common", "color": "#9aa5b1" }));
    assert!(page["previews"][0]["previewUrl"].as_str().unwrap().ends_with("/preview"));
    assert_eq!(page["pity"], json!({ "softStart": 75, "softStep": 0.06, "hard": 90, "rareEvery": 10, "rareFrom": 2 }));
    assert_eq!(page["topTier"], json!({ "label": "Legendary", "color": "#f5b301" }));
    assert_eq!(page["guaranteeTier"], json!({ "label": "Rare", "color": "#3b82f6" }));
    for k in ["me", "collection"] {
        assert_eq!(page[k], Value::Null);
    }
    assert_eq!((page["plans"].clone(), page["subscriptions"].clone(), page["streakRewards"].clone(), page["referralCredits"].clone()), (json!([]), json!([]), json!([]), json!(0)));
}

/// Signed in: pity and spending, the collection summary, the credits that open this drop, the referral credits.
#[tokio::test]
async fn signed_in_the_page_adds_the_viewer_state() {
    let ctx = setup().await;
    ctx.buy(&ctx.fan, 1).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "referralCredits" = 2 WHERE "id" = '{}'"#, ctx.fan)).await;
    let page = case_page(&ctx.p, &ctx.demo.case_slug, Some(&user(&ctx, &ctx.fan).await)).await.unwrap();
    assert_eq!(page["me"]["weeklySpentCents"], json!(299));
    assert!(page["me"]["pity"]["sinceLegendary"].is_i64());
    assert_eq!(page["collection"]["owned"], json!(1));
    assert_eq!(page["collection"]["total"], json!(18));
    assert_eq!(page["collection"]["series"]["slug"], json!("golden-hour"));
    assert_eq!(page["collection"]["completedAt"], Value::Null);
    assert_eq!(page["referralCredits"], json!(2));
    assert_eq!(page["series"]["canReport"], json!(true));
    // On their own drop, a creator's referral credits don't apply.
    ctx.exec(&format!(r#"UPDATE "User" SET "referralCredits" = 4 WHERE "id" = '{}'"#, ctx.demo.creator_user_id)).await;
    let own = case_page(&ctx.p, &ctx.demo.case_slug, Some(&user(&ctx, &ctx.demo.creator_user_id).await)).await.unwrap();
    assert_eq!(own["referralCredits"], json!(0));
    // Nor can they report their own collection; nobody can report a suspended one.
    assert_eq!(own["series"]["canReport"], json!(false));
    ctx.exec(&format!(r#"UPDATE "Series" SET "status" = 'SUSPENDED' WHERE "id" = '{}'"#, ctx.demo.series_id)).await;
    let suspended = case_page(&ctx.p, &ctx.demo.case_slug, Some(&user(&ctx, &ctx.fan).await)).await.unwrap();
    assert_eq!(suspended["series"]["canReport"], json!(false));
}

/// Hidden teasers are left out; an unavailable drop says so; opening effects are normalised (invalid → null); a draft
/// or unknown drop is NOT_FOUND.
#[tokio::test]
async fn teasers_availability_effects_and_drafts() {
    let ctx = setup().await;
    ctx.exec(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "number" = 1"#).await;
    ctx.exec(r#"UPDATE "Creator" SET "active" = false"#).await;
    ctx.exec(r#"UPDATE "Case" SET "openingFx" = '{"nonsense": true}'"#).await;
    let page = case_page(&ctx.p, &ctx.demo.case_slug, None).await.unwrap();
    assert_eq!(page["previews"].as_array().unwrap().len(), 2);
    assert_eq!(page["case"]["active"], json!(false));
    assert!(page["case"]["openingFx"].is_object(), "unknown keys are dropped, defaults filled: {}", page["case"]["openingFx"]);
    ctx.exec(r#"UPDATE "Case" SET "openingFx" = '{"steps": 3}'"#).await;
    assert_eq!(case_page(&ctx.p, &ctx.demo.case_slug, None).await.unwrap()["case"]["openingFx"], Value::Null);
    ctx.exec(r#"UPDATE "Series" SET "status" = 'DRAFT'"#).await;
    assert_eq!(code(case_page(&ctx.p, &ctx.demo.case_slug, None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(case_page(&ctx.p, "nope", None).await), ErrorCode::NOT_FOUND);
}

/// A photo added to the live collection and waiting for a moderator is not on the page: neither in the photo counts
/// nor as a teaser.
#[tokio::test]
async fn photos_waiting_for_review_are_left_out() {
    let ctx = setup().await;
    ctx.exec(r#"UPDATE "Photo" SET "pendingAt" = now() WHERE "number" IN (1, 8)"#).await;
    let page = case_page(&ctx.p, &ctx.demo.case_slug, None).await.unwrap();
    assert_eq!(page["series"]["photoCount"], 16);
    assert_eq!(page["rarities"].as_array().unwrap().iter().map(|r| r["photoCount"].as_i64().unwrap()).collect::<Vec<_>>(), vec![6, 4, 3, 2, 1]);
    assert_eq!(page["previews"].as_array().unwrap().len(), 2);
}

/// Authorization audit: a collection submitted for review hasn't been approved yet, so its case page is a 404 for a visitor
/// and for another member (a link shared before the review), and stays visible to its creator and the moderators.
#[tokio::test]
async fn a_collection_in_review_is_only_for_its_creator_and_moderators() {
    let ctx = setup().await;
    ctx.exec(r#"UPDATE "Series" SET "status" = 'IN_REVIEW'"#).await;
    let slug = &ctx.demo.case_slug;
    assert_eq!(code(case_page(&ctx.p, slug, None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(case_page(&ctx.p, slug, Some(&user(&ctx, &ctx.fan).await)).await), ErrorCode::NOT_FOUND);
    assert!(case_page(&ctx.p, slug, Some(&user(&ctx, &ctx.demo.creator_user_id).await)).await.is_ok());
    let admin = ctx.admin("admin@test.local", "admin").await;
    assert!(case_page(&ctx.p, slug, Some(&user(&ctx, &admin).await)).await.is_ok());
}
