//! # Feature: the `/api/fairness` routes, the verifiable draw over HTTP
//!
//! `GET /api/fairness` publishes the active seed's hash and the client seed; `PUT /api/fairness/client-seed` sets the
//! client seed; `POST /api/fairness/rotate` reveals the seed and returns the verification of its draws;
//! `GET /api/fairness/seeds/{id}/verify` re-runs that verification later. Dates are JavaScript-style (`…Z`).
//!
//! ## What is tested
//! The four fairness handlers (src/routes.rs), as one member's full cycle.
//!
//! ## How
//! State → invalid then valid client seed → ×10 opening → rotation → verification by id → unknown id.

mod common;

use axum::http::StatusCode;
use common::api::{api_setup as setup, call};
use serde_json::json;

/// The full cycle: hash published (64 hex), client seed refused then set, rotation reveals that very hash with 10
/// verified draws, the verify route returns the same report, an unknown seed is 404.
#[tokio::test]
async fn the_fairness_routes_publish_the_hash_take_the_client_seed_and_reveal_on_rotation() {
    let api = setup().await;
    let (status, state) = api.as_user(call("GET", "/api/fairness")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(state["clientSeed"], "test-seed");
    assert_eq!(state["clientSeedBound"], true);
    assert_eq!(state["nextNonce"], 0);
    assert_eq!(state["activeSeedHash"].as_str().unwrap().len(), 64);
    assert_eq!(state["revealedSeeds"], json!([]));

    let (status, body) = api.as_user(call("PUT", "/api/fairness/client-seed").json(json!({ "clientSeed": "no spaces" }))).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_CLIENT_SEED")));
    assert_eq!(api.as_user(call("PUT", "/api/fairness/client-seed").json(json!({ "clientSeed": "mine" }))).await, (StatusCode::OK, json!({ "clientSeed": "mine" })));

    api.as_user(api.open().key().json(json!({ "quantity": 10 }))).await;
    let (status, report) = api.as_user(call("POST", "/api/fairness/rotate")).await;
    assert_eq!(status, StatusCode::OK, "{report}");
    assert_eq!(report["hashMatches"], true);
    assert_eq!(report["checked"], 10);
    assert_eq!(report["seed"]["hash"], state["activeSeedHash"]);
    let revealed_at = report["seed"]["revealedAt"].as_str().unwrap();
    assert!(revealed_at.ends_with('Z') && revealed_at.len() == 24, "{revealed_at}");

    let id = report["seed"]["id"].as_str().unwrap();
    let (status, again) = api.as_user(call("GET", format!("/api/fairness/seeds/{id}/verify"))).await;
    assert_eq!((status, again), (StatusCode::OK, report));
    let (status, _) = api.as_user(call("GET", "/api/fairness/seeds/unknown/verify")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

/// The client seed body must be `{ clientSeed: string }`.
#[tokio::test]
async fn the_client_seed_body_is_validated() {
    let api = setup().await;
    let (status, body) = api.as_user(call("PUT", "/api/fairness/client-seed").json(json!({ "clientSeed": 42 }))).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")));
}
