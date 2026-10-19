//! # Feature: `POST /api/cases/{slug}/craft`, crafting a case over HTTP
//!
//! No body, header `Idempotency-Key` required. The answer is the opening's result plus its `cost` in shards, at the
//! same level (flattened), as the front end expects.
//!
//! ## What is tested
//! The `craft_case` handler (src/routes.rs).
//!
//! ## How
//! A craft without shards, then with a balance written in SQL.

mod common;

use axum::http::StatusCode;
use common::api::{api_setup as setup, error};

/// Without shards: 409 INSUFFICIENT_SHARDS. With 100 shards: 200, one opening, `cost` 46 next to `purchaseId`.
#[tokio::test]
async fn crafting_needs_shards_then_returns_the_draw_and_its_cost() {
    let api = setup().await;
    assert_eq!(api.as_user(api.craft().key()).await, (StatusCode::CONFLICT, error("INSUFFICIENT_SHARDS", "INSUFFICIENT_SHARDS")));
    api.exec(&format!(r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES ('{}', '{}', 100)"#, api.user, api.demo.series_id)).await;
    let (status, body) = api.as_user(api.craft().key()).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["cost"], 46);
    assert_eq!(body["openings"].as_array().unwrap().len(), 1);
    assert!(body["purchaseId"].is_string());
}

/// The key is required, like for a purchase.
#[tokio::test]
async fn crafting_requires_an_idempotency_key() {
    let api = setup().await;
    assert_eq!(api.as_user(api.craft()).await, (StatusCode::CONFLICT, error("IDEMPOTENCY_CONFLICT", "Missing Idempotency-Key header")));
}
