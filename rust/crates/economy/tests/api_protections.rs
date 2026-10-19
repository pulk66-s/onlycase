//! # Feature: protections in front of every economy route
//!
//! - **Kill switch**: a feature switched off by an admin answers 503 `FEATURE_DISABLED`, checked *before* the session,
//!   as in Next (the order of checks decides which error a client sees).
//! - **CSRF**: on top of SameSite=Lax, a state-changing request (not GET/HEAD/OPTIONS) whose `Origin` is neither the
//!   request's `Host` nor `APP_URL`'s host is refused with 403 `FORBIDDEN_ORIGIN`. No `Origin` header: accepted.
//!   Hosts compare like JavaScript's `URL.host` (the default port is left out).
//! - **Rate limit**: at most 30 openings per minute (and 500 per hour) per member, any kind of opening.
//!
//! ## What is tested
//! The handlers' check order, the `same_origin` middleware (src/http.rs) and `limit_openings`.
//!
//! ## How
//! Flags written in SQL; requests with forged `Origin` headers; 31 single openings in a row.

mod common;

use axum::http::StatusCode;
use common::api::{api_setup as setup, call, error};
use serde_json::json;

/// With `purchases` off, the opening route answers 503 to everyone, signed in or not.
#[tokio::test]
async fn a_switched_off_feature_answers_before_the_session_is_checked() {
    let api = setup().await;
    api.set_flag("purchases", false).await;
    let expected = (StatusCode::SERVICE_UNAVAILABLE, error("FEATURE_DISABLED", "This feature is temporarily unavailable."));
    assert_eq!(api.send(api.open().key().json(json!({ "quantity": 1 })), false).await, expected);
    assert_eq!(api.as_user(api.open().key().json(json!({ "quantity": 1 }))).await, expected);
}

/// `craft` and `decraft` have their own switches.
#[tokio::test]
async fn craft_and_decraft_have_their_own_switches() {
    let api = setup().await;
    api.set_flag("craft", false).await;
    api.set_flag("decraft", false).await;
    assert_eq!(api.as_user(api.craft().key()).await.0, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(api.as_user(call("POST", "/api/decraft").json(json!({ "items": [] }))).await.0, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(api.as_user(api.open().key().json(json!({ "quantity": 1 }))).await.0, StatusCode::OK);
}

/// Foreign origin or unparsable origin: 403. APP_URL's host (with or without its default port), the request's own
/// host, or no Origin at all: accepted. GET requests are never refused.
#[tokio::test]
async fn a_state_changing_request_from_another_site_is_refused() {
    let api = setup().await;
    let open = || api.open().key().json(json!({ "quantity": 1 }));
    let refused = (StatusCode::FORBIDDEN, error("FORBIDDEN_ORIGIN", "Origin not allowed"));
    assert_eq!(api.as_user(open().header("origin", "https://evil.example")).await, refused);
    assert_eq!(api.as_user(open().header("origin", "null")).await, refused);
    assert_eq!(api.as_user(open().header("origin", "https://onlycase.fr")).await.0, StatusCode::OK);
    assert_eq!(api.as_user(open().header("origin", "https://onlycase.fr:443")).await.0, StatusCode::OK);
    assert_eq!(api.as_user(open().header("origin", "http://localhost:4001")).await.0, StatusCode::OK);
    assert_eq!(api.as_user(open()).await.0, StatusCode::OK);
    assert_eq!(api.as_user(call("GET", "/api/fairness").header("origin", "https://evil.example")).await.0, StatusCode::OK);
}

/// 30 openings in a minute go through; the 31st is 429 RATE_LIMITED.
#[tokio::test]
async fn openings_are_rate_limited_per_member() {
    let api = setup().await;
    for _ in 0..30 {
        assert_eq!(api.as_user(api.open().key().json(json!({ "quantity": 1 }))).await.0, StatusCode::OK);
    }
    let (status, body) = api.as_user(api.open().key().json(json!({ "quantity": 1 }))).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::TOO_MANY_REQUESTS, json!("RATE_LIMITED")));
}
