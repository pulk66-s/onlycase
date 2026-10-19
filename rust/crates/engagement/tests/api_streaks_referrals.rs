//! # Feature: the streak and referral routes
//!
//! Streaks: `POST /api/creators/{handle}/streak` (streaks flag, session, 60 per minute), the creator's
//! `POST /api/creator/streak-goals` and `PATCH|DELETE /api/creator/streak-goals/{id}`, `GET /api/me/streaks`,
//! `POST /api/streak-rewards/{id}/open` (purchases flag, session, opening limit, Idempotency-Key, quantity 1–10).
//! Referrals: `POST /api/referrals/visit` (30 per hour per IP, `{ code }`: who invited, and the `oc_ref` cookie on
//! `/api` for 30 days), `GET /api/me/referrals` (referrals flag first), `POST /api/referrals/open`.
//!
//! ## What is tested
//! The streak and referral handlers of src/http.rs.
//!
//! ## How
//! Requests through the whole router; the clock frozen for the check-ins.

mod common;

use axum::http::{header, StatusCode};
use chrono::Duration;
use common::{err_code, iso, setup};
use serde_json::json;

/// Goals through the routes, a check-in that reaches one, the profile, and opening the reward.
#[tokio::test]
async fn streaks_through_the_routes() {
    let ctx = setup().await;
    ctx.at(iso("2026-10-15T10:00:00Z"));
    let creator = ctx.cookie(&ctx.demo.creator_user_id).await;
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, body, _) = ctx.call("POST", "/api/creator/streak-goals", Some(&creator), Some(json!({ "caseId": ctx.demo.case_id, "days": 2, "rewardCases": 1, "repeat": "no" })), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    let (status, body, _) = ctx.call("POST", "/api/creator/streak-goals", Some(&creator), Some(json!({ "caseId": ctx.demo.case_id, "days": 2, "rewardCases": 1, "repeat": false })), &[]).await;
    assert_eq!(status, StatusCode::OK);
    let goal = body["id"].as_str().unwrap().to_string();
    assert_eq!(ctx.call("PATCH", &format!("/api/creator/streak-goals/{goal}"), Some(&creator), Some(json!({ "rewardCases": 2 })), &[]).await.1, json!({ "ok": true }));

    let (_, first, _) = ctx.call("POST", "/api/creators/lunarivera/streak", Some(&fan), None, &[]).await;
    assert_eq!(first, json!({ "current": 1, "best": 1, "alreadyCheckedIn": false, "rewards": [] }));
    ctx.p.clock.advance(Duration::days(1));
    let (_, second, _) = ctx.call("POST", "/api/creators/lunarivera/streak", Some(&fan), None, &[]).await;
    assert_eq!((second["current"].clone(), second["rewards"][0]["days"].clone(), second["rewards"][0]["cases"].clone()), (json!(2), json!(2), json!(2)));
    assert_eq!(second["rewards"][0]["case"], json!({ "slug": "golden-hour", "name": "Case Golden Hour" }));
    let reward = second["rewards"][0]["id"].as_str().unwrap().to_string();

    let (_, mine, _) = ctx.call("GET", "/api/me/streaks", Some(&fan), None, &[]).await;
    assert_eq!(mine["streaks"][0], json!({ "creator": { "handle": "lunarivera", "displayName": "[Bot] Luna Rivera" }, "current": 2, "best": 2, "checkedInToday": true }));
    let open = format!("/api/streak-rewards/{reward}/open");
    let (status, body, _) = ctx.call("POST", &open, Some(&fan), Some(json!({ "quantity": 11 })), &[("idempotency-key", "reward-key-1")]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    let (status, body, _) = ctx.call("POST", &open, Some(&fan), Some(json!({ "quantity": 2 })), &[("idempotency-key", "reward-key-1")]).await;
    assert_eq!((status, body["credits"].clone()), (StatusCode::OK, json!(0)));
    let (status, body, _) = ctx.call("DELETE", &format!("/api/creator/streak-goals/{goal}"), Some(&creator), None, &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::CONFLICT, "SERIES_LOCKED"));
}

/// The streaks flag answers before the session; the reward route needs the purchases flag and the key header; 60
/// check-ins a minute, the 61st is 429.
#[tokio::test]
async fn streak_routes_check_flags_keys_and_rate() {
    let ctx = setup().await;
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, body, _) = ctx.call("POST", "/api/streak-rewards/x/open", Some(&fan), Some(json!({ "quantity": 1 })), &[]).await;
    assert_eq!((status, body["error"]["message"].clone()), (StatusCode::CONFLICT, json!("Missing Idempotency-Key header")));
    for _ in 0..60 {
        assert_eq!(ctx.call("POST", "/api/creators/lunarivera/streak", Some(&fan), None, &[]).await.0, StatusCode::OK);
    }
    let (status, body, _) = ctx.call("POST", "/api/creators/lunarivera/streak", Some(&fan), None, &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED"));
    ctx.set_flag("streaks", false).await;
    let (status, body, _) = ctx.call("POST", "/api/creators/lunarivera/streak", None, None, &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::SERVICE_UNAVAILABLE, "FEATURE_DISABLED"));
    ctx.set_flag("purchases", false).await;
    let (status, _, _) = ctx.call("POST", "/api/streak-rewards/x/open", None, Some(json!({ "quantity": 1 })), &[]).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}

/// A visit with a valid code answers who invited and sets the `oc_ref` cookie (Path=/api, 30 days, HttpOnly, Lax); an
/// unknown code is 404; 30 visits an hour per address.
#[tokio::test]
async fn a_referral_visit_sets_the_cookie() {
    let ctx = setup().await;
    let code = engagement::referrals::ensure_referral_code(&ctx.p, &ctx.fan).await.unwrap();
    let (status, body, headers) = ctx.call("POST", "/api/referrals/visit", None, Some(json!({ "code": format!(" {} ", code.to_lowercase()) })), &[("x-forwarded-for", "9.9.9.9")]).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "username": "fan" })));
    let cookie = headers.get(header::SET_COOKIE).unwrap().to_str().unwrap();
    assert!(cookie.starts_with(&format!("oc_ref={code}; Path=/api; Expires=")), "{cookie}");
    assert!(cookie.ends_with("; Max-Age=2592000; HttpOnly; SameSite=lax"), "{cookie}");
    let (status, _, _) = ctx.call("POST", "/api/referrals/visit", None, Some(json!({ "code": "ZZZZZZZZ" })), &[("x-forwarded-for", "9.9.9.9")]).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, body, _) = ctx.call("POST", "/api/referrals/visit", None, Some(json!({ "code": "x".repeat(33) })), &[("x-forwarded-for", "9.9.9.9")]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    for _ in 0..27 {
        ctx.call("POST", "/api/referrals/visit", None, Some(json!({ "code": "ZZZZZZZZ" })), &[("x-forwarded-for", "9.9.9.9")]).await;
    }
    let (status, _, _) = ctx.call("POST", "/api/referrals/visit", None, Some(json!({ "code": code })), &[("x-forwarded-for", "9.9.9.9")]).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(ctx.call("POST", "/api/referrals/visit", None, Some(json!({ "code": code })), &[("x-forwarded-for", "8.8.8.8")]).await.0, StatusCode::OK);
}

/// In production the referral cookie is Secure.
#[tokio::test]
async fn the_referral_cookie_is_secure_in_production() {
    let ctx = common::setup_with(platform::Settings::development().with("NODE_ENV", "production").with("SEED_MASTER_KEY", test_support::DEV_MASTER_KEY)).await;
    let code = engagement::referrals::ensure_referral_code(&ctx.p, &ctx.fan).await.unwrap();
    let (_, _, headers) = ctx.call("POST", "/api/referrals/visit", None, Some(json!({ "code": code })), &[]).await;
    assert!(headers.get(header::SET_COOKIE).unwrap().to_str().unwrap().contains("; Secure; HttpOnly"));
}

/// The member's referrals (flag first), and an opening with credits through the route.
#[tokio::test]
async fn referral_routes_for_members() {
    let ctx = setup().await;
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, body, _) = ctx.call("GET", "/api/me/referrals", Some(&fan), None, &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((body["credits"].clone(), body["creditsPerReferral"].clone(), body["maxRewarded"].clone()), (json!(0), json!(1), json!(50)));
    assert!(body["link"].as_str().unwrap().starts_with("http://app.test/?ref="));
    ctx.exec(&format!(r#"UPDATE "User" SET "referralCredits" = 1 WHERE "id" = '{}'"#, ctx.fan)).await;
    let (status, body, _) = ctx.call("POST", "/api/referrals/open", Some(&fan), Some(json!({ "caseSlug": "golden-hour", "quantity": 1 })), &[("idempotency-key", "ref-route-1")]).await;
    assert_eq!((status, body["credits"].clone()), (StatusCode::OK, json!(0)));
    let (status, body, _) = ctx.call("POST", "/api/referrals/open", Some(&fan), Some(json!({ "caseSlug": "golden-hour" })), &[("idempotency-key", "ref-route-2")]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    ctx.set_flag("referrals", false).await;
    let (status, body, _) = ctx.call("GET", "/api/me/referrals", None, None, &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::SERVICE_UNAVAILABLE, "FEATURE_DISABLED"));
}
