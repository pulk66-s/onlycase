//! # Feature: whole journeys across services, through the composed server
//!
//! A member signs up, confirms their address from the email, signs in, waives withdrawal, chooses a client seed, buys
//! and opens cases, sees their collection and decrafts a duplicate; a creator builds a collection in the studio and
//! submits it, a moderator approves it, and a fan opens its drop; errors come back in the visitor's language. Each step
//! is served by a different crate (identity, mail, economy, catalog, moderation), so these flows check the pieces fit.
//!
//! ## What is tested
//! `server::app` with every service, end to end over HTTP.
//!
//! ## How
//! A `Browser` (tests/common) keeps the cookies the server sets; emails are read from the in-memory transport; the
//! `beta` flag is turned off so sign-up is open; KYC is marked done in SQL (no identity provider in tests).

mod common;

use axum::http::StatusCode;
use common::{app, multipart, png, setup_with, Browser, Ctx};
use serde_json::{json, Value};
use test_support::{create_demo_series, create_fan, create_session, now};

async fn open_signups(ctx: &Ctx) {
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('beta', false, now())"#).execute(&ctx.db.pool).await.unwrap();
}

/// Signs up and confirms the address through the emailed link, then signs in.
async fn sign_up(ctx: &Ctx, browser: &mut Browser, email: &str, username: &str) {
    let res = browser.json("POST", "/api/auth/register", json!({ "email": email, "username": username, "password": "a-long-passphrase", "acceptTerms": true, "adult": true })).await;
    platform::background::settle().await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true, "signedIn": false })), "{}", res.text());
    let mail = ctx.p.mailer.sent().into_iter().rev().find(|m| m.to == email).expect("verification email");
    let link = mail.text.split_whitespace().find(|w| w.contains("/api/auth/verify-email?token=")).expect("link").to_string();
    let path = link.trim_start_matches("http://app.test");
    let res = browser.get(path).await;
    assert_eq!((res.status, res.headers["location"].to_str().unwrap()), (StatusCode::SEE_OTHER, "http://app.test/?verified=1"));
    let res = browser.json("POST", "/api/auth/login", json!({ "email": email, "password": "a-long-passphrase" })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());
    assert!(browser.cookies.contains_key("oc_session"));
}

async fn open(browser: &mut Browser, slug: &str, quantity: i64) -> Value {
    let key = uuid_like();
    let res = browser
        .send("POST", &format!("/api/cases/{slug}/open"), Some((json!({ "quantity": quantity }).to_string().into_bytes(), "application/json")), &[("idempotency-key", &key)])
        .await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());
    res.json()
}

fn uuid_like() -> String {
    format!("key-{}", rand_suffix())
}

fn rand_suffix() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    format!("{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst))
}

/// Sign-up → email link → sign-in → withdrawal waiver → client seed → 3 × 10 openings → collection → decraft of a spare copy.
#[tokio::test]
async fn a_member_signs_up_buys_opens_and_decrafts() {
    let ctx = setup_with(&[("AGE_VERIFICATION", "mock")]).await;
    open_signups(&ctx).await;
    create_demo_series(&ctx.db.pool, "", None).await;
    let mut browser = Browser::new(app(&ctx.p, server::SERVICES));
    sign_up(&ctx, &mut browser, "jeanne@test.local", "jeanne").await;

    let me = browser.get("/api/me").await;
    assert_eq!(me.status, StatusCode::OK, "{}", me.text());
    assert_eq!(me.json()["username"], "jeanne");
    assert!(me.json()["ageVerifiedAt"].is_string(), "age verified by the mock after the email check");

    assert_eq!(browser.send("POST", "/api/me/withdrawal-waiver", None, &[]).await.status, StatusCode::OK);
    assert_eq!(browser.json("PUT", "/api/fairness/client-seed", json!({ "clientSeed": "jeanne-seed" })).await.status, StatusCode::OK);

    // 30 openings for 18 photos: duplicates are certain.
    let mut nonces = Vec::new();
    for _ in 0..3 {
        let r = open(&mut browser, "golden-hour", 10).await;
        nonces.extend(r["openings"].as_array().unwrap().iter().map(|o| o["nonce"].as_i64().unwrap()));
    }
    assert_eq!(nonces, (0..30).collect::<Vec<_>>());

    let coll = browser.get("/api/series/golden-hour/collection").await.json();
    assert_eq!(coll["total"], 18);
    let spare = coll["photos"].as_array().unwrap().iter().find(|p| p["quantity"].as_i64().unwrap() >= 2).expect("a duplicate").clone();
    let balance_before = coll["shardBalance"].as_i64().unwrap();
    let res = browser.json("POST", "/api/decraft", json!({ "items": [{ "photoId": spare["id"], "count": 1 }] })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());
    let gained = res.json()["gained"].as_i64().unwrap();
    assert!(gained > 0);
    let after = browser.get("/api/series/golden-hour/collection").await.json();
    assert_eq!(after["shardBalance"].as_i64().unwrap(), balance_before + gained);

    // Signing out ends the session.
    assert_eq!(browser.send("POST", "/api/auth/logout", None, &[]).await.status, StatusCode::OK);
    assert_eq!(browser.get("/api/me").await.status, StatusCode::UNAUTHORIZED);
}

/// Studio: creator mode → collection → 5 photos (one per rarity) → drop → submit; a moderator approves; a fan opens it.
#[tokio::test]
async fn a_creator_publishes_a_moderator_approves_and_a_fan_opens() {
    let ctx = setup_with(&[("AGE_VERIFICATION", "mock")]).await;
    open_signups(&ctx).await;
    let mut creator = Browser::new(app(&ctx.p, server::SERVICES));
    sign_up(&ctx, &mut creator, "studio@test.local", "studio").await;

    let res = creator.json("POST", "/api/creator/enable", json!({ "handle": "studio_test", "displayName": "Studio Test", "acceptTerms": true })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());
    sqlx::query(r#"UPDATE "Creator" SET "kycVerifiedAt" = now()"#).execute(&ctx.db.pool).await.unwrap();
    let res = creator.json("POST", "/api/creator/series", json!({ "title": "Collection de test" })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());
    let series = res.json();
    let id = series["id"].as_str().unwrap().to_string();
    for (i, rarity) in ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"].iter().enumerate() {
        let (body, ct) = multipart(&[("title", &format!("Photo {i}")), ("rarity", rarity)], ("file", "p.png", &png(320, 400, i as u8 * 40)));
        let res = creator.send("POST", &format!("/api/creator/series/{id}/photos"), Some((body, &ct)), &[]).await;
        assert_eq!(res.status, StatusCode::OK, "{}", res.text());
    }
    let res = creator.json("POST", &format!("/api/creator/series/{id}/cases"), json!({ "name": "Standard", "priceCents": 299, "bundlePriceCents": 2690 })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());
    let case_slug = res.json()["slug"].as_str().unwrap().to_string();
    let res = creator.json("POST", &format!("/api/creator/series/{id}/publish"), json!({ "attestRights": true })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());

    // Not on sale before the review.
    let fan = create_fan(&ctx.db.pool, "fan@test.local", "fan").await;
    let mut fan_browser = Browser::new(app(&ctx.p, server::SERVICES));
    fan_browser.cookies.insert("oc_session".into(), create_session(&ctx.db.pool, &fan, now() + chrono::Duration::days(1)).await);
    assert_eq!(fan_browser.json("PUT", "/api/fairness/client-seed", json!({ "clientSeed": "fan-seed" })).await.status, StatusCode::OK);
    let key = uuid_like();
    let early = fan_browser.send("POST", &format!("/api/cases/{case_slug}/open"), Some((b"{\"quantity\":1}".to_vec(), "application/json")), &[("idempotency-key", &key)]).await;
    assert_eq!(early.json()["error"]["code"], "CASE_UNAVAILABLE");

    let admin = test_support::create_user(&ctx.db.pool, test_support::NewUser { email: "mod@test.local", username: "mod", email_verified: true, ..Default::default() }).await;
    sqlx::query(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = $1"#).bind(&admin).execute(&ctx.db.pool).await.unwrap();
    let mut moderator = Browser::new(app(&ctx.p, server::SERVICES));
    moderator.cookies.insert("oc_session".into(), create_session(&ctx.db.pool, &admin, now() + chrono::Duration::days(1)).await);
    let res = moderator.json("POST", &format!("/api/admin/series/{id}"), json!({ "action": "approve" })).await;
    assert_eq!(res.status, StatusCode::OK, "{}", res.text());

    let opened = open(&mut fan_browser, &case_slug, 1).await;
    assert_eq!(opened["openings"].as_array().unwrap().len(), 1);
    let page = fan_browser.get(&format!("/api/cases/{case_slug}")).await;
    assert_eq!(page.status, StatusCode::OK);
    assert_eq!(page.json()["case"]["active"], true);
}

/// The same refusal in English by default and in French with the `oc_locale=fr` cookie.
#[tokio::test]
async fn errors_come_back_in_the_visitors_language() {
    let ctx = setup_with(&[]).await;
    let mut browser = Browser::new(app(&ctx.p, server::SERVICES));
    let en = browser.json("POST", "/api/auth/login", json!({ "email": "nobody@test.local", "password": "whatever-123" })).await.json();
    browser.cookies.insert("oc_locale".into(), "fr".into());
    let fr = browser.json("POST", "/api/auth/login", json!({ "email": "nobody@test.local", "password": "whatever-123" })).await.json();
    assert_eq!(en["error"]["code"], "INVALID_CREDENTIALS");
    assert_eq!(fr["error"]["code"], "INVALID_CREDENTIALS");
    let english = en["error"]["message"].as_str().unwrap();
    assert_eq!(fr["error"]["message"], platform::i18n::t(platform::Locale::FR, english));
    assert_ne!(fr["error"]["message"], en["error"]["message"]);
}
