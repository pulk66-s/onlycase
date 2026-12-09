//! # Feature: Google sign-in (create, sign back in, link)
//!
//! A verified Google identity signs back into the account it is linked to; otherwise it is linked to the account with
//! the same address — and a never-verified password on that account is erased (someone else may have created it with
//! this address) — unless that account is linked to another Google identity. With no account at all, a new one is
//! created, already verified, but only with the "18 + terms" consent, while sign-ups are open (`signups` flag) and,
//! during the closed beta, for an approved address. Its username comes from the Google name (a free variant with 4
//! random digits when taken). A banned account stays out.
//!
//! The OAuth exchange itself (`fetch_google_profile`, `start_google_flow`) is tested against a local fake Google.
//!
//! ## What is tested
//! `accounts::login_with_google`, `google::{start_google_flow, fetch_google_profile, code_challenge, google_configured}`.
//!
//! ## How
//! Port of `describe("Google")` of `accounts.test.ts`, of the Google test of `flags.test.ts` and of the Google beta
//! test of `beta.test.ts`, plus every branch. The fake Google is an axum server on 127.0.0.1 whose URLs are given
//! through `GOOGLE_TOKEN_URL` / `GOOGLE_USERINFO_URL`; it records what it receives.

mod common;

use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use common::{code, settings, setup, setup_with, signup, PASSWORD};
use identity::accounts::{login, login_with_google, register, verify_email, GoogleProfile};
use identity::google::{code_challenge, fetch_google_profile, google_configured, start_google_flow};
use platform::ErrorCode;
use serde_json::{json, Value};

fn g(sub: &str, email: &str, name: Option<&str>) -> GoogleProfile {
    GoogleProfile { sub: sub.into(), email: email.into(), email_verified: true, name: name.map(str::to_string) }
}

/// An already-verified account without a password, only with consent; signing back in needs no consent.
#[tokio::test]
async fn creates_an_already_verified_account_only_with_consent() {
    let ctx = setup().await;
    let new = g("g-1", "newuser@test.local", Some("New User"));
    assert_eq!(code(login_with_google(&ctx.p, &new, false, None).await), ErrorCode::CONSENT_REQUIRED);
    let u = login_with_google(&ctx.p, &new, true, None).await.unwrap();
    assert!(u.email_verified_at.is_some());
    assert_eq!(u.password_hash, None);
    assert!(u.username.starts_with("newuser"));
    assert_eq!(u.google_id.as_deref(), Some("g-1"));
    assert_eq!(u.terms_version.as_deref(), Some(economy::company::terms_version_for("en")));
    assert_eq!(login_with_google(&ctx.p, &new, false, None).await.unwrap().id, u.id);
}

/// An unverified Google address is refused.
#[tokio::test]
async fn refuses_an_unverified_google_address() {
    let ctx = setup().await;
    let mut p = g("g-1", "newuser@test.local", None);
    p.email_verified = false;
    let err = login_with_google(&ctx.p, &p, true, None).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::EMAIL_NOT_VERIFIED), "Your Google address is not verified.".to_string()));
}

/// Linking an unverified password account erases its password (anti account takeover) and verifies the address.
#[tokio::test]
async fn links_an_existing_account_and_invalidates_a_never_verified_password() {
    let ctx = setup().await;
    register(&ctx.p, signup("newuser@test.local", "fan")).await.unwrap(); // unverified sign-up by a third party
    let u = login_with_google(&ctx.p, &g("g-1", "NewUser@test.local", None), false, None).await.unwrap();
    assert_eq!(u.google_id.as_deref(), Some("g-1"));
    assert!(u.email_verified_at.is_some());
    assert_eq!(u.password_hash, None);
    assert_eq!(code(login(&ctx.p, "newuser@test.local", PASSWORD).await), ErrorCode::INVALID_CREDENTIALS);
}

/// A verified account keeps its password when Google is linked.
#[tokio::test]
async fn a_verified_account_keeps_its_password_when_google_is_linked() {
    let ctx = setup().await;
    register(&ctx.p, signup("newuser@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    verify_email(&ctx.p, &ctx.verify_token("newuser@test.local")).await.unwrap();
    let u = login_with_google(&ctx.p, &g("g-1", "newuser@test.local", None), false, None).await.unwrap();
    assert!(u.password_hash.is_some());
    login(&ctx.p, "newuser@test.local", PASSWORD).await.unwrap();
}

/// An account already linked to another Google identity is refused; a banned account too (found by Google id or email).
#[tokio::test]
async fn refuses_another_google_identity_and_banned_accounts() {
    let ctx = setup().await;
    let u = ctx.member("ann", None).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "googleId" = 'g-ann' WHERE "id" = '{}'"#, u.id)).await;
    let err = login_with_google(&ctx.p, &g("g-other", "ann@test.local", None), true, None).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_CREDENTIALS), "This account is linked to another Google identity.".to_string()));
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, u.id)).await;
    assert_eq!(code(login_with_google(&ctx.p, &g("g-ann", "x@test.local", None), true, None).await), ErrorCode::ACCOUNT_BANNED);
    ctx.exec(&format!(r#"UPDATE "User" SET "googleId" = NULL WHERE "id" = '{}'"#, u.id)).await;
    assert_eq!(code(login_with_google(&ctx.p, &g("g-ann", "ann@test.local", None), true, None).await), ErrorCode::ACCOUNT_BANNED);
}

/// With sign-ups off, no account is created through Google, but existing members still sign in.
#[tokio::test]
async fn blocks_account_creation_when_sign_ups_are_off_but_not_existing_members() {
    let ctx = setup().await;
    ctx.set_flag("signups", false).await;
    assert_eq!(code(login_with_google(&ctx.p, &g("g-1", "new@x.fr", Some("New")), true, None).await), ErrorCode::FEATURE_DISABLED);
    let a = ctx.member("admin", None).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "googleId" = 'g-admin' WHERE "id" = '{}'"#, a.id)).await;
    assert_eq!(login_with_google(&ctx.p, &g("g-admin", "new@x.fr", None), true, None).await.unwrap().id, a.id);
}

/// A taken username gets 4 random digits; no name and no usable local part gives "membre…".
#[tokio::test]
async fn a_taken_username_gets_four_random_digits() {
    let ctx = setup().await;
    ctx.member("newuser", None).await;
    let u = login_with_google(&ctx.p, &g("g-1", "elsewhere@test.local", Some("New User")), true, None).await.unwrap();
    assert_eq!(u.username.len(), "newuser".len() + 4, "{}", u.username);
    assert!(u.username.starts_with("newuser") && u.username["newuser".len()..].chars().all(|c| c.is_ascii_digit()));
    let m = login_with_google(&ctx.p, &g("g-2", "...@test.local", Some("日本語")), true, None).await.unwrap();
    assert_eq!(m.username, "membre");
}

/// During the closed beta only an approved address can sign up with Google; its request is then marked used by the
/// account, and the welcome email follows.
#[tokio::test]
async fn lets_an_approved_address_and_only_it_sign_up_with_google_in_the_closed_beta() {
    let ctx = setup_with(settings()).await; // `beta` flag on by default
    let admin = ctx.member("admin", None).await;
    assert_eq!(code(login_with_google(&ctx.p, &g("g1", "jeanne@test.local", Some("Jeanne")), true, None).await), ErrorCode::ACCESS_NOT_GRANTED);
    identity::access_requests::request_access(&ctx.p, identity::access_requests::AccessInput { email: "Jeanne@Test.local", first_name: "Jeanne", last_name: "Martin", username: "jeanne_m", creator: false, message: None, locale: None, referral_code: None }).await.unwrap();
    let id: String = sqlx::query_scalar(r#"SELECT "id" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    identity::access_requests::decide_access_request(&ctx.p, &id, true, Some(&admin.id)).await.unwrap();
    let user = login_with_google(&ctx.p, &g("g1", "jeanne@test.local", Some("Jeanne")), true, None).await.unwrap();
    let list = identity::access_requests::list_access_requests(&ctx.p, "APPROVED").await.unwrap();
    assert!(list[0].registered);
    let used_by: Option<String> = sqlx::query_scalar(r#"SELECT "userId" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(used_by.as_deref(), Some(user.id.as_str()));
    ctx.wait_for_mail(|m| m.iter().any(|m| m.to == "jeanne@test.local" && m.subject == mail::beta_welcome_email::BETA_WELCOME_SUBJECT)).await;
    assert_eq!(code(login_with_google(&ctx.p, &g("g2", "stranger@test.local", None), true, None).await), ErrorCode::ACCESS_NOT_GRANTED);
}

/// In mock age verification, a Google sign-up is age-verified at once; a linked account with a declared adulthood too.
#[tokio::test]
async fn the_age_mock_applies_to_google_sign_ups_and_links() {
    let ctx = setup_with(settings().with("AGE_VERIFICATION", "mock")).await;
    ctx.set_flag("beta", false).await;
    assert!(login_with_google(&ctx.p, &g("g-1", "new@test.local", None), true, None).await.unwrap().age_verified_at.is_some());
    register(&ctx.p, signup("linked@test.local", "linked")).await.unwrap();
    platform::background::settle().await;
    assert!(login_with_google(&ctx.p, &g("g-2", "linked@test.local", None), false, None).await.unwrap().age_verified_at.is_some());
}

/* ---------- the OAuth exchange ---------- */

#[derive(Default)]
struct FakeGoogle {
    token_form: Option<String>,
    bearer: Option<String>,
    token_status: u16,
    info_status: u16,
    info: Value,
}

async fn fake_token(State(s): State<Arc<Mutex<FakeGoogle>>>, body: String) -> (StatusCode, Json<Value>) {
    let mut g = s.lock().unwrap();
    g.token_form = Some(body);
    (StatusCode::from_u16(g.token_status).unwrap(), Json(json!({ "access_token": "fake-access-token" })))
}

async fn fake_userinfo(State(s): State<Arc<Mutex<FakeGoogle>>>, headers: HeaderMap) -> (StatusCode, Json<Value>) {
    let mut g = s.lock().unwrap();
    g.bearer = headers.get("authorization").map(|v| v.to_str().unwrap().to_string());
    (StatusCode::from_u16(g.info_status).unwrap(), Json(g.info.clone()))
}

/// Starts a fake Google on a free port; returns its state and the settings pointing at it.
async fn fake_google(info: Value) -> (Arc<Mutex<FakeGoogle>>, platform::Settings) {
    let state = Arc::new(Mutex::new(FakeGoogle { token_status: 200, info_status: 200, info, ..Default::default() }));
    let app = Router::new().route("/token", post(fake_token)).route("/userinfo", get(fake_userinfo)).with_state(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let s = settings()
        .with("GOOGLE_CLIENT_ID", "client-id")
        .with("GOOGLE_CLIENT_SECRET", "client-secret")
        .with("GOOGLE_TOKEN_URL", &format!("http://{addr}/token"))
        .with("GOOGLE_USERINFO_URL", &format!("http://{addr}/userinfo"));
    (state, s)
}

/// The code is exchanged with the client secret, the redirect URI and the PKCE verifier; the access token is sent as
/// a Bearer; the profile comes back with `email_verified === true` only.
#[tokio::test]
async fn fetches_the_profile_with_the_code_and_the_pkce_verifier() {
    let (fake, s) = fake_google(json!({ "sub": "g-42", "email": "Fan@Gmail.com", "email_verified": true, "name": "Fan" })).await;
    let ctx = setup_with(s).await;
    let profile = fetch_google_profile(&ctx.p, "the code", "verif").await.unwrap();
    assert_eq!(profile, GoogleProfile { sub: "g-42".into(), email: "Fan@Gmail.com".into(), email_verified: true, name: Some("Fan".into()) });
    let g = fake.lock().unwrap();
    assert_eq!(
        g.token_form.as_deref(),
        Some("code=the+code&client_id=client-id&client_secret=client-secret&redirect_uri=http%3A%2F%2Fapp.test%2Fapi%2Fauth%2Fgoogle%2Fcallback&grant_type=authorization_code&code_verifier=verif")
    );
    assert_eq!(g.bearer.as_deref(), Some("Bearer fake-access-token"));
}

/// `email_verified` other than `true` reads as unverified; a missing sub or email, or a failing endpoint, is an error.
#[tokio::test]
async fn an_incomplete_profile_or_a_failing_google_is_an_error() {
    let (fake, s) = fake_google(json!({ "sub": "g-42", "email": "a@b.co", "email_verified": "true" })).await;
    let ctx = setup_with(s).await;
    assert!(!fetch_google_profile(&ctx.p, "c", "v").await.unwrap().email_verified);
    fake.lock().unwrap().info = json!({ "sub": "g-42" });
    assert!(fetch_google_profile(&ctx.p, "c", "v").await.unwrap_err().code().is_none());
    fake.lock().unwrap().info_status = 401;
    assert!(fetch_google_profile(&ctx.p, "c", "v").await.is_err());
    fake.lock().unwrap().token_status = 400;
    assert!(fetch_google_profile(&ctx.p, "c", "v").await.is_err());
}

/// The authorization URL carries the client id, the callback, the scopes, the state and the S256 challenge of the
/// verifier; state and verifier are fresh each time.
#[tokio::test]
async fn the_authorization_url_carries_the_state_and_the_challenge() {
    let ctx = setup_with(settings().with("GOOGLE_CLIENT_ID", "cid").with("GOOGLE_CLIENT_SECRET", "sec")).await;
    assert!(google_configured(&ctx.p));
    let flow = start_google_flow(&ctx.p);
    let url = url::Url::parse(&flow.url).unwrap();
    assert_eq!(url.origin().ascii_serialization(), "https://accounts.google.com");
    assert_eq!(url.path(), "/o/oauth2/v2/auth");
    let q: std::collections::HashMap<String, String> = url.query_pairs().into_owned().collect();
    assert_eq!(q["client_id"], "cid");
    assert_eq!(q["redirect_uri"], "http://app.test/api/auth/google/callback");
    assert_eq!((q["response_type"].as_str(), q["scope"].as_str(), q["prompt"].as_str()), ("code", "openid email profile", "select_account"));
    assert_eq!((q["state"].as_str(), q["code_challenge_method"].as_str()), (flow.state.as_str(), "S256"));
    assert_eq!(q["code_challenge"], code_challenge(&flow.verifier));
    assert_eq!((flow.state.len(), flow.verifier.len()), (32, 64)); // 24 and 48 random bytes in base64url
    assert_ne!(start_google_flow(&ctx.p).state, flow.state);
}

/// Google is configured only with both a client id and a secret.
#[tokio::test]
async fn google_needs_both_a_client_id_and_a_secret() {
    for (s, expected) in [(settings(), false), (settings().with("GOOGLE_CLIENT_ID", "x"), false), (settings().with("GOOGLE_CLIENT_ID", "x").with("GOOGLE_CLIENT_SECRET", ""), false)] {
        let ctx = setup_with(s).await;
        assert_eq!(google_configured(&ctx.p), expected);
    }
}
