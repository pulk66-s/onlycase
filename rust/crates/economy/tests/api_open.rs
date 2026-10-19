//! # Feature: `POST /api/cases/{slug}/open`, buying and opening cases over HTTP
//!
//! Body `{ "quantity": 1 | 10 }`, header `Idempotency-Key` required. With the mock provider the draws come back at
//! once (200); with a real provider the answer would be 202 `{ redirectUrl }`. The JSON shape is what the front end's
//! opening animation reads (camelCase, tier info, photo URL). Replaying a request with the same key returns the same
//! draws. Domain refusals keep their code, status and message.
//!
//! ## What is tested
//! The `open_cases` handler (src/routes.rs) and the error rendering (src/http.rs), on top of the economy service.
//!
//! ## How
//! Real requests through the router (see `common`); the response JSON is inspected field by field.

mod common;

use axum::http::StatusCode;
use common::api::{api_setup as setup, call, error};
use serde_json::json;

/// A ×10 opening answers 200 with the fields the front end reads: purchaseId, shardBalance, seriesCompleted, pity,
/// and per draw index, nonce, isNew, shardsGained, tier {key,label,color,level,index}, photo {id,number,title,imageUrl,kind}.
#[tokio::test]
async fn opening_x10_returns_the_draws_in_the_json_shape_of_the_front_end() {
    let api = setup().await;
    let (status, body) = api.as_user(api.open().key().json(json!({ "quantity": 10 }))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let openings = body["openings"].as_array().unwrap();
    assert_eq!(openings.len(), 10);
    assert!(body["purchaseId"].is_string());
    assert!(body["shardBalance"].is_i64());
    assert!(body["seriesCompleted"].is_boolean());
    assert!(body["pity"]["sinceLegendary"].is_i64() && body["pity"]["sinceRare"].is_i64());
    let o = &openings[0];
    assert_eq!(o["index"], 0);
    assert_eq!(o["nonce"], 0);
    assert!(o["isNew"].is_boolean() && o["shardsGained"].is_i64());
    for field in ["key", "label", "color", "level", "index"] {
        assert!(!o["tier"][field].is_null(), "tier.{field}");
    }
    assert_eq!(o["photo"]["imageUrl"], format!("/api/photos/{}/image", o["photo"]["id"].as_str().unwrap()));
    assert_eq!(o["photo"]["kind"], "image");
    assert!(o["photo"]["number"].is_i64() && o["photo"]["title"].is_string());
}

/// Same key twice: identical response. Same key with another quantity: 409 IDEMPOTENCY_CONFLICT.
#[tokio::test]
async fn replaying_an_opening_with_the_same_key_returns_the_same_draws() {
    let api = setup().await;
    let first = api.as_user(api.open().header("idempotency-key", "same-key-123").json(json!({ "quantity": 1 }))).await;
    let again = api.as_user(api.open().header("idempotency-key", "same-key-123").json(json!({ "quantity": 1 }))).await;
    assert_eq!(first, again);
    let (status, body) = api.as_user(api.open().header("idempotency-key", "same-key-123").json(json!({ "quantity": 10 }))).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::CONFLICT, json!("IDEMPOTENCY_CONFLICT")));
}

/// No key: 409 "Missing Idempotency-Key header". Quantity 3, a string or missing: 400 INVALID_BODY. A body that is
/// not JSON: 500 INTERNAL (as in Node). A key too short: 409 IDEMPOTENCY_CONFLICT.
#[tokio::test]
async fn opening_checks_its_header_and_body() {
    let api = setup().await;
    assert_eq!(
        api.as_user(api.open().json(json!({ "quantity": 1 }))).await,
        (StatusCode::CONFLICT, error("IDEMPOTENCY_CONFLICT", "Missing Idempotency-Key header"))
    );
    for bad in [json!({ "quantity": 3 }), json!({ "quantity": "1" }), json!({})] {
        let (status, body) = api.as_user(api.open().key().json(bad)).await;
        assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")));
    }
    // `await req.json()` throws on a body that is not JSON: an uncaught exception, so a 500 in Node, kept as is.
    let (status, body) = api.as_user(api.open().key().raw("{not json")).await;
    assert_eq!((status, body), (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": { "code": "INTERNAL" } })));
    let (status, body) = api.as_user(api.open().header("idempotency-key", "short").json(json!({ "quantity": 1 }))).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::CONFLICT, json!("IDEMPOTENCY_CONFLICT")));
}

/// A domain refusal keeps its status and message (spending limit → 409); an unknown case is 404.
#[tokio::test]
async fn domain_errors_keep_their_status_and_message() {
    let api = setup().await;
    api.exec(&format!(r#"UPDATE "User" SET "weeklySpendLimitCents" = 100 WHERE "id" = '{}'"#, api.user)).await;
    assert_eq!(
        api.as_user(api.open().key().json(json!({ "quantity": 1 }))).await,
        (StatusCode::CONFLICT, error("SPEND_LIMIT_REACHED", "SPEND_LIMIT_REACHED"))
    );
    let (status, body) = api.as_user(call("POST", "/api/cases/nope/open").key().json(json!({ "quantity": 1 }))).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::NOT_FOUND, json!("NOT_FOUND")));
}
