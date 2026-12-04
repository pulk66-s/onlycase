//! # Feature: brute force and address enumeration (`src/server/bruteforce.test.ts`)
//!
//! - Forgot password, resend verification and sign-up answer the same thing, with the same status, for a known and an
//!   unknown address, and without waiting for the mail server (the token and the email are made after the answer).
//! - Sign-up: an existing address is refused exactly like a new one (taken username, closed beta), and it is limited
//!   per address (5 per hour) as well as per IP.
//! - Access requests are limited per address (3 per hour); every IP key counts an IPv6 address for its whole /64.
//! - The email verification link: 30 tries per 15 minutes per address, then the answer of a wrong link.
//! - A password reset or change, an account deletion revoke the member's API tokens, like the TypeScript.
//! - The Google `state` is compared in constant time and must be a string.
//!
//! ## What is tested
//! The `/api/auth/*` handlers of `src/http.rs`, `accounts::{register, request_password_reset, reset_password}`,
//! `profile::change_password`, `account_deletion::delete_account`.
//!
//! ## How
//! Real requests through the router (`Ctx::call`) with an `X-Forwarded-For` per caller; a failing mail transport for
//! the "mail server down" case; background emails awaited with `platform::background::settle`.

mod common;

use std::sync::Arc;

use axum::http::StatusCode;
use common::{req, settings, setup, Ctx, PASSWORD};
use platform::background::settle;
use serde_json::{json, Value};

const IP: &str = "203.0.113.7";

fn body(email: &str, username: &str) -> Value {
    json!({ "email": email, "username": username, "password": PASSWORD, "acceptTerms": true, "adult": true })
}

async fn post(ctx: &Ctx, path: &str, b: Value, ip: &str) -> (StatusCode, Value) {
    let res = ctx.call(req("POST", path).json(b).header("x-forwarded-for", ip)).await;
    (res.status, res.json())
}

/// A verified `known@test.local` and an unverified `pending@test.local`, both with a password.
async fn accounts(ctx: &Ctx) {
    ctx.member("known", Some(PASSWORD)).await;
    ctx.member("pending", Some(PASSWORD)).await;
    ctx.exec(r#"UPDATE "User" SET "emailVerifiedAt" = NULL WHERE "username" = 'pending'"#).await;
}

/// 200 `{ ok: true }` for every address, even with the mail server down; only the existing accounts get a link.
#[tokio::test]
async fn forgot_and_resend_answer_the_same_for_known_and_unknown_addresses() {
    let db = test_support::TestDb::new().await;
    let mut p = platform::Platform::for_tests(db.pool.clone(), settings());
    p.mailer = platform::MailTransport::Failing("smtp down".into());
    let down = Ctx { p: Arc::new(p), db };
    down.set_flag("beta", false).await;
    accounts(&down).await;
    for email in ["known@test.local", "nobody@test.local"] {
        assert_eq!(post(&down, "/api/auth/forgot-password", json!({ "email": email }), IP).await, (StatusCode::OK, json!({ "ok": true })), "{email}");
    }
    for email in ["pending@test.local", "nobody@test.local"] {
        assert_eq!(post(&down, "/api/auth/resend-verification", json!({ "email": email }), IP).await, (StatusCode::OK, json!({ "ok": true })), "{email}");
    }
    settle().await;
    assert_eq!(down.count("EmailLog", r#""status" = 'FAILED'"#).await, 2, "the failures are logged, after the answer");

    let ctx = setup().await;
    accounts(&ctx).await;
    post(&ctx, "/api/auth/forgot-password", json!({ "email": "Known@Test.local" }), IP).await;
    post(&ctx, "/api/auth/forgot-password", json!({ "email": "nobody@test.local" }), IP).await;
    post(&ctx, "/api/auth/resend-verification", json!({ "email": "pending@test.local" }), IP).await;
    settle().await;
    let mut to: Vec<String> = ctx.sent().into_iter().map(|m| m.to).collect();
    to.sort();
    assert_eq!(to, ["known@test.local", "pending@test.local"]);
}

/// Sign-up: same answer for a new address, a verified one and an unverified one; links only for the new and the
/// unverified accounts, and no second account.
#[tokio::test]
async fn sign_up_answers_the_same_for_new_and_existing_addresses() {
    let ctx = setup().await;
    accounts(&ctx).await;
    for (email, username) in [("new@test.local", "newbie"), ("known@test.local", "free_name"), ("pending@test.local", "free_name2")] {
        assert_eq!(post(&ctx, "/api/auth/register", body(email, username), IP).await, (StatusCode::OK, json!({ "ok": true, "signedIn": false })), "{email}");
    }
    settle().await;
    let mut to: Vec<String> = ctx.sent().into_iter().map(|m| m.to).collect();
    to.sort();
    assert_eq!(to, ["new@test.local", "pending@test.local"]);
    assert_eq!(ctx.count("User", "").await, 3);
}

/// A taken username is refused whether or not the address exists (even the account's own username).
#[tokio::test]
async fn a_taken_username_is_refused_whatever_the_address() {
    let ctx = setup().await;
    accounts(&ctx).await;
    let unknown = post(&ctx, "/api/auth/register", body("nobody@test.local", "pending"), IP).await;
    assert_eq!((unknown.0, &unknown.1["error"]["code"]), (StatusCode::CONFLICT, &json!("USERNAME_TAKEN")));
    assert_eq!(post(&ctx, "/api/auth/register", body("known@test.local", "pending"), IP).await, unknown);
    assert_eq!(post(&ctx, "/api/auth/register", body("known@test.local", "known"), IP).await, unknown);
}

/// Closed beta: an unapproved address is refused the same way whether or not it has an account.
#[tokio::test]
async fn closed_beta_refuses_existing_and_unknown_addresses_alike() {
    let ctx = setup().await;
    accounts(&ctx).await;
    ctx.set_flag("beta", true).await;
    let unknown = post(&ctx, "/api/auth/register", body("nobody@test.local", "newbie"), IP).await;
    assert_eq!((unknown.0, &unknown.1["error"]["code"]), (StatusCode::FORBIDDEN, &json!("ACCESS_NOT_GRANTED")));
    assert_eq!(post(&ctx, "/api/auth/register", body("known@test.local", "newbie"), IP).await, unknown);
}

/// Sign-up: 5 per hour per address (from any IP), on top of 10 per hour per IP.
#[tokio::test]
async fn sign_up_is_limited_per_address() {
    let ctx = setup().await;
    accounts(&ctx).await;
    for i in 0..5 {
        let (status, _) = post(&ctx, "/api/auth/register", body("known@test.local", &format!("name_{i}")), &format!("198.51.100.{i}")).await;
        assert_eq!(status, StatusCode::OK);
    }
    assert_eq!(post(&ctx, "/api/auth/register", body("KNOWN@test.local", "name_x"), "198.51.100.99").await.0, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(post(&ctx, "/api/auth/register", body("nobody@test.local", "name_y"), "198.51.100.99").await.0, StatusCode::OK);
}

/// Access requests: one key per IPv6 /64 (rotating addresses inside it doesn't reset the limit), and 3 per address.
#[tokio::test]
async fn access_requests_are_limited_per_network_and_per_address() {
    let ctx = setup().await;
    let ask = |email: String| json!({ "email": email, "firstName": "P", "lastName": "Q", "username": "pq_user", "creator": false, "adult": true });
    for i in 0..5 {
        assert_eq!(post(&ctx, "/api/auth/request-access", ask(format!("p{i}@test.local")), &format!("2001:db8:1:2::{}", i + 1)).await.0, StatusCode::OK);
    }
    assert_eq!(post(&ctx, "/api/auth/request-access", ask("p9@test.local".into()), "2001:db8:1:2:ffff:ffff:ffff:ffff").await.0, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(post(&ctx, "/api/auth/request-access", ask("p10@test.local".into()), "2001:db8:1:3::1").await.0, StatusCode::OK);
    assert_eq!(ctx.count("RateLimitHit", r#""key" = 'request-access:2001:db8:1:2::/64'"#).await, 5);

    for i in 0..3 {
        assert_eq!(post(&ctx, "/api/auth/request-access", ask("same@test.local".into()), &format!("198.51.100.{i}")).await.0, StatusCode::OK);
    }
    assert_eq!(post(&ctx, "/api/auth/request-access", ask("Same@test.local".into()), "198.51.100.50").await.0, StatusCode::TOO_MANY_REQUESTS);
}

/// Past 30 tries in 15 minutes from one address, even a good verification link answers like a wrong one.
#[tokio::test]
async fn the_verification_link_is_limited_per_address() {
    let ctx = setup().await;
    accounts(&ctx).await;
    let open = |token: String, ip: &'static str| ctx.call(req("GET", format!("/api/auth/verify-email?token={token}")).header("x-forwarded-for", ip));
    for i in 0..30 {
        assert_eq!(open(format!("guess-{i}"), IP).await.location(), "http://app.test/?error=invalid_link");
    }
    post(&ctx, "/api/auth/resend-verification", json!({ "email": "pending@test.local" }), "198.51.100.1").await;
    settle().await;
    let token = ctx.verify_token("pending@test.local");
    assert_eq!(open(token.clone(), IP).await.location(), "http://app.test/?error=invalid_link");
    assert!(ctx.user("pending@test.local").await.email_verified_at.is_none());
    assert_eq!(open(token, "198.51.100.2").await.location(), "http://app.test/?verified=1");
}

async fn add_token(ctx: &Ctx, user_id: &str) {
    ctx.exec(&format!(
        r#"INSERT INTO "ApiToken" ("id", "userId", "name", "tokenHash", "scopes", "expiresAt") VALUES ('tok-{user_id}', '{user_id}', 't', 'hash-{user_id}', ARRAY['read'], now() + interval '1 day')"#
    ))
    .await;
}

/// A password reset, a password change and an account deletion revoke the API tokens with the sessions.
#[tokio::test]
async fn password_reset_change_and_deletion_revoke_api_tokens() {
    let ctx = setup().await;
    let ann = ctx.member("ann", Some(PASSWORD)).await;
    let bob = ctx.member("bob", Some(PASSWORD)).await;
    let cat = ctx.member("cat", Some(PASSWORD)).await;
    for u in [&ann, &bob, &cat] {
        add_token(&ctx, &u.id).await;
    }
    identity::accounts::request_password_reset(&ctx.p, "ann@test.local").await.unwrap();
    settle().await;
    identity::accounts::reset_password(&ctx.p, &ctx.reset_token("ann@test.local"), "a-new-password-1").await.unwrap();
    assert_eq!(ctx.count("ApiToken", &format!(r#""userId" = '{}'"#, ann.id)).await, 0);
    assert_eq!(ctx.count("ApiToken", "").await, 2);

    identity::profile::change_password(&ctx.p, &bob.id, Some(PASSWORD), "another-password-2").await.unwrap();
    assert_eq!(ctx.count("ApiToken", &format!(r#""userId" = '{}'"#, bob.id)).await, 0);

    identity::account_deletion::delete_account(&ctx.p, &cat.id, Some(PASSWORD)).await.unwrap();
    assert_eq!(ctx.count("ApiToken", "").await, 0);
}

/// Google: a state that differs from the cookie's (even by its length), or isn't a string, ends the sign-in.
#[tokio::test]
async fn the_google_state_must_match_exactly() {
    let ctx = common::setup_with(settings().with("GOOGLE_CLIENT_ID", "cid").with("GOOGLE_CLIENT_SECRET", "secret")).await;
    for (cookie, state) in [(json!({ "state": "st-1", "verifier": "v" }), "st-2"), (json!({ "state": "st-1", "verifier": "v" }), "st-10"), (json!({ "state": 12, "verifier": "v" }), "12")] {
        let value = identity::cookies::encode_uri_component(&cookie.to_string());
        let res = ctx.call(req("GET", format!("/api/auth/google/callback?code=c0de&state={state}")).cookie(format!("oc_oauth={value}"))).await;
        assert_eq!(res.location(), "http://app.test/?error=google_failed", "{cookie} {state}");
    }
}
