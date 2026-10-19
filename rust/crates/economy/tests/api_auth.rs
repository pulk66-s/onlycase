//! # Feature: only a signed-in member reaches the economy
//!
//! The session is the `oc_session` cookie (httpOnly, set by the Next.js sign-in); only its SHA-256 is stored in
//! `Session`. A session counts only if it has not expired, the email is verified and the account is not banned; an
//! expired session is deleted when seen. Without a valid session every route answers 401 `UNAUTHENTICATED`, exactly
//! like `requireUser()` in Node.
//!
//! ## What is tested
//! `require_user` (src/auth.rs) through every route of the router.
//!
//! ## How
//! Requests without a cookie on each route; then sessions created in SQL for an expired session, an unverified email
//! and a banned account.

mod common;

use axum::http::StatusCode;
use chrono::Duration;
use common::api::{api_setup as setup, call, error};
use serde_json::json;
use test_support::{create_fan, create_session, create_user, now, NewUser};

/// Each of the 8 routes answers 401 with the "Sign in to continue." message when no session cookie is sent.
#[tokio::test]
async fn every_route_needs_a_session() {
    let api = setup().await;
    let routes = [
        api.open().key().json(json!({ "quantity": 1 })),
        api.craft().key(),
        call("POST", "/api/decraft").json(json!({ "items": [{ "photoId": "x", "count": 1 }] })),
        call("GET", format!("/api/series/{}/collection", api.demo.series_slug)),
        call("GET", "/api/fairness"),
        call("PUT", "/api/fairness/client-seed").json(json!({ "clientSeed": "abc" })),
        call("POST", "/api/fairness/rotate"),
        call("GET", "/api/fairness/seeds/x/verify"),
    ];
    for c in routes {
        let uri = c.uri.clone();
        assert_eq!(api.send(c, false).await, (StatusCode::UNAUTHORIZED, error("UNAUTHENTICATED", "Sign in to continue.")), "{uri}");
    }
}

/// The session cookie is found among other cookies, and a valid one is accepted.
#[tokio::test]
async fn a_valid_session_cookie_is_accepted_among_other_cookies() {
    let api = setup().await;
    assert_eq!(api.as_user(call("GET", "/api/fairness")).await.0, StatusCode::OK);
}

/// Expired session, unverified email, banned account: all signed out (401); the expired session row is deleted.
#[tokio::test]
async fn an_expired_session_an_unverified_email_or_a_ban_is_signed_out() {
    let api = setup().await;
    let pool = &api.db.pool;
    let expired = create_session(pool, &api.user, now() - Duration::seconds(1)).await;
    let unverified = create_user(pool, NewUser { email: "u@test.local", username: "u", ..Default::default() }).await;
    let unverified = create_session(pool, &unverified, now() + Duration::days(1)).await;
    let banned = create_fan(pool, "b@test.local", "b").await;
    api.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{banned}'"#)).await;
    let banned = create_session(pool, &banned, now() + Duration::days(1)).await;
    for token in [&expired, &unverified, &banned] {
        let (status, _) = api.send(call("GET", "/api/fairness").header("cookie", format!("oc_session={token}")), false).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
    let left: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Session" WHERE "expiresAt" < now()"#).fetch_one(pool).await.unwrap();
    assert_eq!(left, 0, "the expired session is deleted");
}

/// An unknown token is not a session.
#[tokio::test]
async fn an_unknown_token_is_signed_out() {
    let api = setup().await;
    let (status, _) = api.send(call("GET", "/api/fairness").header("cookie", "oc_session=forged"), false).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}
