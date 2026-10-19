//! # Feature: `GET /api/cases/{slug}/stats`, the public odds of a case
//!
//! Anyone, signed in or not, can read a case's announced, consolidated and observed rates (see `stats.rs` for the
//! rules). An unknown case is 404.
//!
//! ## What is tested
//! The `case_stats` handler of src/http.rs.
//!
//! ## How
//! Requests without a session cookie on the demo case, before and after openings.

mod common;

use axum::http::StatusCode;
use common::api::{api_setup as setup, call, error};
use serde_json::json;

/// Without a session: 200 with the case page fields, and the observed count after a ×10 opening.
#[tokio::test]
async fn the_stats_are_public() {
    let api = setup().await;
    let uri = format!("/api/cases/{}/stats", api.demo.case_slug);
    let (status, body) = api.send(call("GET", uri.clone()), false).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((body["case"]["slug"].clone(), body["totalOpenings"].clone()), (json!(api.demo.case_slug), json!(0)));
    for field in ["pity", "rarities", "legendary", "recentHighlights"] {
        assert!(!body[field].is_null(), "{field}");
    }
    api.as_user(api.open().key().json(json!({ "quantity": 10 }))).await;
    assert_eq!(api.send(call("GET", uri), false).await.1["totalOpenings"], json!(10));
}

/// An unknown case is 404 NOT_FOUND.
#[tokio::test]
async fn an_unknown_case_is_not_found() {
    let api = setup().await;
    assert_eq!(api.send(call("GET", "/api/cases/nope/stats"), false).await, (StatusCode::NOT_FOUND, error("NOT_FOUND", "NOT_FOUND")));
}
