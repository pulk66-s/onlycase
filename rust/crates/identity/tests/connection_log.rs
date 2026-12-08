//! # Feature: the connection log (LCEN)
//!
//! Every sign-in attempt is a row of `ConnectionLog`: password sign-in (success, wrong password, unknown address,
//! suspended account…), Google callback (success, refusal after the code exchange), account created from a beta
//! invitation (signed in at once). It keeps the matching account (or none), the address behind the proxy (last entry of
//! X-Forwarded-For), the browser cut at 300 characters, the method, the outcome and the error code — never a password, a
//! token or the address typed in. Attempts turned away before any credential is checked (rate limit, Google sign-in
//! cancelled) are not logged. The rows survive account deletion and are purged after a year (`moderation` crate tests).
//!
//! ## What is tested
//! `platform::connection_log::{record, record_password_failure, client_of}` through the routes of `src/http.rs` — the tests
//! of `src/server/connection-log.test.ts` (API bearer tokens excepted: `/api/mcp` is not ported).
//!
//! ## How
//! Real requests through the router (`Ctx::call`) with `X-Forwarded-For` and `User-Agent`; a local axum server plays
//! Google; the rows are read back in SQL.

mod common;

use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use common::{req, settings, setup, setup_with, Ctx, PASSWORD};
use identity::cookies::encode_uri_component;
use platform::connection_log::{client_of, record, Client, MAX_USER_AGENT};
use serde_json::{json, Value};

const IP: &str = "203.0.113.7";

type Row = (String, bool, Option<String>, Option<String>);

async fn rows(ctx: &Ctx) -> Vec<Row> {
    sqlx::query_as(r#"SELECT "method", "success", "userId", "reason" FROM "ConnectionLog" ORDER BY "createdAt", "id""#).fetch_all(ctx.pool()).await.unwrap()
}

fn row(method: &str, success: bool, user: Option<&str>, reason: Option<&str>) -> Row {
    (method.into(), success, user.map(str::to_string), reason.map(str::to_string))
}

async fn login(ctx: &Ctx, email: &str, password: &str) -> StatusCode {
    let r = req("POST", "/api/auth/login").header("x-forwarded-for", format!("6.6.6.6, {IP}")).header("user-agent", "TestBrowser/1.0");
    ctx.call(r.json(json!({ "email": email, "password": password }))).await.status
}

/// Password: a row for the sign-in and one for each refusal, with the matching account (none for an unknown address), the
/// address behind the proxy and the browser.
#[tokio::test]
async fn password_sign_ins_and_refusals_are_logged() {
    let ctx = setup().await;
    let ann = ctx.member("ann", Some(PASSWORD)).await;
    assert_eq!(login(&ctx, "ANN@test.local", PASSWORD).await, StatusCode::OK);
    assert_eq!(login(&ctx, "ann@test.local", "wrong-password").await, StatusCode::UNAUTHORIZED);
    assert_eq!(login(&ctx, "nobody@test.local", PASSWORD).await, StatusCode::UNAUTHORIZED);
    ctx.exec(r#"UPDATE "User" SET "bannedAt" = now()"#).await;
    assert_eq!(login(&ctx, "ann@test.local", PASSWORD).await, StatusCode::FORBIDDEN);
    assert_eq!(
        rows(&ctx).await,
        vec![
            row("password", true, Some(&ann.id), None),
            row("password", false, Some(&ann.id), Some("INVALID_CREDENTIALS")),
            row("password", false, None, Some("INVALID_CREDENTIALS")),
            row("password", false, Some(&ann.id), Some("ACCOUNT_BANNED")),
        ]
    );
    let (ip, ua): (String, Option<String>) = sqlx::query_as(r#"SELECT "ip", "userAgent" FROM "ConnectionLog" LIMIT 1"#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((ip.as_str(), ua.as_deref()), (IP, Some("TestBrowser/1.0")));
}

/// A rate-limited attempt is not logged (it never reaches the credentials check).
#[tokio::test]
async fn a_rate_limited_attempt_is_not_logged() {
    let ctx = setup().await;
    ctx.member("ann", Some(PASSWORD)).await;
    ctx.exec(&format!(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT 'login-ip:{IP}', now() FROM generate_series(1, 30)"#)).await;
    assert_eq!(login(&ctx, "ann@test.local", PASSWORD).await, StatusCode::TOO_MANY_REQUESTS);
    assert!(rows(&ctx).await.is_empty());
}

/// Nothing secret in the log: no password, no session token, not the address typed in.
#[tokio::test]
async fn no_password_token_or_typed_address_is_stored() {
    let ctx = setup().await;
    ctx.member("ann", Some(PASSWORD)).await;
    let res = ctx.call(req("POST", "/api/auth/login").json(json!({ "email": "ann@test.local", "password": PASSWORD }))).await;
    let session = res.session_token().unwrap();
    login(&ctx, "ann@test.local", "wrong-password").await;
    login(&ctx, "nobody@test.local", "guessed-secret").await;
    let dump: Vec<String> = sqlx::query_scalar(r#"SELECT row_to_json(c)::text FROM "ConnectionLog" c"#).fetch_all(ctx.pool()).await.unwrap();
    let dump = dump.join("\n");
    assert_eq!(rows(&ctx).await.len(), 3);
    for secret in [PASSWORD, "wrong-password", "guessed-secret", "nobody@test.local", "ann@test.local", session.as_str(), &platform::session::sha256(&session)] {
        assert!(!dump.contains(secret), "{secret} in {dump}");
    }
}

/// An account created from a beta invitation is signed in at once: a "register" connection.
#[tokio::test]
async fn an_invited_sign_up_is_a_connection() {
    let ctx = setup_with(settings()).await;
    identity::access_requests::request_access(&ctx.p, identity::access_requests::AccessInput { email: "jeanne@test.local", first_name: "Jeanne", last_name: "Martin", username: "jeanne", creator: false, message: None, locale: None, referral_code: None }).await.unwrap();
    let id: String = sqlx::query_scalar(r#"SELECT "id" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    identity::access_requests::decide_access_request(&ctx.p, &id, true, None).await.unwrap();
    let token = ctx.invite_token("jeanne@test.local");
    let body = json!({ "email": "", "username": "jeanne", "password": PASSWORD, "acceptTerms": true, "adult": true, "inviteToken": token });
    assert_eq!(ctx.call(req("POST", "/api/auth/register").json(body)).await.json(), json!({ "ok": true, "signedIn": true }));
    platform::background::settle().await;
    let jeanne = ctx.user("jeanne@test.local").await;
    assert_eq!(rows(&ctx).await, vec![row("register", true, Some(&jeanne.id), None)]);
}

async fn google_ctx(info: Value) -> Ctx {
    let app = Router::new().route("/token", post(|| async { Json(json!({ "access_token": "t" })) })).route("/userinfo", get(move || async move { Json(info) }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let ctx = setup_with(
        settings()
            .with("GOOGLE_CLIENT_ID", "cid")
            .with("GOOGLE_CLIENT_SECRET", "secret")
            .with("GOOGLE_TOKEN_URL", &format!("http://{addr}/token"))
            .with("GOOGLE_USERINFO_URL", &format!("http://{addr}/userinfo")),
    )
    .await;
    ctx.set_flag("beta", false).await;
    ctx
}

async fn google(ctx: &Ctx, query: &str) -> String {
    let cookie = format!("oc_oauth={}", encode_uri_component(&json!({ "state": "s1", "verifier": "v", "consent": true }).to_string()));
    let r = req("GET", format!("/api/auth/google/callback?{query}")).cookie(cookie).header("x-forwarded-for", IP).header("user-agent", "TestBrowser/1.0");
    ctx.call(r).await.location()
}

/// Google: a row for the sign-in and for a refusal after the code exchange (with the account it matched); a sign-in
/// cancelled at Google and a rate-limited callback are not logged.
#[tokio::test]
async fn google_sign_ins_and_refusals_are_logged() {
    let ctx = google_ctx(json!({ "sub": "g-ann", "email": "ann@test.local", "email_verified": true })).await;
    let ann = ctx.member("ann", None).await;
    assert_eq!(google(&ctx, "code=abc&state=s1").await, "http://app.test/");
    ctx.exec(r#"UPDATE "User" SET "bannedAt" = now()"#).await;
    assert_eq!(google(&ctx, "code=abc&state=s1").await, "http://app.test/?error=google_failed");
    assert_eq!(google(&ctx, "error=access_denied&code=abc&state=s1").await, "http://app.test/?error=google_denied");
    ctx.exec(&format!(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT 'google-ip:{IP}', now() FROM generate_series(1, 30)"#)).await;
    assert_eq!(google(&ctx, "code=abc&state=s1").await, "http://app.test/?error=google_failed");
    assert_eq!(rows(&ctx).await, vec![row("google", true, Some(&ann.id), None), row("google", false, Some(&ann.id), Some("ACCOUNT_BANNED"))]);
}

/// A Google failure with no profile (here an incomplete one) is logged without an account, reason ERROR.
#[tokio::test]
async fn a_google_failure_without_a_profile_has_no_account() {
    let ctx = google_ctx(json!({ "sub": "g-1" })).await;
    assert_eq!(google(&ctx, "code=abc&state=s1").await, "http://app.test/?error=google_failed");
    assert_eq!(rows(&ctx).await, vec![row("google", false, None, Some("ERROR"))]);
}

/// The browser is cut at 300 characters; without proxy headers the address is "local"; a row that can't be written
/// (unknown account) never fails the caller.
#[tokio::test]
async fn long_browsers_are_cut_and_a_broken_log_never_fails() {
    let ctx = setup().await;
    let ann = ctx.member("ann", None).await;
    let mut headers = axum::http::HeaderMap::new();
    headers.insert("user-agent", "x".repeat(1000).parse().unwrap());
    record(&ctx.p, &client_of(&headers), "password", true, Some(&ann.id), None).await;
    let (ip, ua): (String, String) = sqlx::query_as(r#"SELECT "ip", "userAgent" FROM "ConnectionLog""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((ip.as_str(), ua.len()), ("local", MAX_USER_AGENT));
    record(&ctx.p, &Client { ip: IP.into(), user_agent: None }, "password", true, Some("no-such-user"), None).await;
    assert_eq!(rows(&ctx).await.len(), 1);
}
