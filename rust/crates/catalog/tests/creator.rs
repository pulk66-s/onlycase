//! # Feature: the creator studio
//!
//! A member with a verified age turns creator mode on (terms accepted, unique handle). They create collections, upload
//! photos (60 at most, one bonus, up to 6 blurred teasers), define the rarities, set up drops (price between 0.99 € and
//! 99.99 €, bundle of 10 between 5 and 10 units; odds suggested from the photos or typed in, with configurable pity),
//! then submit the collection for review (rights attested, KYC unless the flag is off, 5 photos, a drop, no
//! inconsistent odds). Once submitted the photos and rarities are frozen; once a drop has sold its odds are frozen,
//! while the price, the name, availability, the teasers and the opening effects stay editable. Turning creator mode off
//! takes everything off sale without touching what buyers own.
//!
//! ## What is tested
//! `catalog::creator` (src/creator.rs): every test of `src/server/creator.test.ts`, then each refusal of each function.
//!
//! ## How
//! A fresh database per test (`common::setup`), real images generated with the `image` crate, real purchases through
//! the economy service. Approval by a moderator is simulated in SQL (`common::approve`); the state is read back in SQL.

mod common;

use std::collections::BTreeMap;

use catalog::creator::{
    self, create_case, create_series, delete_case, delete_photo, delete_series, disable_creator, enable_creator, get_studio, list_marketplace, publish_series, set_rarities,
    update_case, update_photo, update_series, withdraw_series, AddPhotoMeta, CaseInput, EnableCreatorInput, PityInput, TierInput, UpdateCaseInput, UpdatePhotoInput,
};
use catalog::opening_fx::empty_opening_fx;
use common::*;
use economy::Economy;
use platform::ErrorCode;
use serde_json::{json, Value};
use test_support::{create_user, NewUser};

const PITY_OFF: PityInput = PityInput { top_hard: None, guarantee_every: None, guarantee_from: 1.0 };

fn enable(handle: &str, name: &str, terms: bool) -> EnableCreatorInput {
    EnableCreatorInput { handle: handle.into(), display_name: name.into(), bio: None, accept_terms: terms }
}

fn case(name: &str, price: f64, bundle: f64) -> CaseInput {
    CaseInput { name: name.into(), price_cents: price, bundle_price_cents: bundle, rates: None, pity: None }
}

fn tier(key: Option<&str>, label: &str, color: &str, shards: f64) -> TierInput {
    TierInput { key: key.map(str::to_string), label: label.into(), color: color.into(), shards }
}

fn fx_theme(i: usize) -> Value {
    let g: Value = serde_json::from_str(include_str!("golden.json")).unwrap();
    g["themes"][i]["fx"].clone()
}

async fn role(ctx: &Ctx, user: &str) -> String {
    scalar_str(ctx, &format!(r#"SELECT "role"::text FROM "User" WHERE "id" = '{user}'"#)).await
}

/* ---------- creator mode ---------- */

/// Port of "is enabled with the terms and a verified identity (mock), and disables without touching collections".
#[tokio::test]
async fn creator_mode_is_enabled_with_terms_and_disabled_without_touching_collections() {
    let ctx = setup().await;
    assert_eq!(code(enable_creator(&ctx.p, &ctx.buyer, enable("x", "X", false)).await), ErrorCode::CONSENT_REQUIRED);
    assert_eq!(code(enable_creator(&ctx.p, &ctx.buyer, enable("Not Valid", "Xx", true)).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(enable_creator(&ctx.p, &ctx.buyer, enable("lea_x", "Another", true)).await), ErrorCode::HANDLE_TAKEN);
    let minor = create_user(&ctx.p.pool, NewUser { email: "m@test.local", username: "m", ..Default::default() }).await;
    assert_eq!(code(enable_creator(&ctx.p, &minor, enable("mm", "Mm", true)).await), ErrorCode::AGE_NOT_VERIFIED);

    let studio = get_studio(&ctx.p, &ctx.creator).await.unwrap();
    let c = studio.creator.unwrap();
    assert_eq!((c.handle.as_str(), c.active, c.kyc_verified), ("lea_x", true, true));
    assert_eq!(role(&ctx, &ctx.creator).await, "CREATOR");

    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "RARE", "EPIC"], false).await;
    let (case_id, _) = create_case(&ctx.p, &ctx.creator, &s, case("Standard", 300.0, 2500.0)).await.unwrap();
    publish_live(&ctx, &s).await;
    assert_eq!(list_marketplace(&ctx.p).await.unwrap().len(), 1);

    let slug = case_slug(&ctx, &case_id).await;
    open(&ctx, 1, &slug, &ctx.buyer).await.unwrap();
    disable_creator(&ctx.p, &ctx.creator).await.unwrap();
    assert!(list_marketplace(&ctx.p).await.unwrap().is_empty());
    assert_eq!(role(&ctx, &ctx.creator).await, "USER");
    assert_eq!(code(open(&ctx, 1, &slug, &ctx.buyer).await), ErrorCode::CASE_UNAVAILABLE);
    assert_eq!(scalar_i64(&ctx, &format!(r#"SELECT count(*) FROM "InventoryItem" WHERE "userId" = '{}'"#, ctx.buyer)).await, 1);

    enable_creator(&ctx.p, &ctx.creator, enable("ignored", "Lea 2", true)).await.unwrap();
    assert_eq!(get_studio(&ctx.p, &ctx.creator).await.unwrap().creator.unwrap().handle, "lea_x"); // same profile found again
    assert!(list_marketplace(&ctx.p).await.unwrap().is_empty()); // drops stay off until reactivated by hand
}

/// The handle is trimmed and lowercased; the display name is trimmed (2 to 40 characters); the bio trimmed and cut at 300.
#[tokio::test]
async fn enabling_normalises_handle_name_and_bio() {
    let ctx = setup().await;
    let long_bio = format!("  {}  ", "b".repeat(350));
    enable_creator(&ctx.p, &ctx.buyer, EnableCreatorInput { handle: "  Bob_9 ".into(), display_name: "  Bob  ".into(), bio: Some(long_bio), accept_terms: true }).await.unwrap();
    let (handle, name, bio): (String, String, Option<String>) =
        sqlx::query_as(r#"SELECT "handle", "displayName", "bio" FROM "Creator" WHERE "userId" = $1"#).bind(&ctx.buyer).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!((handle.as_str(), name.as_str(), bio.map(|b| b.len())), ("bob_9", "Bob", Some(300)));
    for bad in ["x", " y ", &"z".repeat(41)] {
        let r = enable_creator(&ctx.p, &ctx.buyer, EnableCreatorInput { handle: "ignored".into(), display_name: bad.into(), bio: None, accept_terms: true }).await;
        assert_eq!(code(r), ErrorCode::INVALID_INPUT, "{bad:?}");
    }
    // An empty bio is stored as null.
    enable_creator(&ctx.p, &ctx.buyer, EnableCreatorInput { handle: "x".into(), display_name: "Bob".into(), bio: Some("   ".into()), accept_terms: true }).await.unwrap();
    let bio: Option<String> = sqlx::query_scalar(r#"SELECT "bio" FROM "Creator" WHERE "userId" = $1"#).bind(&ctx.buyer).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!(bio, None);
}

/// Without `KYC_VERIFICATION=mock` (or in production) a new creator is not verified; an ADMIN keeps their role.
#[tokio::test]
async fn kyc_is_only_mocked_in_development_and_admins_keep_their_role() {
    let ctx = setup_with(|s| s.without("KYC_VERIFICATION")).await;
    let studio = get_studio(&ctx.p, &ctx.creator).await.unwrap();
    assert!(!studio.creator.unwrap().kyc_verified);
    let prod = setup_with(|s| s.with("NODE_ENV", "production").with("SEED_MASTER_KEY", &"a".repeat(64))).await;
    assert!(!get_studio(&prod.p, &prod.creator).await.unwrap().creator.unwrap().kyc_verified);

    exec(&ctx, &format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, ctx.buyer)).await;
    enable_creator(&ctx.p, &ctx.buyer, enable("admin_c", "Admin", true)).await.unwrap();
    assert_eq!(role(&ctx, &ctx.buyer).await, "ADMIN");
}

/// With the `ageVerification` flag off, an unverified member may become a creator.
#[tokio::test]
async fn the_age_check_follows_the_age_verification_flag() {
    let ctx = setup().await;
    set_flag(&ctx, "ageVerification", false).await;
    let minor = create_user(&ctx.p.pool, NewUser { email: "m@test.local", username: "m", ..Default::default() }).await;
    enable_creator(&ctx.p, &minor, enable("mm_x", "Mm", true)).await.unwrap();
}

/// Disabling creator mode also withdraws the creator's subscription plans; a member who never was a creator is a no-op.
#[tokio::test]
async fn disabling_withdraws_plans_and_is_a_no_op_for_non_creators() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON"], false).await;
    let (case_id, _) = create_case(&ctx.p, &ctx.creator, &s, case("Std", 300.0, 2500.0)).await.unwrap();
    exec(&ctx, &format!(
        r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "priceCents", "intervalDays", "casesPerInterval")
           SELECT 'plan', "id", '{case_id}', 'Monthly', 999, 30, 4 FROM "Creator" WHERE "userId" = '{}'"#, ctx.creator)).await;
    disable_creator(&ctx.p, &ctx.creator).await.unwrap();
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "SubscriptionPlan" WHERE "active" = true"#).await, 0);
    disable_creator(&ctx.p, &ctx.buyer).await.unwrap();
    assert_eq!(role(&ctx, &ctx.buyer).await, "USER");
}

/* ---------- collections, prices, publication ---------- */

/// Port of "validates prices": below 0.99 €, above 99.99 €, a bundle dearer than 10 units or cheaper than 5.
#[tokio::test]
async fn validates_prices() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON"], false).await;
    for (a, b) in [(50.0, 400.0), (20000.0, 100000.0), (300.0, 3500.0), (300.0, 1000.0), (300.5, 2700.0)] {
        assert_eq!(code(create_case(&ctx.p, &ctx.creator, &s, case("Test", a, b)).await), ErrorCode::INVALID_PRICE, "{a} {b}");
    }
    create_case(&ctx.p, &ctx.creator, &s, case("Test", 300.0, 2700.0)).await.unwrap();
    let err = create_case(&ctx.p, &ctx.creator, &s, case("Test", 50.0, 400.0)).await.unwrap_err();
    assert_eq!(err.message(), "The price of one opening must be between 0.99 € and 99.99 €.");
}

/// Port of "requires enough photos, a draw, the attestation, then freezes the collection".
#[tokio::test]
async fn publishing_requires_photos_a_drop_and_the_attestation_then_freezes() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "RARE"], false).await;
    let err = publish_series(&ctx.p, &ctx.creator, &s, true).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::SERIES_NOT_READY), "At least 5 collectible photos are required (excluding the bonus).".into()));
    creator::add_photo(&ctx.p, &ctx.creator, &s, png(7), meta("", "COMMON")).await.unwrap();
    creator::add_photo(&ctx.p, &ctx.creator, &s, png(8), meta("", "UNCOMMON")).await.unwrap();
    let err = publish_series(&ctx.p, &ctx.creator, &s, true).await.unwrap_err();
    assert_eq!(err.message(), "Define at least one draw (price) before publishing.");
    create_case(&ctx.p, &ctx.creator, &s, case("Tirage", 200.0, 1800.0)).await.unwrap();
    assert_eq!(code(publish_series(&ctx.p, &ctx.creator, &s, false).await), ErrorCode::CONSENT_REQUIRED);
    publish_live(&ctx, &s).await;

    let photo = photos(&ctx, &s).await[0].0.clone();
    let rarity = UpdatePhotoInput { rarity: Some("LEGENDARY".into()), ..Default::default() };
    assert_eq!(code(update_photo(&ctx.p, &ctx.creator, &photo, rarity).await), ErrorCode::SERIES_LOCKED);
    // A photo added after publication waits for a moderator (see "photos added after publication").
    let (late, _) = creator::add_photo(&ctx.p, &ctx.creator, &s, png(9), AddPhotoMeta::default()).await.unwrap();
    let pending: Option<chrono::NaiveDateTime> = sqlx::query_scalar(r#"SELECT "pendingAt" FROM "Photo" WHERE "id" = $1"#).bind(&late).fetch_one(&ctx.p.pool).await.unwrap();
    assert!(pending.is_some());
    update_photo(&ctx.p, &ctx.creator, &photo, UpdatePhotoInput { title: Some("New title".into()), ..Default::default() }).await.unwrap();
    assert_eq!(code(publish_series(&ctx.p, &ctx.creator, &s, true).await), ErrorCode::SERIES_LOCKED); // already live
}

/// Submission sets IN_REVIEW, the attestation date and clears the moderator's note; a collection sent back to draft
/// can be submitted again.
#[tokio::test]
async fn submission_goes_in_review_and_clears_the_review_note() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "RARE", "LEGENDARY"], false).await;
    let (case_id, _) = create_case(&ctx.p, &ctx.creator, &s, case("Standard", 500.0, 4500.0)).await.unwrap();
    publish_series(&ctx.p, &ctx.creator, &s, true).await.unwrap();
    let studio = get_studio(&ctx.p, &ctx.creator).await.unwrap();
    assert_eq!((studio.series[0].status.as_str(), studio.series[0].rights_attested), ("IN_REVIEW", true));
    let in_review = creator::add_photo(&ctx.p, &ctx.creator, &s, png(50), meta("late", "COMMON")).await.unwrap_err();
    assert_eq!((in_review.code(), in_review.message()), (Some(ErrorCode::SERIES_LOCKED), "This collection is being reviewed: withdraw it from review to change it.".into()));
    assert_eq!(code(open(&ctx, 1, &case_slug(&ctx, &case_id).await, &ctx.buyer).await), ErrorCode::CASE_UNAVAILABLE);

    // A moderator's rejection (moderation service) sends it back to draft with a reason.
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'DRAFT', "reviewNote" = 'Photo 3 shows no consent' WHERE "id" = '{s}'"#)).await;
    assert_eq!(get_studio(&ctx.p, &ctx.creator).await.unwrap().series[0].review_note.as_deref(), Some("Photo 3 shows no consent"));
    publish_series(&ctx.p, &ctx.creator, &s, true).await.unwrap();
    let studio = get_studio(&ctx.p, &ctx.creator).await.unwrap();
    assert_eq!((studio.series[0].status.as_str(), studio.series[0].review_note.clone()), ("IN_REVIEW", None));
    approve(&ctx, &s).await;
    open(&ctx, 1, &case_slug(&ctx, &case_id).await, &ctx.buyer).await.unwrap();
}

/// Port of "blocks submission without KYC, unless the kycVerification flag is off".
#[tokio::test]
async fn submission_needs_kyc_unless_the_flag_is_off() {
    let ctx = setup().await;
    exec(&ctx, &format!(r#"UPDATE "Creator" SET "kycVerifiedAt" = NULL WHERE "userId" = '{}'"#, ctx.creator)).await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "RARE", "EPIC"], false).await;
    create_case(&ctx.p, &ctx.creator, &s, case("Tirage", 200.0, 1800.0)).await.unwrap();
    assert_eq!(code(publish_series(&ctx.p, &ctx.creator, &s, true).await), ErrorCode::KYC_REQUIRED);
    set_flag(&ctx, "kycVerification", false).await;
    publish_series(&ctx.p, &ctx.creator, &s, true).await.unwrap();
    assert_eq!(get_studio(&ctx.p, &ctx.creator).await.unwrap().series[0].status, "IN_REVIEW");
}

/// Port of "rejects files that are not images".
#[tokio::test]
async fn rejects_files_that_are_not_images() {
    let ctx = setup().await;
    let (s, _) = create_series(&ctx.p, &ctx.creator, "Test", None).await.unwrap();
    assert_eq!(code(creator::add_photo(&ctx.p, &ctx.creator, &s, b"<?php echo 1; ?>".to_vec(), AddPhotoMeta::default()).await), ErrorCode::INVALID_IMAGE);
    assert_eq!(code(creator::add_photo(&ctx.p, &ctx.creator, &s, Vec::new(), AddPhotoMeta::default()).await), ErrorCode::INVALID_IMAGE);
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "Photo""#).await, 0);
}

/// Port of "a creator only touches their own items".
#[tokio::test]
async fn a_creator_only_touches_their_own_items() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "RARE"], false).await;
    let other = new_user(&ctx.p, "o@test.local", "otherc").await;
    enable_creator(&ctx.p, &other, enable("other_c", "Other", true)).await.unwrap();
    let photo = photos(&ctx, &s).await[0].0.clone();
    let (case_id, _) = create_case(&ctx.p, &ctx.creator, &s, case("Mine", 300.0, 2500.0)).await.unwrap();
    assert_eq!(code(update_photo(&ctx.p, &other, &photo, UpdatePhotoInput { title: Some("stolen".into()), ..Default::default() }).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(delete_photo(&ctx.p, &other, &photo).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(create_case(&ctx.p, &other, &s, case("Intrus", 300.0, 2500.0)).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(update_case(&ctx.p, &other, &case_id, UpdateCaseInput::default()).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(delete_case(&ctx.p, &other, &case_id).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(update_series(&ctx.p, &other, &s, Some("Nope"), None, None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(delete_series(&ctx.p, &other, &s).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(publish_series(&ctx.p, &ctx.buyer, &s, true).await), ErrorCode::CREATOR_REQUIRED);
    disable_creator(&ctx.p, &other).await.unwrap();
    let err = create_series(&ctx.p, &other, "Again", None).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::CREATOR_REQUIRED), "Enable your creator account to continue.".into()));
}

/// Titles 2 to 60 characters (trimmed); description trimmed, cut at 500, empty = null; `null` clears it, absent keeps it.
#[tokio::test]
async fn collection_titles_and_descriptions() {
    let ctx = setup().await;
    for bad in ["x", "  y  ", &"z".repeat(61)] {
        assert_eq!(code(create_series(&ctx.p, &ctx.creator, bad, None).await), ErrorCode::INVALID_INPUT, "{bad:?}");
    }
    let (s, slug) = create_series(&ctx.p, &ctx.creator, "  Été à Paris !  ", Some(&format!(" {} ", "d".repeat(600)))).await.unwrap();
    assert!(slug.starts_with("ete-a-paris-") && slug.len() == "ete-a-paris-".len() + 6, "{slug}");
    let row = || async {
        sqlx::query_as::<_, (String, Option<String>, String)>(r#"SELECT "title", "description", "status"::text FROM "Series" WHERE "id" = $1"#).bind(&s).fetch_one(&ctx.p.pool).await.unwrap()
    };
    let (title, description, status) = row().await;
    assert_eq!((title.as_str(), description.map(|d| d.len()), status.as_str()), ("Été à Paris !", Some(500), "DRAFT"));
    update_series(&ctx.p, &ctx.creator, &s, Some(" New "), None, None).await.unwrap();
    assert_eq!(row().await.0, "New");
    assert!(row().await.1.is_some());
    update_series(&ctx.p, &ctx.creator, &s, None, Some(None), None).await.unwrap();
    assert_eq!(row().await.1, None);
    assert_eq!(code(update_series(&ctx.p, &ctx.creator, &s, Some("a"), None, None).await), ErrorCode::INVALID_INPUT);
    // A title made only of symbols still gets a slug.
    let (_, slug) = create_series(&ctx.p, &ctx.creator, "!!!", None).await.unwrap();
    assert!(slug.starts_with("serie-"), "{slug}");
}

/// Card combat consent (`combatAllowed`): off by default; only the collection's creator switches it; the date is kept while
/// unchanged and cleared when off; the studio shows it.
#[tokio::test]
async fn only_the_creator_allows_card_combat() {
    let ctx = setup().await;
    let (s, _) = create_series(&ctx.p, &ctx.creator, "Combat", None).await.unwrap();
    let at = || async { sqlx::query_scalar::<_, Option<chrono::NaiveDateTime>>(r#"SELECT "combatAllowedAt" FROM "Series" WHERE "id" = $1"#).bind(&s).fetch_one(&ctx.p.pool).await.unwrap() };
    assert_eq!(at().await, None);
    assert_eq!(code(update_series(&ctx.p, &ctx.buyer, &s, None, None, Some(true)).await), ErrorCode::CREATOR_REQUIRED);
    let other = new_user(&ctx.p, "o2@test.local", "otherc2").await;
    enable_creator(&ctx.p, &other, enable("other_c2", "Other", true)).await.unwrap();
    assert_eq!(code(update_series(&ctx.p, &other, &s, None, None, Some(true)).await), ErrorCode::NOT_FOUND);
    assert_eq!(at().await, None);
    update_series(&ctx.p, &ctx.creator, &s, None, None, Some(true)).await.unwrap();
    let first = at().await;
    assert!(first.is_some());
    update_series(&ctx.p, &ctx.creator, &s, Some("Combat 2"), None, Some(true)).await.unwrap();
    assert_eq!(at().await, first);
    update_series(&ctx.p, &ctx.creator, &s, Some("Combat 3"), None, None).await.unwrap();
    assert_eq!(at().await, first);
    let studio = serde_json::to_value(creator::get_studio(&ctx.p, &ctx.creator).await.unwrap()).unwrap();
    assert_eq!(studio["series"][0]["combatAllowed"], true);
    update_series(&ctx.p, &ctx.creator, &s, None, None, Some(false)).await.unwrap();
    assert_eq!(at().await, None);
    // Every real switch is recorded (a refused try or an unchanged value records nothing): collection, creator, who, on/off.
    let creator_id: String = sqlx::query_scalar(r#"SELECT "creatorId" FROM "Series" WHERE "id" = $1"#).bind(&s).fetch_one(&ctx.p.pool).await.unwrap();
    let log: Vec<(String, String, String, bool, chrono::NaiveDateTime)> =
        sqlx::query_as(r#"SELECT "seriesId", "creatorId", "userId", "allowed", "createdAt" FROM "CombatConsent" ORDER BY "createdAt", "allowed" DESC"#).fetch_all(&ctx.p.pool).await.unwrap();
    assert_eq!(
        log.iter().map(|(a, b, c, d, _)| (a.clone(), b.clone(), c.clone(), *d)).collect::<Vec<_>>(),
        vec![(s.clone(), creator_id.clone(), ctx.creator.clone(), true), (s.clone(), creator_id, ctx.creator.clone(), false)]
    );
    assert_eq!(Some(log[0].4), first);
}

/// A draft without purchases is deleted with its photos, drops and files; not once submitted or once it has sold.
#[tokio::test]
async fn deleting_a_collection() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "RARE"], false).await;
    create_case(&ctx.p, &ctx.creator, &s, case("Std", 300.0, 2500.0)).await.unwrap();
    creator::set_cover(&ctx.p, &ctx.creator, &s, png(3)).await.unwrap();
    let files = |dir: &str| std::fs::read_dir(ctx.storage.path().join(dir)).map(|d| d.count()).unwrap_or(0);
    assert_eq!((files("photos"), files("covers")), (4, 1)); // 2 originals + 2 thumbnails
    delete_series(&ctx.p, &ctx.creator, &s).await.unwrap();
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "Series""#).await + scalar_i64(&ctx, r#"SELECT count(*) FROM "Photo""#).await, 0);
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "Case""#).await, 0);
    assert_eq!((files("photos"), files("covers")), (0, 0));

    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "RARE", "EPIC"], false).await;
    let (case_id, _) = create_case(&ctx.p, &ctx.creator, &s, case("Std", 300.0, 2500.0)).await.unwrap();
    // Purchases are checked after the draft status: a draft with a (pending) purchase is refused.
    let eco = Economy::new(ctx.p.clone());
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'LIVE' WHERE "id" = '{s}'"#)).await;
    eco.create_purchase(economy::purchases::CreatePurchase { user_id: &ctx.buyer, case_slug: &case_slug(&ctx, &case_id).await, quantity: 1, idempotency_key: "pending-key-1", provider: "mock" }).await.unwrap();
    assert_eq!(code(delete_series(&ctx.p, &ctx.creator, &s).await), ErrorCode::SERIES_LOCKED);
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'DRAFT' WHERE "id" = '{s}'"#)).await;
    let err = delete_series(&ctx.p, &ctx.creator, &s).await.unwrap_err();
    assert_eq!(err.message(), "This collection already has purchases.");
}

/// A new cover replaces the old file; the cover key is stored.
#[tokio::test]
async fn setting_a_cover_replaces_the_old_file() {
    let ctx = setup().await;
    let (s, _) = create_series(&ctx.p, &ctx.creator, "Covers", None).await.unwrap();
    creator::set_cover(&ctx.p, &ctx.creator, &s, png(1)).await.unwrap();
    let first = scalar_str(&ctx, &format!(r#"SELECT "coverKey" FROM "Series" WHERE "id" = '{s}'"#)).await;
    creator::set_cover(&ctx.p, &ctx.creator, &s, png(2)).await.unwrap();
    let second = scalar_str(&ctx, &format!(r#"SELECT "coverKey" FROM "Series" WHERE "id" = '{s}'"#)).await;
    assert_ne!(first, second);
    assert!(!ctx.storage.path().join(&first).exists());
    assert!(ctx.storage.path().join(&second).exists());
    assert_eq!(code(creator::set_cover(&ctx.p, &ctx.creator, &s, b"nope".to_vec()).await), ErrorCode::INVALID_IMAGE);
}

/* ---------- photos ---------- */

/// Numbering 1, 2, 3…; empty title → "Photo n"; title trimmed and cut at 60; default rarity = the most common; the
/// bonus takes the rarest; unknown rarity refused; one bonus at most; 60 photos at most.
#[tokio::test]
async fn adding_photos() {
    let ctx = setup().await;
    let (s, _) = create_series(&ctx.p, &ctx.creator, "Photos", None).await.unwrap();
    let (_, n1) = creator::add_photo(&ctx.p, &ctx.creator, &s, png(1), AddPhotoMeta::default()).await.unwrap();
    let long = format!(" {} ", "t".repeat(70));
    let (_, n2) = creator::add_photo(&ctx.p, &ctx.creator, &s, png(2), AddPhotoMeta { title: Some(long), ..Default::default() }).await.unwrap();
    let (_, n3) = creator::add_photo(&ctx.p, &ctx.creator, &s, png(3), AddPhotoMeta { title: Some("B".into()), rarity: Some("COMMON".into()), is_bonus: Some(true) }).await.unwrap();
    assert_eq!((n1, n2, n3), (1, 2, 3));
    let rows: Vec<(String, String, bool)> =
        sqlx::query_as(r#"SELECT "title", "rarity", "isBonus" FROM "Photo" WHERE "seriesId" = $1 ORDER BY "number""#).bind(&s).fetch_all(&ctx.p.pool).await.unwrap();
    assert_eq!(rows[0], ("Photo 1".into(), "COMMON".into(), false));
    assert_eq!(rows[1].0.len(), 60);
    assert_eq!((rows[2].1.as_str(), rows[2].2), ("LEGENDARY", true));
    let bonus = AddPhotoMeta { is_bonus: Some(true), ..Default::default() };
    let err = creator::add_photo(&ctx.p, &ctx.creator, &s, png(4), bonus).await.unwrap_err();
    assert_eq!(err.message(), "There can only be one bonus photo per collection.");
    let err = creator::add_photo(&ctx.p, &ctx.creator, &s, png(4), meta("x", "NOPE")).await.unwrap_err();
    assert_eq!(err.message(), "Unknown rarity for this collection.");
    // Refusals happen before the file is stored.
    assert_eq!(std::fs::read_dir(ctx.storage.path().join("photos")).unwrap().count(), 6);

    exec(&ctx, &format!(
        r#"INSERT INTO "Photo" ("id", "seriesId", "number", "title", "rarity", "storageKey") SELECT gen_random_uuid()::text, '{s}', n, 'x', 'COMMON', 'k' FROM generate_series(10, 66) n"#
    )).await;
    let err = creator::add_photo(&ctx.p, &ctx.creator, &s, png(5), AddPhotoMeta::default()).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), "A collection can hold at most 60 photos.".into()));
}

/// Concurrent uploads to one collection get distinct numbers (a clash on the unique number is retried).
#[tokio::test]
async fn concurrent_uploads_get_distinct_numbers() {
    let ctx = setup().await;
    let (s, _) = create_series(&ctx.p, &ctx.creator, "Race", None).await.unwrap();
    let tasks: Vec<_> = (0..4)
        .map(|i| {
            let (p, creator, s) = (ctx.p.clone(), ctx.creator.clone(), s.clone());
            tokio::spawn(async move { creator::add_photo(&p, &creator, &s, png(i), AddPhotoMeta::default()).await })
        })
        .collect();
    let mut numbers = Vec::new();
    for t in tasks {
        numbers.push(t.await.unwrap().unwrap().1);
    }
    numbers.sort();
    assert_eq!(numbers, vec![1, 2, 3, 4]);
}

/// Editing photos: an empty title keeps the old one; bonus moves to the rarest rarity and is unique; the rarity of a
/// bonus photo is not changed; delete only in a draft (with its files).
#[tokio::test]
async fn editing_and_deleting_photos() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "RARE", "EPIC"], false).await;
    let ph = photos(&ctx, &s).await;
    update_photo(&ctx.p, &ctx.creator, &ph[0].0, UpdatePhotoInput { title: Some("   ".into()), ..Default::default() }).await.unwrap();
    assert_eq!(scalar_str(&ctx, &format!(r#"SELECT "title" FROM "Photo" WHERE "id" = '{}'"#, ph[0].0)).await, "P0");
    update_photo(&ctx.p, &ctx.creator, &ph[0].0, UpdatePhotoInput { is_bonus: Some(true), rarity: Some("RARE".into()), ..Default::default() }).await.unwrap();
    let (rarity, bonus): (String, bool) = sqlx::query_as(r#"SELECT "rarity", "isBonus" FROM "Photo" WHERE "id" = $1"#).bind(&ph[0].0).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!((rarity.as_str(), bonus), ("LEGENDARY", true)); // a bonus ignores the rarity sent with it
    let again = update_photo(&ctx.p, &ctx.creator, &ph[1].0, UpdatePhotoInput { is_bonus: Some(true), ..Default::default() }).await;
    assert_eq!(code(again), ErrorCode::INVALID_INPUT);
    update_photo(&ctx.p, &ctx.creator, &ph[0].0, UpdatePhotoInput { rarity: Some("EPIC".into()), ..Default::default() }).await.unwrap();
    assert_eq!(scalar_str(&ctx, &format!(r#"SELECT "rarity" FROM "Photo" WHERE "id" = '{}'"#, ph[0].0)).await, "LEGENDARY"); // still a bonus
    update_photo(&ctx.p, &ctx.creator, &ph[0].0, UpdatePhotoInput { is_bonus: Some(false), rarity: Some("EPIC".into()), ..Default::default() }).await.unwrap();
    assert_eq!(scalar_str(&ctx, &format!(r#"SELECT "rarity" FROM "Photo" WHERE "id" = '{}'"#, ph[0].0)).await, "EPIC");

    let key = ph[2].2.clone();
    delete_photo(&ctx.p, &ctx.creator, &ph[2].0).await.unwrap();
    assert!(!ctx.storage.path().join(&key).exists());
    assert_eq!(code(delete_photo(&ctx.p, &ctx.creator, &ph[2].0).await), ErrorCode::NOT_FOUND);
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'IN_REVIEW' WHERE "id" = '{s}'"#)).await;
    assert_eq!(code(delete_photo(&ctx.p, &ctx.creator, &ph[1].0).await), ErrorCode::SERIES_LOCKED);
}

/// Port of "lets the creator pick a limited number of teasers, even after publication".
#[tokio::test]
async fn teasers_are_limited_but_stay_editable_after_publication() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "RARE", "EPIC", "EPIC", "EPIC", "EPIC"], false).await;
    let ph = photos(&ctx, &s).await;
    let teaser = |on: bool| UpdatePhotoInput { is_preview: Some(on), ..Default::default() };
    for p in &ph[..6] {
        update_photo(&ctx.p, &ctx.creator, &p.0, teaser(true)).await.unwrap();
    }
    let err = update_photo(&ctx.p, &ctx.creator, &ph[6].0, teaser(true)).await.unwrap_err();
    assert_eq!(err.message(), "At most 6 photos can be used as a preview.");
    update_photo(&ctx.p, &ctx.creator, &ph[0].0, teaser(false)).await.unwrap();
    update_photo(&ctx.p, &ctx.creator, &ph[6].0, teaser(true)).await.unwrap();
    // Setting the same value again is not counted against the limit.
    update_photo(&ctx.p, &ctx.creator, &ph[6].0, teaser(true)).await.unwrap();
    assert_eq!(code(update_photo(&ctx.p, &ctx.buyer, &ph[7].0, teaser(true)).await), ErrorCode::CREATOR_REQUIRED);

    create_case(&ctx.p, &ctx.creator, &s, case("Standard", 300.0, 2500.0)).await.unwrap();
    publish_live(&ctx, &s).await;
    update_photo(&ctx.p, &ctx.creator, &ph[6].0, teaser(false)).await.unwrap();
    update_photo(&ctx.p, &ctx.creator, &ph[0].0, teaser(true)).await.unwrap();
    assert_eq!(get_studio(&ctx.p, &ctx.creator).await.unwrap().series[0].photos.iter().filter(|p| p.is_preview).count(), 6);
}

/* ---------- rarities and odds ---------- */

/// Port of "the creator defines their rarities (name, color, shards) and changes their number; photos follow".
#[tokio::test]
async fn rarities_are_defined_by_the_creator_and_photos_follow() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "RARE", "LEGENDARY"], false).await;
    let tiers = vec![tier(Some("COMMON"), "Basic", "#aaaaaa", 1.0), tier(None, "Silver", "#c0c0c0", 4.0), tier(Some("LEGENDARY"), "Solid gold", "#ffd700", 50.0)];
    let err = set_rarities(&ctx.p, &ctx.creator, &s, &tiers, &BTreeMap::new()).await.unwrap_err();
    assert_eq!(err.message(), "Some photos still use the \"Rare\" rarity: pick another rarity for them.");
    let reassign = BTreeMap::from([("RARE".to_string(), "SILVER".to_string())]);
    assert!(set_rarities(&ctx.p, &ctx.creator, &s, &tiers, &reassign).await.unwrap()); // 5 → 3 tiers: odds reset
    let (rarities, shards): (Value, Value) = sqlx::query_as(r#"SELECT "rarities", "shardConfig" FROM "Series" WHERE "id" = $1"#).bind(&s).fetch_one(&ctx.p.pool).await.unwrap();
    let keys: Vec<&str> = rarities.as_array().unwrap().iter().map(|t| t["key"].as_str().unwrap()).collect();
    assert_eq!(keys, vec!["COMMON", "SILVER", "LEGENDARY"]);
    assert_eq!(photos(&ctx, &s).await.iter().map(|p| p.1.as_str()).collect::<Vec<_>>(), vec!["COMMON", "COMMON", "COMMON", "SILVER", "LEGENDARY"]);
    assert_eq!(shards, json!({ "perDuplicate": [1, 4, 50] }));
    let same_name = vec![tiers[0].clone(), tier(None, "Basic", "#123456", 2.0)];
    assert_eq!(code(set_rarities(&ctx.p, &ctx.creator, &s, &same_name, &BTreeMap::new()).await), ErrorCode::INVALID_INPUT);
    let first = photos(&ctx, &s).await[0].0.clone();
    assert_eq!(code(update_photo(&ctx.p, &ctx.creator, &first, UpdatePhotoInput { rarity: Some("UNKNOWN".into()), ..Default::default() }).await), ErrorCode::INVALID_INPUT);
}

/// Port of "changing the number of rarities resets the draws' rates to their defaults"; same layout keeps them.
#[tokio::test]
async fn changing_the_layout_of_rarities_resets_the_odds() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "RARE"], false).await;
    let (c, _) = create_case(&ctx.p, &ctx.creator, &s, case("Tirage", 200.0, 1800.0)).await.unwrap();
    assert_eq!(draw_config(&ctx, &c).await.rates.len(), 5);
    let two = vec![tier(Some("COMMON"), "A", "#111111", 1.0), tier(Some("B"), "B", "#222222", 5.0)];
    let reassign = BTreeMap::from([("RARE".to_string(), "B".to_string())]);
    assert!(set_rarities(&ctx.p, &ctx.creator, &s, &two, &reassign).await.unwrap());
    assert_eq!(draw_config(&ctx, &c).await.rates.len(), 2);
    // Same keys in the same order (names, colors, shards changed): odds untouched.
    update_case(&ctx.p, &ctx.creator, &c, UpdateCaseInput { rates: Some(vec![30.0, 70.0]), pity: Some(PITY_OFF), ..Default::default() }).await.unwrap();
    let renamed = vec![tier(Some("COMMON"), "Basic", "#111111", 2.0), tier(Some("B"), "Shiny", "#333333", 9.0)];
    assert!(!set_rarities(&ctx.p, &ctx.creator, &s, &renamed, &BTreeMap::new()).await.unwrap());
    assert!((draw_config(&ctx, &c).await.rates[0] - 0.3).abs() < 1e-12);
}

/// Keys: a valid unused key is kept; a missing, invalid or duplicate one is made from the label; 2 to 7 rarities; the
/// message gives the bounds. A draft only.
#[tokio::test]
async fn rarity_keys_and_bounds() {
    let ctx = setup().await;
    let (s, _) = create_series(&ctx.p, &ctx.creator, "Keys", None).await.unwrap();
    let tiers = vec![tier(Some("bad key!"), "Ünder dog", "#111111", 1.0), tier(Some("FOO"), "x", "#222222", 2.0), tier(Some("FOO"), "  Foo  ", "#333333", 3.0)];
    set_rarities(&ctx.p, &ctx.creator, &s, &tiers, &BTreeMap::new()).await.unwrap();
    let rarities: Value = sqlx::query_scalar(r#"SELECT "rarities" FROM "Series" WHERE "id" = $1"#).bind(&s).fetch_one(&ctx.p.pool).await.unwrap();
    let got: Vec<(&str, &str)> = rarities.as_array().unwrap().iter().map(|t| (t["key"].as_str().unwrap(), t["label"].as_str().unwrap())).collect();
    assert_eq!(got, vec![("UNDER_DOG", "Ünder dog"), ("FOO", "x"), ("FOO_2", "Foo")]);
    let one = vec![tier(None, "Only", "#111111", 1.0)];
    let err = set_rarities(&ctx.p, &ctx.creator, &s, &one, &BTreeMap::new()).await.unwrap_err();
    assert_eq!(err.message(), "Rarities: 2 to 7, each with a unique name, a color and shards per duplicate.");
    for bad in [vec![tier(None, "A", "red", 1.0), tier(None, "B", "#000000", 1.0)], vec![tier(None, "A", "#000000", 0.0), tier(None, "B", "#000000", 1.0)]] {
        assert_eq!(code(set_rarities(&ctx.p, &ctx.creator, &s, &bad, &BTreeMap::new()).await), ErrorCode::INVALID_INPUT);
    }
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'LIVE' WHERE "id" = '{s}'"#)).await;
    assert_eq!(code(set_rarities(&ctx.p, &ctx.creator, &s, &tiers, &BTreeMap::new()).await), ErrorCode::SERIES_LOCKED);
}

/// Port of "free rates per draw: sum 100%, no photo without a rate and no rate without a photo".
#[tokio::test]
async fn free_rates_per_drop() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "UNCOMMON", "UNCOMMON"], false).await;
    set_rarities(&ctx.p, &ctx.creator, &s, &[tier(Some("COMMON"), "Common", "#9aa5b1", 1.0), tier(Some("UNCOMMON"), "Special", "#22c55e", 3.0)], &BTreeMap::new()).await.unwrap();
    let with_rates = |name: &str, rates: Vec<f64>, price: f64, bundle: f64| CaseInput { name: name.into(), price_cents: price, bundle_price_cents: bundle, rates: Some(rates), pity: Some(PITY_OFF) };
    let err = create_case(&ctx.p, &ctx.creator, &s, with_rates("Libre", vec![70.0, 20.0], 200.0, 1800.0)).await.unwrap_err();
    assert_eq!(err.message(), "Rates must total 100 % (currently 90.00 %).");
    let (c, _) = create_case(&ctx.p, &ctx.creator, &s, with_rates("Libre", vec![30.0, 70.0], 200.0, 1800.0)).await.unwrap();
    let cfg = draw_config(&ctx, &c).await;
    assert!((cfg.rates[0] - 0.3).abs() < 1e-9 && (cfg.rates[1] - 0.7).abs() < 1e-9);
    create_case(&ctx.p, &ctx.creator, &s, with_rates("Premium", vec![10.0, 90.0], 900.0, 8000.0)).await.unwrap();
    update_case(&ctx.p, &ctx.creator, &c, UpdateCaseInput { rates: Some(vec![50.0, 50.0]), pity: Some(PITY_OFF), ..Default::default() }).await.unwrap();
    publish_live(&ctx, &s).await;
    let studio = get_studio(&ctx.p, &ctx.creator).await.unwrap();
    assert_eq!(studio.series[0].cases.iter().map(|x| x.rates_percent.clone()).collect::<Vec<_>>(), vec![vec![50.0, 50.0], vec![10.0, 90.0]]);
    let err = update_case(&ctx.p, &ctx.creator, &c, UpdateCaseInput { rates: Some(vec![0.05, 99.95]), pity: Some(PITY_OFF), ..Default::default() }).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::SERIES_NOT_READY), "\"Common\" has photos but a rate below 0.1%: they would never come up.".into()));

    let slug = case_slug(&ctx, &c).await;
    for _ in 0..4 {
        open(&ctx, 10, &slug, &ctx.buyer).await.unwrap();
    }
    let rarities: Vec<String> = sqlx::query_scalar(r#"SELECT DISTINCT "rarity" FROM "Opening" WHERE "caseId" = $1 ORDER BY 1"#).bind(&c).fetch_all(&ctx.p.pool).await.unwrap();
    assert_eq!(rarities, vec!["COMMON", "UNCOMMON"]);
    let frozen = update_case(&ctx.p, &ctx.creator, &c, UpdateCaseInput { rates: Some(vec![20.0, 80.0]), pity: Some(PITY_OFF), ..Default::default() }).await;
    assert_eq!(code(frozen), ErrorCode::SERIES_LOCKED);
    update_case(&ctx.p, &ctx.creator, &c, UpdateCaseInput { price_cents: Some(250.0), bundle_price_cents: Some(2000.0), ..Default::default() }).await.unwrap();
}

/// Port of "refuses to publish if a draw's rates no longer match the photos, and accepts after correction".
#[tokio::test]
async fn publication_refuses_odds_that_no_longer_match_the_photos() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "COMMON"], false).await;
    let (c, _) = create_case(&ctx.p, &ctx.creator, &s, case("Default", 200.0, 1800.0)).await.unwrap(); // suggested: 100% common
    creator::add_photo(&ctx.p, &ctx.creator, &s, png(50), meta("", "RARE")).await.unwrap(); // added afterwards: 0%
    let err = publish_series(&ctx.p, &ctx.creator, &s, true).await.unwrap_err();
    assert_eq!(err.message(), "Default: \"Rare\" has photos but a rate below 0.1%: they would never come up.");
    let studio = get_studio(&ctx.p, &ctx.creator).await.unwrap();
    assert!(!studio.series[0].cases[0].issues.is_empty());
    let sug = &studio.series[0].suggested;
    let pity = PityInput {
        top_hard: sug.pity.top_hard.map(|x| x as f64),
        guarantee_every: sug.pity.guarantee_every.map(|x| x as f64),
        guarantee_from: sug.pity.guarantee_from as f64,
    };
    update_case(&ctx.p, &ctx.creator, &c, UpdateCaseInput { rates: Some(sug.rates_percent.clone()), pity: Some(pity), ..Default::default() }).await.unwrap();
    publish_live(&ctx, &s).await;
}

/// A drop created on a live collection must already be consistent (SERIES_NOT_READY with the first problem).
#[tokio::test]
async fn a_drop_added_to_a_live_collection_must_be_consistent() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "RARE"], false).await;
    create_case(&ctx.p, &ctx.creator, &s, case("First", 200.0, 1800.0)).await.unwrap();
    publish_live(&ctx, &s).await;
    let mut bad = case("Second", 200.0, 1800.0);
    bad.rates = Some(vec![100.0, 0.0, 0.0, 0.0, 0.0]);
    bad.pity = Some(PITY_OFF);
    let err = create_case(&ctx.p, &ctx.creator, &s, bad).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::SERIES_NOT_READY), "\"Rare\" has photos but a rate below 0.1%: they would never come up.".into()));
    create_case(&ctx.p, &ctx.creator, &s, case("Suggested", 200.0, 1800.0)).await.unwrap(); // suggested odds are consistent
}

/// Port of "configurable pity: highest rarity guaranteed at N openings".
#[tokio::test]
async fn configurable_pity_guarantees_the_top_rarity_at_n() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "LEGENDARY"], false).await;
    set_rarities(&ctx.p, &ctx.creator, &s, &[tier(Some("COMMON"), "Common", "#9aa5b1", 1.0), tier(Some("LEGENDARY"), "Jackpot", "#f5b301", 100.0)], &BTreeMap::new()).await.unwrap();
    let input = CaseInput { name: "Short pity".into(), price_cents: 200.0, bundle_price_cents: 1800.0, rates: Some(vec![99.9, 0.1]), pity: Some(PityInput { top_hard: Some(12.0), guarantee_every: None, guarantee_from: 1.0 }) };
    let (c, _) = create_case(&ctx.p, &ctx.creator, &s, input).await.unwrap();
    publish_live(&ctx, &s).await;
    assert_eq!(draw_config(&ctx, &c).await.pity.hard, 12);
    let slug = case_slug(&ctx, &c).await;
    open(&ctx, 10, &slug, &ctx.buyer).await.unwrap();
    open(&ctx, 10, &slug, &ctx.buyer).await.unwrap();
    let first: Option<i32> = sqlx::query_scalar(r#"SELECT min("nonce") FROM "Opening" WHERE "caseId" = $1 AND "rarity" = 'LEGENDARY'"#).bind(&c).fetch_one(&ctx.p.pool).await.unwrap();
    assert!(first.unwrap() <= 11);
}

/// Odds typed in: one rate per rarity, positive rates, guarantees within bounds, rates and pity sent together.
#[tokio::test]
async fn typed_in_odds_are_validated() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON"], false).await;
    let (c, _) = create_case(&ctx.p, &ctx.creator, &s, case("Std", 300.0, 2500.0)).await.unwrap();
    let up = |rates: Option<Vec<f64>>, pity: Option<PityInput>| UpdateCaseInput { rates, pity, ..Default::default() };
    for (input, message) in [
        (up(Some(vec![50.0, 50.0]), Some(PITY_OFF)), "One rate per rarity is required."),
        (up(Some(vec![-1.0, 101.0, 0.0, 0.0, 0.0]), Some(PITY_OFF)), "Rates must be positive."),
        (up(Some(vec![100.0, 0.0, 0.0, 0.0, 0.0]), Some(PityInput { top_hard: Some(9.0), ..PITY_OFF })), "The highest-rarity guarantee must be between 10 and 1000 openings."),
        (up(Some(vec![100.0, 0.0, 0.0, 0.0, 0.0]), Some(PityInput { guarantee_every: Some(1.0), ..PITY_OFF })), "The “rare or better” guarantee must be between 2 and 1000 openings."),
        (up(Some(vec![100.0, 0.0, 0.0, 0.0, 0.0]), Some(PityInput { guarantee_every: Some(10.0), guarantee_from: 2.0, ..PITY_OFF })), "Invalid pity: the “rare or better” guarantee must cover at least one intermediate rarity with a rate > 0."),
        (up(Some(vec![100.0, 0.0, 0.0, 0.0, 0.0]), None), "Send the rates and the pity together."),
        (up(None, Some(PITY_OFF)), "Send the rates and the pity together."),
    ] {
        let err = update_case(&ctx.p, &ctx.creator, &c, input).await.unwrap_err();
        assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), message.to_string()));
    }
}

/// Drop names 2 to 60 characters (trimmed); `active` switches it off sale; a drop with purchases or a plan cannot be deleted.
#[tokio::test]
async fn drop_names_availability_and_deletion() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON"], false).await;
    assert_eq!(code(create_case(&ctx.p, &ctx.creator, &s, case(" x ", 300.0, 2500.0)).await), ErrorCode::INVALID_INPUT);
    let (c, slug) = create_case(&ctx.p, &ctx.creator, &s, case("  Trimmed  ", 300.0, 2500.0)).await.unwrap();
    assert!(slug.starts_with("trimmed-"));
    assert_eq!(scalar_str(&ctx, &format!(r#"SELECT "name" FROM "Case" WHERE "id" = '{c}'"#)).await, "Trimmed");
    let err = update_case(&ctx.p, &ctx.creator, &c, UpdateCaseInput { name: Some("y".into()), ..Default::default() }).await.unwrap_err();
    assert_eq!(err.message(), "Draw name: 2 to 60 characters.");
    update_case(&ctx.p, &ctx.creator, &c, UpdateCaseInput { name: Some(" Renamed ".into()), active: Some(false), ..Default::default() }).await.unwrap();
    let (name, active): (String, bool) = sqlx::query_as(r#"SELECT "name", "active" FROM "Case" WHERE "id" = $1"#).bind(&c).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!((name.as_str(), active), ("Renamed", false));
    // A new price alone is checked against the stored bundle.
    let err = update_case(&ctx.p, &ctx.creator, &c, UpdateCaseInput { price_cents: Some(100.0), ..Default::default() }).await.unwrap_err();
    assert_eq!(err.message(), "The bundle of 10 cannot cost more than 10 single openings.");

    exec(&ctx, &format!(
        r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "priceCents", "intervalDays", "casesPerInterval")
           SELECT 'plan', "id", '{c}', 'Monthly', 999, 30, 4 FROM "Creator" WHERE "userId" = '{}'"#, ctx.creator)).await;
    let err = delete_case(&ctx.p, &ctx.creator, &c).await.unwrap_err();
    assert_eq!(err.message(), "A subscription gives openings of this draw: delete or withdraw the subscription first.");
    exec(&ctx, r#"DELETE FROM "SubscriptionPlan""#).await;
    delete_case(&ctx.p, &ctx.creator, &c).await.unwrap();
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "Case""#).await, 0);
}

/* ---------- drops sold ---------- */

/// Port of "several draws for the same collection, purchasable at will; you cannot buy your own".
#[tokio::test]
async fn several_drops_per_collection_and_sales_figures() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "UNCOMMON", "RARE", "EPIC"], true).await;
    let (a, _) = create_case(&ctx.p, &ctx.creator, &s, case("Petit tirage", 100.0, 900.0)).await.unwrap();
    let (b, _) = create_case(&ctx.p, &ctx.creator, &s, case("Gros tirage", 1000.0, 9000.0)).await.unwrap();
    publish_live(&ctx, &s).await;
    let mut names: Vec<String> = list_marketplace(&ctx.p).await.unwrap().into_iter().map(|m| m.name).collect();
    names.sort();
    assert_eq!(names, vec!["Gros tirage", "Petit tirage"]);
    let (sa, sb) = (case_slug(&ctx, &a).await, case_slug(&ctx, &b).await);
    assert_eq!(open(&ctx, 1, &sa, &ctx.buyer).await.unwrap().openings.len(), 1);
    assert_eq!(open(&ctx, 10, &sb, &ctx.buyer).await.unwrap().openings.len(), 10);
    let amounts: Vec<i32> = sqlx::query_scalar(r#"SELECT "amountCents" FROM "Purchase" ORDER BY "createdAt""#).fetch_all(&ctx.p.pool).await.unwrap();
    assert_eq!(amounts, vec![100, 9000]);
    Economy::new(ctx.p.clone()).set_client_seed(&ctx.creator, "ma-graine").await.unwrap();
    assert_eq!(code(open(&ctx, 1, &sa, &ctx.creator).await), ErrorCode::OWN_CASE);

    update_case(&ctx.p, &ctx.creator, &a, UpdateCaseInput { price_cents: Some(150.0), bundle_price_cents: Some(1200.0), ..Default::default() }).await.unwrap();
    assert_eq!(scalar_i64(&ctx, &format!(r#"SELECT "priceCents"::bigint FROM "Case" WHERE "id" = '{a}'"#)).await, 150);
    update_case(&ctx.p, &ctx.creator, &a, UpdateCaseInput { active: Some(false), ..Default::default() }).await.unwrap();
    assert_eq!(code(open(&ctx, 1, &sa, &ctx.buyer).await), ErrorCode::CASE_UNAVAILABLE);
    let err = delete_case(&ctx.p, &ctx.creator, &b).await.unwrap_err();
    assert_eq!(err.message(), "This draw already has purchases: deactivate it instead of deleting it.");

    let studio = get_studio(&ctx.p, &ctx.creator).await.unwrap();
    let stats = studio.series[0].cases.iter().find(|x| x.id == b).unwrap();
    // 80 % of 90 € excluding VAT (75 €): 60 € (on the price incl. VAT it was 72 €).
    assert_eq!((stats.purchases, stats.openings, stats.gross_cents, stats.creator_share_cents, stats.locked), (1, 10, 9000, 6000, true));
}

/// Port of "draw verification works on a creator collection".
#[tokio::test]
async fn draw_verification_works_on_a_creator_collection() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "UNCOMMON", "RARE", "EPIC"], false).await;
    let (c, _) = create_case(&ctx.p, &ctx.creator, &s, case("Verifiable", 200.0, 1800.0)).await.unwrap();
    publish_live(&ctx, &s).await;
    let slug = case_slug(&ctx, &c).await;
    open(&ctx, 10, &slug, &ctx.buyer).await.unwrap();
    open(&ctx, 10, &slug, &ctx.buyer).await.unwrap();
    let report = Economy::new(ctx.p.clone()).rotate_seed(&ctx.buyer).await.unwrap();
    assert_eq!(report.checked, 20);
    assert!(report.mismatches.is_empty() && report.photo_mismatches.is_empty());
}

/// Port of "publishes with only photos in the first rarity and a price, re-syncing the suggested odds".
#[tokio::test]
async fn simple_flow_resyncs_the_suggested_odds() {
    let ctx = setup().await;
    let (s, _) = create_series(&ctx.p, &ctx.creator, "Quick set", None).await.unwrap();
    let (c, _) = create_case(&ctx.p, &ctx.creator, &s, case("Quick set", 299.0, 2691.0)).await.unwrap();
    for i in 0..5 {
        creator::add_photo(&ctx.p, &ctx.creator, &s, png(i), meta(&format!("P{i}"), "COMMON")).await.unwrap();
    }
    assert_eq!(code(publish_series(&ctx.p, &ctx.creator, &s, true).await), ErrorCode::SERIES_NOT_READY);
    let sug = get_studio(&ctx.p, &ctx.creator).await.unwrap().series[0].suggested.clone();
    assert_eq!(sug.rates_percent, vec![100.0, 0.0, 0.0, 0.0, 0.0]);
    let pity = PityInput { top_hard: sug.pity.top_hard.map(|x| x as f64), guarantee_every: sug.pity.guarantee_every.map(|x| x as f64), guarantee_from: sug.pity.guarantee_from as f64 };
    let input = UpdateCaseInput { price_cents: Some(299.0), bundle_price_cents: Some(2691.0), rates: Some(sug.rates_percent.clone()), pity: Some(pity), ..Default::default() };
    update_case(&ctx.p, &ctx.creator, &c, input).await.unwrap();
    publish_live(&ctx, &s).await;
    let studio = get_studio(&ctx.p, &ctx.creator).await.unwrap();
    assert_eq!(studio.series[0].status, "LIVE");
    assert!(studio.series[0].cases[0].issues.is_empty());
    let r = open(&ctx, 10, &case_slug(&ctx, &c).await, &ctx.buyer).await.unwrap();
    assert!(r.openings.iter().all(|o| o.rarity == "COMMON"));
}

/* ---------- opening effects ---------- */

/// Port of "are saved, validated and reset per drop, even after purchases, and reach buyers".
#[tokio::test]
async fn opening_effects_are_saved_validated_and_reset() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "RARE", "LEGENDARY"], false).await;
    let (c, _) = create_case(&ctx.p, &ctx.creator, &s, case("Standard", 500.0, 4500.0)).await.unwrap();
    let studio_fx = || async { get_studio(&ctx.p, &ctx.creator).await.unwrap().series[0].cases[0].opening_fx.clone().map(|f| f.to_json()) };
    assert_eq!(studio_fx().await, None);
    let fx = fx_theme(0);
    let set = |v: Value| UpdateCaseInput { opening_fx: Some(v), ..Default::default() };
    update_case(&ctx.p, &ctx.creator, &c, set(fx.clone())).await.unwrap();
    assert_eq!(studio_fx().await, Some(fx.clone()));
    let err = update_case(&ctx.p, &ctx.creator, &c, set(json!({ "tempo": 9 }))).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), "Invalid opening effects.".into()));
    let spam = json!({ "steps": { "open": { "visual": { "layers": [{ "kind": "burst", "shape": "emoji", "emoji": "visit my site" }] } } } });
    assert_eq!(code(update_case(&ctx.p, &ctx.creator, &c, set(spam)).await), ErrorCode::INVALID_INPUT);

    publish_live(&ctx, &s).await;
    open(&ctx, 1, &case_slug(&ctx, &c).await, &ctx.buyer).await.unwrap();
    let royal = fx_theme(1);
    update_case(&ctx.p, &ctx.creator, &c, set(royal.clone())).await.unwrap();
    assert_eq!(studio_fx().await, Some(royal));

    update_case(&ctx.p, &ctx.creator, &c, set(empty_opening_fx().to_json())).await.unwrap();
    let stored: Option<Value> = sqlx::query_scalar(r#"SELECT "openingFx" FROM "Case" WHERE "id" = $1"#).bind(&c).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!(stored, None);
    update_case(&ctx.p, &ctx.creator, &c, set(fx)).await.unwrap();
    update_case(&ctx.p, &ctx.creator, &c, set(Value::Null)).await.unwrap();
    assert_eq!(studio_fx().await, None);
    // A broken stored value never breaks the studio: it reads as no custom effects.
    exec(&ctx, &format!(r#"UPDATE "Case" SET "openingFx" = '{{"tempo": "fast"}}' WHERE "id" = '{c}'"#)).await;
    assert_eq!(studio_fx().await, None);
}

/// Port of "cannot be changed on another creator's drop".
#[tokio::test]
async fn opening_effects_cannot_be_changed_on_another_creators_drop() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "LEGENDARY"], false).await;
    let (c, _) = create_case(&ctx.p, &ctx.creator, &s, case("Standard", 500.0, 4500.0)).await.unwrap();
    let other = new_user(&ctx.p, "o@test.local", "other").await;
    enable_creator(&ctx.p, &other, enable("other_x", "Other", true)).await.unwrap();
    let r = update_case(&ctx.p, &other, &c, UpdateCaseInput { opening_fx: Some(fx_theme(0)), ..Default::default() }).await;
    assert_eq!(code(r), ErrorCode::NOT_FOUND);
}

/* ---------- studio, marketplace, my collections ---------- */

/// The studio of a member who never was a creator is empty; the studio lists collections newest first with their
/// suggested odds, photos (hidden ones flagged) and drops.
#[tokio::test]
async fn the_studio() {
    let ctx = setup().await;
    let empty = get_studio(&ctx.p, &ctx.buyer).await.unwrap();
    assert_eq!(serde_json::to_value(&empty).unwrap(), json!({ "creator": null, "series": [] }));
    let older = make_series(&ctx, &["COMMON", "RARE"], true).await;
    exec(&ctx, &format!(r#"UPDATE "Series" SET "createdAt" = now() - interval '1 day' WHERE "id" = '{older}'"#)).await;
    let (newer, _) = create_series(&ctx.p, &ctx.creator, "Newer", None).await.unwrap();
    let ph = photos(&ctx, &older).await;
    exec(&ctx, &format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{}'"#, ph[0].0)).await;
    let studio = serde_json::to_value(get_studio(&ctx.p, &ctx.creator).await.unwrap()).unwrap();
    assert_eq!(studio["series"][0]["id"], newer);
    assert_eq!(studio["creator"], json!({ "handle": "lea_x", "displayName": "Lea", "bio": null, "active": true, "kycVerified": true, "kycStatus": "APPROVED", "kycAvailable": false, "revenueShareBps": 8000, "publicPage": true }));
    let s = &studio["series"][1];
    assert_eq!(s["photos"][0]["hidden"], true);
    assert_eq!(s["photos"][0]["imageUrl"], format!("/api/photos/{}/image", ph[0].0));
    assert_eq!(s["photos"][2]["isBonus"], true);
    assert_eq!(s["coverUrl"], Value::Null);
    assert_eq!(s["rightsAttested"], false);
    assert_eq!(s["tiers"][0], json!({ "key": "COMMON", "label": "Common", "color": "#9aa5b1", "shards": 1 }));
    // One common and one rare (the bonus does not count): 71.4 / 28.6, the top rarity absent so no hard pity.
    assert_eq!(s["suggested"], json!({ "ratesPercent": [71.4, 0, 28.6, 0, 0], "pity": { "topHard": null, "guaranteeEvery": 10, "guaranteeFrom": 2 } }));
}

/// The marketplace only shows active drops of LIVE collections of active creators, with the photo count per rarity.
#[tokio::test]
async fn the_marketplace() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "RARE", "EPIC"], true).await;
    let (c, slug) = create_case(&ctx.p, &ctx.creator, &s, case("Std", 300.0, 2500.0)).await.unwrap();
    assert!(list_marketplace(&ctx.p).await.unwrap().is_empty()); // draft
    publish_live(&ctx, &s).await;
    let m = serde_json::to_value(&list_marketplace(&ctx.p).await.unwrap()[0]).unwrap();
    assert_eq!(m["slug"], slug);
    assert_eq!((m["priceCents"].clone(), m["bundlePriceCents"].clone()), (json!(300), json!(2500)));
    assert_eq!(m["series"]["photoCount"], 5);
    assert_eq!(m["creator"], json!({ "handle": "lea_x", "displayName": "Lea" }));
    assert_eq!(m["tiers"].as_array().unwrap().iter().map(|t| t["count"].as_i64().unwrap()).collect::<Vec<_>>(), vec![3, 0, 1, 1, 0]);
    exec(&ctx, &format!(r#"UPDATE "Case" SET "active" = false WHERE "id" = '{c}'"#)).await;
    assert!(list_marketplace(&ctx.p).await.unwrap().is_empty());
}

/// A creator's shop for members: active creators only, their drops on sale.
#[tokio::test]
async fn a_creators_shop() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON"], false).await;
    create_case(&ctx.p, &ctx.creator, &s, case("Std", 300.0, 2500.0)).await.unwrap();
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'LIVE' WHERE "id" = '{s}'"#)).await;
    let shop = creator::get_creator_public(&ctx.p, "LEA_X").await.unwrap();
    assert_eq!((shop.handle.as_str(), shop.verified, shop.cases.len()), ("lea_x", true, 1));
    assert!(!shop.creator_id.is_empty());
    assert!(serde_json::to_value(&shop).unwrap().get("creatorId").is_none());
    assert_eq!(code(creator::get_creator_public(&ctx.p, "nobody").await), ErrorCode::NOT_FOUND);
    disable_creator(&ctx.p, &ctx.creator).await.unwrap();
    assert_eq!(code(creator::get_creator_public(&ctx.p, "lea_x").await), ErrorCode::NOT_FOUND);
}

/// "My collections": one line per collection with at least one photo owned (bonus excluded), most recent first.
#[tokio::test]
async fn my_collections() {
    let ctx = setup().await;
    assert!(creator::list_my_collections(&ctx.p, &ctx.buyer).await.unwrap().is_empty());
    let a = make_series(&ctx, &["COMMON", "RARE"], true).await;
    let b = make_series(&ctx, &["COMMON"], false).await;
    let (pa, pb) = (photos(&ctx, &a).await, photos(&ctx, &b).await);
    let give = |photo: &str, ago: &str| format!(r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source", "firstObtainedAt") VALUES ('{}', '{photo}', 1, 'DRAW', now() - interval '{ago}')"#, ctx.buyer);
    exec(&ctx, &give(&pa[0].0, "2 days")).await;
    exec(&ctx, &give(&pa[2].0, "1 second")).await; // the bonus: not counted
    exec(&ctx, &give(&pb[0].0, "1 day")).await;
    let mine = serde_json::to_value(creator::list_my_collections(&ctx.p, &ctx.buyer).await.unwrap()).unwrap();
    assert_eq!(mine.as_array().unwrap().len(), 2);
    assert_eq!(mine[0]["owned"], 1);
    assert_eq!(mine[0]["total"], 1);
    assert_eq!(mine[1]["owned"], 1);
    assert_eq!(mine[1]["total"], 2);
    assert_eq!(mine[1]["creator"], json!({ "displayName": "Lea", "handle": "lea_x" }));
    assert_eq!(mine[1]["coverUrl"], Value::Null);
    // Per rarity (most common first), the shard balance and the completion: what the series cards show.
    assert_eq!(mine[1]["tiers"][0], json!({ "key": "COMMON", "label": "Common", "color": "#9aa5b1", "owned": 1, "total": 1 }));
    assert_eq!(mine[1]["tiers"][2], json!({ "key": "RARE", "label": "Rare", "color": "#3b82f6", "owned": 0, "total": 1 }));
    assert_eq!(mine[1]["tiers"].as_array().unwrap().len(), 5);
    // Spare copies, and the thumbnails of the photos obtained last (never the bonus).
    assert_eq!((mine[1]["duplicates"].clone(), mine[1]["thumbUrls"].clone()), (json!(0), json!([format!("/api/photos/{}/image?size=thumb", pa[0].0)])));
    exec(&ctx, &format!(r#"UPDATE "InventoryItem" SET "quantity" = 3 WHERE "photoId" = '{}'"#, pa[0].0)).await;
    exec(&ctx, &format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{}'"#, pb[0].0)).await;
    let again = serde_json::to_value(creator::list_my_collections(&ctx.p, &ctx.buyer).await.unwrap()).unwrap();
    assert_eq!((again[1]["duplicates"].clone(), again[0]["thumbUrls"].clone()), (json!(2), json!([])));
    assert_eq!((mine[1]["shardBalance"].clone(), mine[1]["completedAt"].clone()), (json!(0), Value::Null));
    exec(&ctx, &format!(r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES ('{}', '{a}', 23)"#, ctx.buyer)).await;
    exec(&ctx, &format!(r#"INSERT INTO "SeriesCompletion" ("userId", "seriesId", "completedAt") VALUES ('{}', '{b}', '2026-11-01 10:00:00')"#, ctx.buyer)).await;
    let mine = serde_json::to_value(creator::list_my_collections(&ctx.p, &ctx.buyer).await.unwrap()).unwrap();
    assert_eq!((mine[1]["shardBalance"].clone(), mine[1]["completedAt"].clone()), (json!(23), Value::Null));
    assert_eq!((mine[0]["shardBalance"].clone(), mine[0]["completedAt"].clone()), (json!(0), json!("2026-11-01T10:00:00.000Z")));
}

/* ---------- Photos added after publication (c9aff0c) ---------- */

async fn pending_at(ctx: &Ctx, id: &str) -> Option<chrono::NaiveDateTime> {
    sqlx::query_scalar(r#"SELECT "pendingAt" FROM "Photo" WHERE "id" = $1"#).bind(id).fetch_one(&ctx.p.pool).await.unwrap()
}

/// A live collection with 4 commons, a rare and an epic, and a drop.
async fn live_series(ctx: &Ctx) -> String {
    let s = make_series(ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "RARE", "EPIC"], false).await;
    create_case(&ctx.p, &ctx.creator, &s, case("Standard", 300.0, 2500.0)).await.unwrap();
    publish_live(ctx, &s).await;
    s
}

/// After publication a photo only joins a rarity that already has photos, never as the bonus; while pending it can
/// change rarity (among those) and be deleted, but not become a teaser; the studio shows it as pending; released
/// photos stay locked.
#[tokio::test]
async fn an_added_photo_joins_an_existing_rarity_and_stays_editable_while_pending() {
    let ctx = setup().await;
    let s = live_series(&ctx).await;
    let err = creator::add_photo(&ctx.p, &ctx.creator, &s, png(20), meta("", "LEGENDARY")).await.unwrap_err();
    assert_eq!(
        (err.code(), err.message()),
        (Some(ErrorCode::INVALID_INPUT), "After publication, a photo can only join a rarity that already has photos (the drop odds are locked).".into())
    );
    let bonus = AddPhotoMeta { is_bonus: Some(true), ..Default::default() };
    assert_eq!(creator::add_photo(&ctx.p, &ctx.creator, &s, png(21), bonus).await.unwrap_err().message(), "The bonus photo can't change after publication.");
    let (p, _) = creator::add_photo(&ctx.p, &ctx.creator, &s, png(22), meta("New", "COMMON")).await.unwrap();
    assert!(pending_at(&ctx, &p).await.is_some());
    let to = |r: &str| UpdatePhotoInput { rarity: Some(r.into()), ..Default::default() };
    assert_eq!(code(update_photo(&ctx.p, &ctx.creator, &p, to("UNCOMMON")).await), ErrorCode::INVALID_INPUT);
    let teaser = update_photo(&ctx.p, &ctx.creator, &p, UpdatePhotoInput { is_preview: Some(true), ..Default::default() }).await.unwrap_err();
    assert_eq!(teaser.message(), "A photo waiting for review can't be a teaser yet.");
    let as_bonus = update_photo(&ctx.p, &ctx.creator, &p, UpdatePhotoInput { is_bonus: Some(true), ..Default::default() }).await.unwrap_err();
    assert_eq!(as_bonus.message(), "The bonus photo can't change after publication.");
    assert_eq!(code(update_photo(&ctx.p, &ctx.creator, &p, to("NOPE")).await), ErrorCode::INVALID_INPUT);
    update_photo(&ctx.p, &ctx.creator, &p, to("RARE")).await.unwrap();
    let studio = get_studio(&ctx.p, &ctx.creator).await.unwrap();
    let shown = studio.series[0].photos.iter().find(|x| x.id == p).unwrap();
    assert_eq!((shown.rarity.as_str(), shown.pending), ("RARE", true));
    assert!(studio.series[0].photos.iter().filter(|x| x.id != p).all(|x| !x.pending));
    delete_photo(&ctx.p, &ctx.creator, &p).await.unwrap();
    let old = photos(&ctx, &s).await[0].0.clone();
    assert_eq!(code(delete_photo(&ctx.p, &ctx.creator, &old).await), ErrorCode::SERIES_LOCKED);
}

/// A pending photo doesn't count in the odds suggestions, the marketplace, the drops' rate checks or the public pages.
#[tokio::test]
async fn a_pending_photo_does_not_count_anywhere_public() {
    let ctx = setup().await;
    let s = live_series(&ctx).await;
    let before = list_marketplace(&ctx.p).await.unwrap();
    creator::add_photo(&ctx.p, &ctx.creator, &s, png(23), meta("Fresh", "RARE")).await.unwrap();
    assert_eq!(serde_json::to_value(list_marketplace(&ctx.p).await.unwrap()).unwrap(), serde_json::to_value(before).unwrap());
    let studio = get_studio(&ctx.p, &ctx.creator).await.unwrap();
    assert!(studio.series[0].cases[0].issues.is_empty());
}

/// A collection in review can be withdrawn back to draft and changed; withdrawing again is refused.
#[tokio::test]
async fn a_collection_in_review_can_be_withdrawn() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "RARE"], false).await;
    create_case(&ctx.p, &ctx.creator, &s, case("Standard", 300.0, 2500.0)).await.unwrap();
    publish_series(&ctx.p, &ctx.creator, &s, true).await.unwrap();
    assert_eq!(code(creator::add_photo(&ctx.p, &ctx.creator, &s, png(50), AddPhotoMeta::default()).await), ErrorCode::SERIES_LOCKED);
    withdraw_series(&ctx.p, &ctx.creator, &s).await.unwrap();
    assert_eq!(get_studio(&ctx.p, &ctx.creator).await.unwrap().series[0].status, "DRAFT");
    let (p, _) = creator::add_photo(&ctx.p, &ctx.creator, &s, png(51), meta("", "LEGENDARY")).await.unwrap();
    assert!(pending_at(&ctx, &p).await.is_none());
    let again = withdraw_series(&ctx.p, &ctx.creator, &s).await.unwrap_err();
    assert_eq!((again.code(), again.message()), (Some(ErrorCode::INVALID_INPUT), "This collection is not being reviewed.".into()));
}

async fn wait_sent(ctx: &Ctx, n: usize) -> Vec<platform::mail_transport::OutgoingMail> {
    for _ in 0..300 {
        if ctx.p.mailer.sent().len() >= n {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    ctx.p.mailer.sent()
}

async fn make_admin(ctx: &Ctx) {
    let id = create_user(&ctx.p.pool, NewUser { email: "mod@test.local", username: "mod", ..Default::default() }).await;
    exec(ctx, &format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{id}'"#)).await;
}

/// Submitting a collection emails the moderators (SERIES_SUBMITTED, link to the review tab); photos added to a live
/// collection email them once per batch (PHOTOS_SUBMITTED, only while no other photo is waiting), and a new photo
/// clears the reason a previous one was refused for.
#[tokio::test]
async fn submissions_email_the_moderators() {
    let ctx = setup().await;
    make_admin(&ctx).await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "RARE"], false).await;
    create_case(&ctx.p, &ctx.creator, &s, case("Standard", 300.0, 2500.0)).await.unwrap();
    publish_series(&ctx.p, &ctx.creator, &s, true).await.unwrap();
    let sent = wait_sent(&ctx, 1).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].subject, "Collection to review: My series");
    assert!(sent[0].text.starts_with("Lea (@lea_x) submitted the collection \"My series\" (5 photos)."), "{}", sent[0].text);
    assert!(sent[0].text.ends_with("/#admin=review"));
    approve(&ctx, &s).await;
    ctx.p.mailer.clear();

    exec(&ctx, &format!(r#"UPDATE "Series" SET "reviewNote" = '#9 Blurry: refused' WHERE "id" = '{s}'"#)).await;
    creator::add_photo(&ctx.p, &ctx.creator, &s, png(60), meta("A", "COMMON")).await.unwrap();
    creator::add_photo(&ctx.p, &ctx.creator, &s, png(61), meta("B", "RARE")).await.unwrap();
    let sent = wait_sent(&ctx, 2).await;
    assert_eq!(sent.len(), 1, "one email per batch");
    assert_eq!(sent[0].subject, "New photos to review: My series");
    assert!(sent[0].text.starts_with("Lea (@lea_x) added photos to the live collection \"My series\"."));
    assert_eq!(get_studio(&ctx.p, &ctx.creator).await.unwrap().series[0].review_note, None);
}
