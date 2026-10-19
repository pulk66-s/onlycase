//! # Feature: finding creators and drops
//!
//! - **Creator search**: by handle (`@handle`) or display name, case-insensitive; only active creators with a
//!   published (LIVE or ARCHIVED) collection; 20 results at most, by name.
//! - **Public creator pages** (`/creators`, `/creators/<handle>`, no account needed): only a creator whose shop is open,
//!   whose page is on, whose account is in good standing and who has a collection on sale; text only (never a storage
//!   key or an email); demo creators ("[Bot] …") are flagged so search engines skip them.
//! - **Recommendations**: unfinished collections first, then creators the member opens from, then what is trending
//!   (members who paid in the last 30 days, each counted once) or new; never the member's own drops.
//!
//! ## What is tested
//! `creator::search_creators`, `public_creators::{list_public_creators, get_public_creator, set_public_page}`,
//! `recommendations::recommend_cases` (src/creator.rs, src/public_creators.rs, src/recommendations.rs): every test of
//! `creator-search.test.ts`, `public-creators.test.ts` and the database part of `recommendations.test.ts`.
//!
//! ## How
//! The demo collection of `test-support` ("Golden Hour" by lunarivera), extra creators written in SQL, real purchases
//! through the economy service. Free openings (referral credits, not ported yet) are made as 0 € "referral" purchases
//! dealt by the economy service, which is what `openWithReferralCredits` records.

mod common;

use catalog::creator::{disable_creator, search_creators};
use catalog::public_creators::{get_public_creator, list_public_creators, set_public_page, BOT_PREFIX};
use catalog::recommendations::{recommend_cases, RecoReason};
use common::*;
use economy::Economy;
use platform::ErrorCode;
use test_support::{create_demo_series, create_user, NewUser};

/// The demo collection, plus a creator with only a draft ("lunadraft").
async fn discovery_setup() -> (Ctx, String) {
    let ctx = setup().await;
    let demo = create_demo_series(&ctx.p.pool, "", None).await;
    let u = create_user(&ctx.p.pool, NewUser { email: "draft@test.local", username: "lunadraft", age_verified: true, ..Default::default() }).await;
    exec(&ctx, &format!(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ('draftc', '{u}', 'lunadraft', 'Luna Draft')"#)).await;
    exec(&ctx, r#"INSERT INTO "Series" ("id", "creatorId", "slug", "title", "status", "shardConfig", "rarities") SELECT 'ds', 'draftc', 'draft', 'Draft', 'DRAFT', "shardConfig", "rarities" FROM "Series" LIMIT 1"#).await;
    (ctx, demo.creator_user_id)
}

fn handles(hits: &[catalog::creator::CreatorHit]) -> Vec<&str> {
    hits.iter().map(|h| h.handle.as_str()).collect()
}

/* ---------- search ---------- */

/// Port of "finds by handle or display name, ignoring case and the @".
#[tokio::test]
async fn search_finds_by_handle_or_name_ignoring_case_and_the_at_sign() {
    let (ctx, _) = discovery_setup().await;
    assert_eq!(handles(&search_creators(&ctx.p, "LUNARIVERA").await.unwrap()), vec!["lunarivera"]);
    assert_eq!(handles(&search_creators(&ctx.p, "@rivera").await.unwrap()), vec!["lunarivera"]);
    assert_eq!(handles(&search_creators(&ctx.p, "luna r").await.unwrap()), vec!["lunarivera"]);
    let hit = &search_creators(&ctx.p, "luna").await.unwrap()[0];
    assert_eq!((hit.display_name.as_str(), hit.verified, hit.series_count), ("[Bot] Luna Rivera", true, 1));
}

/// Port of "hides creators with no published series or disabled ones" (an ARCHIVED collection still counts).
#[tokio::test]
async fn search_hides_creators_without_published_collections_or_disabled() {
    let (ctx, luna) = discovery_setup().await;
    assert_eq!(search_creators(&ctx.p, "luna").await.unwrap().len(), 1);
    assert!(search_creators(&ctx.p, "draft").await.unwrap().is_empty());
    exec(&ctx, r#"UPDATE "Series" SET "status" = 'ARCHIVED' WHERE "id" = 'ds'"#).await;
    assert_eq!(handles(&search_creators(&ctx.p, "draft").await.unwrap()), vec!["lunadraft"]);
    disable_creator(&ctx.p, &luna).await.unwrap();
    assert!(search_creators(&ctx.p, "rivera").await.unwrap().is_empty());
}

/// Port of "with no term, lists visible creators; no results if nothing matches"; 20 at most, ordered by name.
#[tokio::test]
async fn search_without_a_term_lists_visible_creators_by_name() {
    let (ctx, _) = discovery_setup().await;
    assert_eq!(search_creators(&ctx.p, "").await.unwrap().len(), 1);
    assert_eq!(search_creators(&ctx.p, "   @").await.unwrap().len(), 1);
    assert!(search_creators(&ctx.p, "zzz").await.unwrap().is_empty());
    for i in 0..25 {
        create_demo_series(&ctx.p.pool, &format!("_{i:02}"), None).await;
    }
    let all = search_creators(&ctx.p, "").await.unwrap();
    assert_eq!(all.len(), 20);
    let mut sorted = all.clone();
    sorted.sort_by(|a, b| a.display_name.cmp(&b.display_name).then(a.handle.cmp(&b.handle)));
    assert_eq!(all, sorted);
}

/* ---------- public pages ---------- */

/// Port of "shows a creator with a collection on sale: collections, rarities and drops, never a storage key".
#[tokio::test]
async fn a_public_page_shows_collections_rarities_and_drops_never_a_storage_key() {
    let (ctx, _) = discovery_setup().await;
    exec(&ctx, r#"UPDATE "Creator" SET "displayName" = 'Luna Rivera' WHERE "handle" = 'lunarivera'"#).await;
    let c = get_public_creator(&ctx.p, "LunaRivera").await.unwrap();
    assert_eq!((c.handle.as_str(), c.demo, c.verified), ("lunarivera", false, true));
    assert!(!c.series.is_empty() && !c.series[0].cases.is_empty());
    assert_eq!(c.photo_count, c.series[0].tiers.iter().map(|t| t.count).sum::<usize>());
    assert_eq!(c.photo_count, 18);
    assert!(c.series[0].has_bonus);
    assert_eq!(c.from_cents, c.series.iter().flat_map(|s| s.cases.iter().map(|x| x.price_cents)).min());
    assert_eq!(c.updated_at, Some(c.series[0].created_at));
    let text = serde_json::to_string(&c).unwrap();
    for secret in ["storageKey", "coverKey", "userId", "email", "golden-hour/"] {
        assert!(!text.contains(secret), "{secret}");
    }
    assert_eq!(list_public_creators(&ctx.p).await.unwrap().iter().map(|x| x.handle.as_str()).collect::<Vec<_>>(), vec!["lunarivera"]);
    let item = &list_public_creators(&ctx.p).await.unwrap()[0];
    assert_eq!((item.series_count, item.photo_count, item.demo), (1, 18, false));
}

/// Port of "has no page for a creator without a collection on sale" (also: a LIVE collection without active drop).
#[tokio::test]
async fn no_page_without_a_collection_on_sale() {
    let (ctx, _) = discovery_setup().await;
    assert_eq!(code(get_public_creator(&ctx.p, "lunadraft").await), ErrorCode::NOT_FOUND);
    assert_eq!(code(get_public_creator(&ctx.p, "nobody").await), ErrorCode::NOT_FOUND);
    exec(&ctx, r#"UPDATE "Case" SET "active" = false"#).await;
    assert_eq!(code(get_public_creator(&ctx.p, "lunarivera").await), ErrorCode::NOT_FOUND);
    assert!(list_public_creators(&ctx.p).await.unwrap().is_empty());
}

/// Port of "disappears when the creator switches it off, closes the shop or is banned" (or deletes the account).
#[tokio::test]
async fn the_page_disappears_when_switched_off_closed_banned_or_deleted() {
    let (ctx, luna) = discovery_setup().await;
    set_public_page(&ctx.p, &luna, false).await.unwrap();
    assert_eq!(code(get_public_creator(&ctx.p, "lunarivera").await), ErrorCode::NOT_FOUND);
    set_public_page(&ctx.p, &luna, true).await.unwrap();
    assert_eq!(get_public_creator(&ctx.p, "lunarivera").await.unwrap().handle, "lunarivera");
    for column in ["bannedAt", "deletedAt"] {
        exec(&ctx, &format!(r#"UPDATE "User" SET "{column}" = now() WHERE "id" = '{luna}'"#)).await;
        assert!(list_public_creators(&ctx.p).await.unwrap().is_empty(), "{column}");
        exec(&ctx, &format!(r#"UPDATE "User" SET "{column}" = NULL WHERE "id" = '{luna}'"#)).await;
    }
    disable_creator(&ctx.p, &luna).await.unwrap();
    assert_eq!(code(get_public_creator(&ctx.p, "lunarivera").await), ErrorCode::NOT_FOUND);
    // Someone who is not a creator has no page to switch.
    assert_eq!(code(set_public_page(&ctx.p, &ctx.buyer, true).await), ErrorCode::NOT_FOUND);
}

/// Port of "flags demo creators so they are kept out of search engines"; verified creators are listed first.
#[tokio::test]
async fn demo_creators_are_flagged_and_verified_ones_come_first() {
    let (ctx, _) = discovery_setup().await;
    assert!(get_public_creator(&ctx.p, "lunarivera").await.unwrap().demo); // "[Bot] Luna Rivera"
    assert!(list_public_creators(&ctx.p).await.unwrap()[0].demo);
    assert!(BOT_PREFIX == "[Bot] ");
    create_demo_series(&ctx.p.pool, "_b", None).await;
    exec(&ctx, r#"UPDATE "Creator" SET "kycVerifiedAt" = NULL, "displayName" = 'Aaa' WHERE "handle" = 'lunarivera_b'"#).await;
    let order: Vec<String> = list_public_creators(&ctx.p).await.unwrap().into_iter().map(|c| c.handle).collect();
    assert_eq!(order, vec!["lunarivera", "lunarivera_b"]);
}

/* ---------- recommendations ---------- */

async fn buyer(ctx: &Ctx, name: &str) -> String {
    let id = create_user(&ctx.p.pool, NewUser { email: &format!("{name}@test.local"), username: name, age_verified: true, withdrawal_waived: true, email_verified: true, weekly_spend_limit_cents: Some(50_000) }).await;
    Economy::new(ctx.p.clone()).set_client_seed(&id, &format!("{name}-seed")).await.unwrap();
    id
}

/// A free opening as `openWithReferralCredits` records it: a 0 € "referral" purchase, dealt at once.
async fn free_opening(ctx: &Ctx, user: &str, case_slug: &str) {
    let id = format!("ref-{user}");
    exec(ctx, &format!(
        r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "status", "paidAt")
           SELECT '{id}', '{user}', "id", 1, 0, 'referral', '{id}', 'PAID', now() FROM "Case" WHERE "slug" = '{case_slug}'"#
    )).await;
    Economy::new(ctx.p.clone()).fulfill_purchase(&id).await.unwrap();
}

/// Port of "works for a brand-new user and suggests the collection after a first opening".
#[tokio::test]
async fn recommendations_for_a_new_member_then_continue_after_a_first_opening() {
    let (ctx, _) = discovery_setup().await;
    let user = buyer(&ctx, "r").await;
    assert!(!recommend_cases(&ctx.p, &user, 6).await.unwrap().is_empty());
    open(&ctx, 1, "golden-hour", &user).await.unwrap();
    let after = recommend_cases(&ctx.p, &user, 6).await.unwrap();
    assert_eq!(after[0].market.slug, "golden-hour");
    assert!(matches!(after[0].reason, RecoReason::Continue { owned: 1, total: 18 }));
    let json = serde_json::to_value(&after[0]).unwrap();
    assert_eq!((json["slug"].clone(), json["reason"]["kind"].clone()), (serde_json::json!("golden-hour"), serde_json::json!("continue")));
}

/// Port of "trends on the members who paid, not on free openings or on one member opening a lot".
#[tokio::test]
async fn trending_counts_paying_members_not_free_openings() {
    let (ctx, _) = discovery_setup().await;
    for s in ["-one", "-two", "-free"] {
        create_demo_series(&ctx.p.pool, s, None).await;
    }
    exec(&ctx, r#"UPDATE "Case" SET "createdAt" = now() - interval '100 days'"#).await; // nothing is "new"
    let whale = buyer(&ctx, "whale").await;
    for _ in 0..3 {
        open(&ctx, 1, "golden-hour-one", &whale).await.unwrap();
    }
    for name in ["b1", "b2"] {
        let b = buyer(&ctx, name).await;
        open(&ctx, 1, "golden-hour-two", &b).await.unwrap();
    }
    for name in ["f1", "f2", "f3"] {
        let f = buyer(&ctx, name).await;
        free_opening(&ctx, &f, "golden-hour-free").await;
    }
    let viewer = buyer(&ctx, "viewer").await;
    let recos: Vec<(String, String)> = recommend_cases(&ctx.p, &viewer, 10)
        .await
        .unwrap()
        .into_iter()
        .filter(|r| r.market.slug.starts_with("golden-hour-"))
        .map(|r| (r.market.slug, serde_json::to_value(&r.reason).unwrap()["kind"].as_str().unwrap().to_string()))
        .collect();
    assert_eq!(recos, vec![("golden-hour-two".into(), "trending".into()), ("golden-hour-one".into(), "trending".into()), ("golden-hour-free".into(), "new".into())]);
}

/// A creator is never recommended their own drops, and a finished collection is never suggested.
#[tokio::test]
async fn own_drops_and_finished_collections_are_never_recommended() {
    let (ctx, luna) = discovery_setup().await;
    assert!(recommend_cases(&ctx.p, &luna, 6).await.unwrap().iter().all(|r| r.market.slug != "golden-hour"));
    let user = buyer(&ctx, "fan").await;
    exec(&ctx, &format!(r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") SELECT '{user}', "id", 1, 'DRAW' FROM "Photo" WHERE "isBonus" = false"#)).await;
    assert!(recommend_cases(&ctx.p, &user, 6).await.unwrap().is_empty());

}
