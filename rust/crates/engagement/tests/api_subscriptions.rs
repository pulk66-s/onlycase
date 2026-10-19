//! # Feature: the subscription routes
//!
//! `POST /api/subscriptions` (purchases flag, session, 20 per hour, Idempotency-Key, `{ planId }`, then pays the first
//! period: `{ subscriptionId }`), `POST /api/subscriptions/{id}/cancel|resume|open`, `GET /api/me/subscriptions`, and the
//! creator's `POST /api/creator/plans`, `PATCH|DELETE /api/creator/plans/{id}`.
//!
//! ## What is tested
//! The subscription handlers of src/http.rs: check order, body validation (zod schemas), JSON answers.
//!
//! ## How
//! Requests through the whole router with session cookies created in SQL.

mod common;

use axum::http::StatusCode;
use common::{err_code, key, setup, Ctx};
use serde_json::json;

async fn plan(ctx: &Ctx, cookie: &str) -> String {
    let body = json!({ "caseId": ctx.demo.case_id, "name": "Weekly fan", "description": null, "priceCents": 499, "intervalDays": 7, "casesPerInterval": 2 });
    let (status, res, _) = ctx.call("POST", "/api/creator/plans", Some(cookie), Some(body), &[]).await;
    assert_eq!(status, StatusCode::OK, "{res}");
    res["id"].as_str().unwrap().to_string()
}

/// Creating, editing and deleting plans; numbers must be integers, unknown fields are ignored, an empty plan deleted.
#[tokio::test]
async fn creators_manage_their_plans() {
    let ctx = setup().await;
    let creator = ctx.cookie(&ctx.demo.creator_user_id).await;
    let id = plan(&ctx, &creator).await;
    let bad = json!({ "caseId": ctx.demo.case_id, "name": "X plan", "priceCents": 4.5, "intervalDays": 7, "casesPerInterval": 2 });
    let (status, body, _) = ctx.call("POST", "/api/creator/plans", Some(&creator), Some(bad), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    let (status, body, _) = ctx.call("PATCH", &format!("/api/creator/plans/{id}"), Some(&creator), Some(json!({ "priceCents": 999, "extra": 1 })), &[]).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "ok": true })));
    let (status, body, _) = ctx.call("PATCH", &format!("/api/creator/plans/{id}"), Some(&creator), Some(json!({ "name": null })), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    let (status, body, _) = ctx.call("PATCH", &format!("/api/creator/plans/{id}"), Some(&creator), Some(json!({ "intervalDays": 0 })), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_PRICE"));
    let (status, body, _) = ctx.call("DELETE", &format!("/api/creator/plans/{id}"), Some(&creator), None, &[]).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "ok": true })));
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, body, _) = ctx.call("POST", "/api/creator/plans", Some(&fan), Some(json!({ "caseId": "x", "name": "Fan", "priceCents": 499, "intervalDays": 7, "casesPerInterval": 1 })), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::FORBIDDEN, "CREATOR_REQUIRED"));
}

/// Subscribing pays the first period and answers the subscription id; the same key answers the same; then the member
/// lists, opens, cancels and resumes it.
#[tokio::test]
async fn members_subscribe_open_cancel_and_resume() {
    let ctx = setup().await;
    let plan_id = plan(&ctx, &ctx.cookie(&ctx.demo.creator_user_id).await).await;
    let fan = ctx.cookie(&ctx.fan).await;
    let k = key();
    let (status, body, _) = ctx.call("POST", "/api/subscriptions", Some(&fan), Some(json!({ "planId": plan_id })), &[("idempotency-key", &k)]).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let sub = body["subscriptionId"].as_str().unwrap().to_string();
    let (_, again, _) = ctx.call("POST", "/api/subscriptions", Some(&fan), Some(json!({ "planId": plan_id })), &[("idempotency-key", &k)]).await;
    assert_eq!(again, json!({ "subscriptionId": sub }));

    let (_, mine, _) = ctx.call("GET", "/api/me/subscriptions", Some(&fan), None, &[]).await;
    assert_eq!((mine["subscriptions"][0]["id"].clone(), mine["subscriptions"][0]["credits"].clone()), (json!(sub), json!(2)));
    assert!(mine["subscriptions"][0]["currentPeriodEnd"].as_str().unwrap().ends_with('Z'));

    let open_uri = format!("/api/subscriptions/{sub}/open");
    let open = |q: serde_json::Value| ctx.call("POST", &open_uri, Some(&fan), Some(json!({ "quantity": q })), &[("idempotency-key", "open-key-123")]);
    let (status, body, _) = open(json!(0)).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    let (status, body, _) = open(json!(1)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((body["credits"].clone(), body["openings"].as_array().unwrap().len()), (json!(1), 1));
    assert!(body["purchaseId"].is_string());
    let (status, body, _) = ctx.call("POST", &format!("/api/subscriptions/{sub}/open"), Some(&fan), Some(json!({ "quantity": 1 })), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::CONFLICT, "IDEMPOTENCY_CONFLICT"));

    assert_eq!(ctx.call("POST", &format!("/api/subscriptions/{sub}/cancel"), Some(&fan), None, &[]).await.1, json!({ "ok": true }));
    assert_eq!(ctx.call("POST", &format!("/api/subscriptions/{sub}/resume"), Some(&fan), None, &[]).await.1, json!({ "ok": true }));
    let (status, body, _) = ctx.call("POST", "/api/subscriptions/nope/cancel", Some(&fan), None, &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::NOT_FOUND, "NOT_FOUND"));
}

/// Check order: the purchases flag before the session, then the session, the key header, the body; no payment provider
/// in production is 503; a member already subscribed gets 409.
#[tokio::test]
async fn the_subscribe_route_checks_in_order() {
    let ctx = setup().await;
    let plan_id = plan(&ctx, &ctx.cookie(&ctx.demo.creator_user_id).await).await;
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, _, _) = ctx.call("POST", "/api/subscriptions", None, Some(json!({ "planId": plan_id })), &[("idempotency-key", &key())]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, body, _) = ctx.call("POST", "/api/subscriptions", Some(&fan), Some(json!({ "planId": plan_id })), &[]).await;
    assert_eq!((status, body["error"]["message"].clone()), (StatusCode::CONFLICT, json!("Missing Idempotency-Key header")));
    let (status, body, _) = ctx.call("POST", "/api/subscriptions", Some(&fan), Some(json!({ "planId": 3 })), &[("idempotency-key", &key())]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    ctx.call("POST", "/api/subscriptions", Some(&fan), Some(json!({ "planId": plan_id })), &[("idempotency-key", &key())]).await;
    let (status, body, _) = ctx.call("POST", "/api/subscriptions", Some(&fan), Some(json!({ "planId": plan_id })), &[("idempotency-key", &key())]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::CONFLICT, "ALREADY_SUBSCRIBED"));
    ctx.set_flag("purchases", false).await;
    let (status, body, _) = ctx.call("POST", "/api/subscriptions", None, Some(json!({ "planId": plan_id })), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::SERVICE_UNAVAILABLE, "FEATURE_DISABLED"));
}

/// Without a payment provider (production without play money), subscribing is 503 PAYMENT_PROVIDER_UNAVAILABLE.
#[tokio::test]
async fn subscribing_needs_a_payment_provider() {
    let ctx = common::setup_with(platform::Settings::development().with("NODE_ENV", "production").with("SEED_MASTER_KEY", test_support::DEV_MASTER_KEY)).await;
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, body, _) = ctx.call("POST", "/api/subscriptions", Some(&fan), Some(json!({ "planId": "x" })), &[("idempotency-key", &key())]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::SERVICE_UNAVAILABLE, "PAYMENT_PROVIDER_UNAVAILABLE"));
}
