//! # Feature: who may call the moderation routes
//!
//! Every `/api/admin/*` route needs a signed-in moderator (`requireAdmin`): without a session 401 UNAUTHENTICATED,
//! anyone else gets 404 NOT_FOUND — the same answer as a route that does not exist. With SUPER_ADMIN_EMAIL set, only
//! that account moderates (a plain ADMIN gets 404). The broadcast routes need the super admin itself
//! (`requireSuperAdmin`): without SUPER_ADMIN_EMAIL nobody reaches them. Reporting a photo only needs a session; the
//! public flags need nothing.
//!
//! ## What is tested
//! The guards of every handler of src/http.rs.
//!
//! ## How
//! Requests through the whole router (`common::send`) with no cookie, a member's session, an admin's session, with
//! and without SUPER_ADMIN_EMAIL.

mod common;

use axum::http::StatusCode;
use common::{send, setup, setup_with};
use platform::Settings;
use serde_json::json;

const ADMIN_ROUTES: [(&str, &str); 13] = [
    ("GET", "/api/admin/reports"),
    ("POST", "/api/admin/reports/x"),
    ("DELETE", "/api/admin/photos/x"),
    ("POST", "/api/admin/series/x"),
    ("GET", "/api/admin/users"),
    ("POST", "/api/admin/users/x"),
    ("GET", "/api/admin/log"),
    ("GET", "/api/admin/dashboard"),
    ("GET", "/api/admin/overview"),
    ("GET", "/api/admin/flags"),
    ("PUT", "/api/admin/flags"),
    ("GET", "/api/admin/broadcasts/recipients"),
    ("POST", "/api/admin/broadcasts/test"),
];

fn not_found() -> serde_json::Value {
    json!({ "error": { "code": "NOT_FOUND", "message": "NOT_FOUND" } })
}

/// No session: 401 "Sign in to continue." on every admin route and on the report route.
#[tokio::test]
async fn every_route_needs_a_session() {
    let ctx = setup().await;
    for (method, uri) in ADMIN_ROUTES.iter().chain(&[("POST", "/api/photos/x/report"), ("GET", "/api/admin/broadcasts"), ("POST", "/api/admin/broadcasts")]) {
        let (status, body, _) = send(&ctx.p, method, uri, None, Some("{}")).await;
        assert_eq!((status, body), (StatusCode::UNAUTHORIZED, json!({ "error": { "code": "UNAUTHENTICATED", "message": "Sign in to continue." } })), "{method} {uri}");
    }
}

/// A member who is not a moderator gets 404 everywhere under /api/admin.
#[tokio::test]
async fn a_member_gets_not_found_on_admin_routes() {
    let ctx = setup().await;
    let token = ctx.session_for(&ctx.fans[0]).await;
    for (method, uri) in ADMIN_ROUTES {
        let (status, body, _) = send(&ctx.p, method, uri, Some(&token), Some("{}")).await;
        assert_eq!((status, body), (StatusCode::NOT_FOUND, not_found()), "{method} {uri}");
    }
}

/// With SUPER_ADMIN_EMAIL set to someone else, a plain ADMIN is not a moderator (404); the super admin is, even before
/// being promoted (promotion on sign-in).
#[tokio::test]
async fn with_a_super_admin_only_that_account_moderates() {
    let ctx = setup_with(Settings::development().with("SUPER_ADMIN_EMAIL", "  FAN0@test.local ")).await;
    let admin = ctx.session_for(&ctx.admin).await;
    assert_eq!(send(&ctx.p, "GET", "/api/admin/log", Some(&admin), None).await.0, StatusCode::NOT_FOUND);
    let boss = ctx.session_for(&ctx.fans[0]).await;
    assert_eq!(send(&ctx.p, "GET", "/api/admin/log", Some(&boss), None).await.0, StatusCode::OK);
    let role: String = common::scalar(ctx.pool(), &format!(r#"SELECT "role"::text FROM "User" WHERE "id" = '{}'"#, ctx.fans[0])).await;
    assert_eq!(role, "ADMIN");
}

/// The broadcast routes need the super admin itself: without SUPER_ADMIN_EMAIL even an ADMIN gets 404.
#[tokio::test]
async fn broadcasts_are_for_the_super_admin_only() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    for (method, uri) in [("GET", "/api/admin/broadcasts"), ("POST", "/api/admin/broadcasts"), ("GET", "/api/admin/broadcasts/recipients"), ("POST", "/api/admin/broadcasts/test")] {
        assert_eq!(send(&ctx.p, method, uri, Some(&admin), Some("{}")).await.0, StatusCode::NOT_FOUND, "{method} {uri}");
    }
    let ctx2 = setup_with(Settings::development().with("SUPER_ADMIN_EMAIL", "admin@test.local")).await;
    let boss = ctx2.session_for(&ctx2.admin).await;
    assert_eq!(send(&ctx2.p, "GET", "/api/admin/broadcasts", Some(&boss), None).await.0, StatusCode::OK);
}

/// GET /api/flags needs no session and is never cached.
#[tokio::test]
async fn the_public_flags_need_nothing_and_are_not_cached() {
    let ctx = setup().await;
    let (status, body, headers) = send(&ctx.p, "GET", "/api/flags", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers.get("cache-control").unwrap(), "no-store");
    assert_eq!(body.as_object().unwrap().len(), 22);
    assert_eq!(body["purchases"], true);
}
