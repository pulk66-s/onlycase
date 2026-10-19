//! # Feature: the page routes composed by the engagement service
//!
//! `GET /api/cases/{slug}` (signed in or not), `GET /api/creator` (the studio with its plans and streak goals; creator
//! null and empty lists when creator mode was never enabled) and `GET /api/creators/{handle}` (the public page with its
//! plans and, while streaks are on, the streak block) answer with the JSON the front end reads.
//!
//! ## What is tested
//! The `case`, `studio` and `creator_page` handlers of src/http.rs.
//!
//! ## How
//! Requests through the whole router (`common::Ctx::call`), with the common layers.

mod common;

use axum::http::StatusCode;
use common::{err_code, setup};
use engagement::subscriptions::{create_plan, PlanInput};
use serde_json::{json, Value};

async fn with_plan(ctx: &common::Ctx) {
    create_plan(&ctx.p, &ctx.demo.creator_user_id, PlanInput { case_id: ctx.demo.case_id.clone(), name: "Weekly fan".into(), description: None, price_cents: 499, interval_days: 7, cases_per_interval: 2 }).await.unwrap();
}

/// Signed out the case page has no personal data; signed in it has; a draft is 404.
#[tokio::test]
async fn the_case_page_route() {
    let ctx = setup().await;
    with_plan(&ctx).await;
    let (status, page, _) = ctx.call("GET", "/api/cases/golden-hour", None, None, &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((page["me"].clone(), page["plans"][0]["name"].clone()), (Value::Null, json!("Weekly fan")));
    let cookie = ctx.cookie(&ctx.fan).await;
    let (_, page, _) = ctx.call("GET", "/api/cases/golden-hour", Some(&cookie), None, &[]).await;
    assert!(page["me"].is_object() && page["collection"].is_object());
    let (status, body, _) = ctx.call("GET", "/api/cases/nope", None, None, &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::NOT_FOUND, "NOT_FOUND"));
}

/// The studio: a member who never enabled creator mode gets creator null and empty plans and goals; a creator gets
/// their plans and goals; signed out is 401.
#[tokio::test]
async fn the_studio_route() {
    let ctx = setup().await;
    with_plan(&ctx).await;
    let (status, _, _) = ctx.call("GET", "/api/creator", None, None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, body, _) = ctx.call("GET", "/api/creator", Some(&fan), None, &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((body["creator"].clone(), body["plans"].clone(), body["streaks"].clone()), (Value::Null, json!([]), json!({ "onStreak": 0, "goals": [] })));
    let creator = ctx.cookie(&ctx.demo.creator_user_id).await;
    let (_, body, _) = ctx.call("GET", "/api/creator", Some(&creator), None, &[]).await;
    assert_eq!(body["creator"]["handle"], json!("lunarivera"));
    assert_eq!(body["plans"][0]["name"], json!("Weekly fan"));
    assert_eq!(body["plans"][0]["case"]["seriesTitle"], json!("Golden Hour"));
    assert!(body["series"].is_array());
}

/// The public creator page: plans, the streak block (null while streaks are off), 401 signed out, 404 unknown.
#[tokio::test]
async fn the_creator_page_route() {
    let ctx = setup().await;
    with_plan(&ctx).await;
    let cookie = ctx.cookie(&ctx.fan).await;
    let (status, body, _) = ctx.call("GET", "/api/creators/lunarivera", Some(&cookie), None, &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["handle"], json!("lunarivera"));
    assert!(body.get("creatorId").is_none());
    assert_eq!(body["plans"][0]["case"]["slug"], json!("golden-hour"));
    assert_eq!(body["streak"]["me"], json!({ "current": 0, "best": 0, "checkedInToday": false }));
    ctx.set_flag("streaks", false).await;
    let (_, body, _) = ctx.call("GET", "/api/creators/lunarivera", Some(&cookie), None, &[]).await;
    assert_eq!(body["streak"], Value::Null);
    assert_eq!(ctx.call("GET", "/api/creators/lunarivera", None, None, &[]).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(ctx.call("GET", "/api/creators/nobody", Some(&cookie), None, &[]).await.0, StatusCode::NOT_FOUND);
}
