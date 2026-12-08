//! # Feature: the Google sign-in routes (`/api/auth/google`, `/api/auth/google/callback`)
//!
//! `GET /api/auth/google` (`?consent=1` when the "18 + terms" box is ticked) redirects (303) to Google with a fresh
//! state and PKCE challenge, and keeps `{ state, verifier, consent }` in the `oc_oauth` cookie (path
//! `/api/auth/google`, 10 minutes, httpOnly). Without a Google client configured it redirects to
//! `/?error=google_unavailable`.
//!
//! The callback clears that cookie and redirects (303) home: `/` when signed in (with the session cookie), or
//! `/?error=…` — `google_denied` (Google returned an error), `google_failed` (missing or unreadable cookie, missing
//! code, state mismatch, rate limit, Google failure), `google_consent` (no consent for a new account),
//! `access_not_granted` (closed beta). A cookie holding JSON `null` is an uncaught TypeError in Node: a 500.
//!
//! ## What is tested
//! `google_start` and `google_callback` of `src/http.rs`, end to end with a fake Google.
//!
//! ## How
//! A local axum server plays Google's token and userinfo endpoints (`GOOGLE_TOKEN_URL`, `GOOGLE_USERINFO_URL`); the
//! callback is called with the `oc_oauth` cookie the start route set.

mod common;

use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use common::{req, settings, setup_with, Ctx};
use identity::cookies::encode_uri_component;
use serde_json::{json, Value};

/// A fake Google answering every token request and returning `info` as the user info.
async fn google_ctx(info: Value, open_beta: bool) -> Ctx {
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
    if open_beta {
        ctx.set_flag("beta", false).await;
    }
    ctx
}

fn oauth(state: &str, consent: bool) -> String {
    format!("oc_oauth={}", encode_uri_component(&json!({ "state": state, "verifier": "v", "consent": consent }).to_string()))
}

const CLEAR: &str = "oc_oauth=; Path=/api/auth/google; Max-Age=0";

/// The start route redirects to Google and keeps state, verifier and consent in the `oc_oauth` cookie.
#[tokio::test]
async fn the_start_route_redirects_to_google_and_keeps_the_flow_in_a_cookie() {
    let ctx = google_ctx(json!({}), true).await;
    let res = ctx.call(req("GET", "/api/auth/google?consent=1")).await;
    assert_eq!(res.status, StatusCode::SEE_OTHER);
    assert!(res.location().starts_with("https://accounts.google.com/o/oauth2/v2/auth?client_id=cid&redirect_uri=http%3A%2F%2Fapp.test%2Fapi%2Fauth%2Fgoogle%2Fcallback&"));
    let cookie = &res.set_cookies()[0];
    assert!(regex::Regex::new(r"^oc_oauth=%7B%22state%22%3A%22[\w-]{32}%22%2C%22verifier%22%3A%22[\w-]{64}%22%2C%22consent%22%3Atrue%7D; Path=/api/auth/google; Expires=[^;]+ GMT; Max-Age=600; HttpOnly; SameSite=lax$").unwrap().is_match(cookie), "{cookie}");
    let state = url::Url::parse(&res.location()).unwrap().query_pairs().find(|(k, _)| k == "state").unwrap().1.into_owned();
    assert!(cookie.contains(&state));
    assert!(ctx.call(req("GET", "/api/auth/google")).await.set_cookies()[0].contains("%22consent%22%3Afalse"));
}

/// Without a Google client: both routes send back home with `google_unavailable`.
#[tokio::test]
async fn without_a_google_client_both_routes_say_unavailable() {
    let ctx = setup_with(settings()).await;
    for path in ["/api/auth/google", "/api/auth/google/callback?code=x&state=s"] {
        let res = ctx.call(req("GET", path)).await;
        assert_eq!((res.status, res.location()), (StatusCode::SEE_OTHER, "http://app.test/?error=google_unavailable".to_string()));
        assert!(res.set_cookies().is_empty());
    }
}

/// A full sign-up through the callback: account created, session cookie set, the flow cookie cleared, back home.
#[tokio::test]
async fn the_callback_signs_up_and_signs_in() {
    let ctx = google_ctx(json!({ "sub": "g-1", "email": "new@test.local", "email_verified": true, "name": "New" }), true).await;
    let res = ctx.call(req("GET", "/api/auth/google/callback?code=abc&state=s1").cookie(oauth("s1", true))).await;
    assert_eq!((res.status, res.location()), (StatusCode::SEE_OTHER, "http://app.test/".to_string()));
    assert_eq!(res.set_cookies()[0], CLEAR);
    assert!(res.session_token().is_some());
    assert_eq!(ctx.user("new@test.local").await.google_id.as_deref(), Some("g-1"));
}

/// Two-factor authentication (flag twoFactor): an account with 2FA comes back to the code step (`/?twofactor=1`) with
/// the `oc_2fa` cookie and no session; the pending sign-in remembers it came from Google. Flag off: signed in as before.
#[tokio::test]
async fn the_callback_sends_an_account_with_two_factor_to_the_code_step() {
    let ctx = google_ctx(json!({ "sub": "g-2", "email": "two@test.local", "email_verified": true, "name": "Two" }), true).await;
    let first = ctx.call(req("GET", "/api/auth/google/callback?code=abc&state=s1").cookie(oauth("s1", true))).await;
    let user = ctx.user("two@test.local").await;
    assert!(first.session_token().is_some());
    sqlx::query(r#"INSERT INTO "TwoFactor" ("userId", "secret", "keyId", "enabledAt") VALUES ($1, '\x00', 'k', now())"#).bind(&user.id).execute(ctx.pool()).await.unwrap();
    // Flag off (the default): the same answer as before.
    let off = ctx.call(req("GET", "/api/auth/google/callback?code=abc&state=s2").cookie(oauth("s2", false))).await;
    assert_eq!(off.location(), "http://app.test/");
    assert!(off.session_token().is_some());

    ctx.set_flag("twoFactor", true).await;
    let res = ctx.call(req("GET", "/api/auth/google/callback?code=abc&state=s3").cookie(oauth("s3", false))).await;
    assert_eq!((res.status, res.location()), (StatusCode::SEE_OTHER, "http://app.test/?twofactor=1".to_string()));
    let cookies = res.set_cookies();
    assert_eq!(cookies[0], CLEAR);
    assert!(cookies[1].starts_with("oc_2fa=") && cookies[1].contains("Path=/api/auth/two-factor; Expires="), "{cookies:?}");
    assert!(res.session_token().is_none());
    let method: String = sqlx::query_scalar(r#"SELECT "method" FROM "TwoFactorChallenge" WHERE "userId" = $1"#).bind(&user.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(method, "google");
}

/// Every refusal of the callback, with its error code in the redirect and the flow cookie cleared.
#[tokio::test]
async fn the_callback_refusals_redirect_with_their_error() {
    let ctx = google_ctx(json!({ "sub": "g-1", "email": "new@test.local", "email_verified": true }), true).await;
    let cases = [
        (req("GET", "/api/auth/google/callback?error=access_denied&code=abc&state=s1").cookie(oauth("s1", true)), "google_denied"),
        (req("GET", "/api/auth/google/callback?code=abc&state=s1"), "google_failed"),
        (req("GET", "/api/auth/google/callback?code=abc&state=s1").cookie("oc_oauth=not-json"), "google_failed"),
        (req("GET", "/api/auth/google/callback?state=s1").cookie(oauth("s1", true)), "google_failed"),
        (req("GET", "/api/auth/google/callback?code=abc&state=other").cookie(oauth("s1", true)), "google_failed"),
        (req("GET", "/api/auth/google/callback?code=abc&state=s1").cookie(format!("oc_oauth={}", encode_uri_component("\"s1\""))), "google_failed"),
        (req("GET", "/api/auth/google/callback?code=abc&state=s1").cookie(oauth("s1", false)), "google_consent"),
    ];
    for (request, error) in cases {
        let uri = request.uri.clone();
        let res = ctx.call(request).await;
        assert_eq!((res.status, res.location()), (StatusCode::SEE_OTHER, format!("http://app.test/?error={error}")), "{uri}");
        assert_eq!(res.set_cookies(), vec![CLEAR.to_string()], "{uri}");
    }
}

/// During the closed beta an unapproved address gets `access_not_granted`.
#[tokio::test]
async fn the_callback_says_access_not_granted_in_the_closed_beta() {
    let ctx = google_ctx(json!({ "sub": "g-1", "email": "new@test.local", "email_verified": true }), false).await;
    let res = ctx.call(req("GET", "/api/auth/google/callback?code=abc&state=s1").cookie(oauth("s1", true))).await;
    assert_eq!(res.location(), "http://app.test/?error=access_not_granted");
}

/// An incomplete Google profile, or too many callbacks from one IP (30 per 15 min), is `google_failed`.
#[tokio::test]
async fn an_incomplete_profile_or_the_rate_limit_is_google_failed() {
    let ctx = google_ctx(json!({ "sub": "g-1" }), true).await;
    let res = ctx.call(req("GET", "/api/auth/google/callback?code=abc&state=s1").cookie(oauth("s1", true))).await;
    assert_eq!(res.location(), "http://app.test/?error=google_failed");
    ctx.exec(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT 'google-ip:local', now() FROM generate_series(1, 30)"#).await;
    let res = ctx.call(req("GET", "/api/auth/google/callback?code=abc&state=s1").cookie(oauth("s1", true))).await;
    assert_eq!(res.location(), "http://app.test/?error=google_failed");
}

/// The referral cookie reaches the Google sign-up.
#[tokio::test]
async fn the_referral_cookie_reaches_the_google_sign_up() {
    let ctx = google_ctx(json!({ "sub": "g-1", "email": "new@test.local", "email_verified": true }), true).await;
    let referrer = ctx.member("parrain", None).await;
    let code = engagement::referrals::ensure_referral_code(&ctx.p, &referrer.id).await.unwrap();
    ctx.call(req("GET", "/api/auth/google/callback?code=abc&state=s1").cookie(format!("{}; oc_ref={code}", oauth("s1", true)))).await;
    assert_eq!(ctx.user("new@test.local").await.referred_by_id.as_deref(), Some(referrer.id.as_str()));
}

/// A flow cookie holding JSON `null` throws in Node (a 500), once a code is present.
#[tokio::test]
async fn a_null_flow_cookie_is_a_500_as_in_node() {
    let ctx = google_ctx(json!({}), true).await;
    let res = ctx.call(req("GET", "/api/auth/google/callback?code=abc&state=s1").cookie("oc_oauth=null")).await;
    assert_eq!(res.status, StatusCode::INTERNAL_SERVER_ERROR);
    let res = ctx.call(req("GET", "/api/auth/google/callback?state=s1").cookie("oc_oauth=null")).await;
    assert_eq!(res.location(), "http://app.test/?error=google_failed");
}
