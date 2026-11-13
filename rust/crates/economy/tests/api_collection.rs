//! # Feature: `GET /api/series/{slug}/collection`, the collection page's data
//!
//! ## What is tested
//! The `collection` handler (src/routes.rs): JSON field names and values for a fresh fan, and 404 for an unknown
//! collection. The rules behind the values are tested in `economy/tests/collection.rs`.
//!
//! ## How
//! One request for a fan who owns nothing yet.

mod common;

use axum::http::StatusCode;
use common::api::{api_setup as setup, call};
use serde_json::{json, Value};

/// A fan who owns nothing: 0 of 18, balance 0, no completion date, the case craftable for 46 and buyable at its prices, no image URL.
#[tokio::test]
async fn the_collection_route_returns_the_collection_or_404() {
    let api = setup().await;
    let (status, body) = api.as_user(call("GET", format!("/api/series/{}/collection", api.demo.series_slug))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((body["owned"].clone(), body["total"].clone(), body["shardBalance"].clone()), (json!(0), json!(18), json!(0)));
    assert_eq!(body["completedAt"], Value::Null);
    assert_eq!(body["craftCases"][0]["cost"], 46);
    assert_eq!(
        body["buyCases"],
        json!([{ "slug": api.demo.case_slug, "name": "Case Golden Hour", "priceCents": 299, "bundlePriceCents": 2690, "openingFx": null }])
    );
    assert_eq!(body["photos"][0]["imageUrl"], Value::Null);
    assert!(body["photos"][0]["isBonus"].is_boolean());
    assert_eq!(body["series"]["slug"], api.demo.series_slug);
    let (status, _) = api.as_user(call("GET", "/api/series/nope/collection")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}
