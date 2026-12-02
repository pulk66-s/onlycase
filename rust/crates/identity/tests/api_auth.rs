//! # Feature: the sign-up and sign-in routes (`/api/auth/*`)
//!
//! - `POST /api/auth/register`: `signups` flag, then 10 per hour per IP, then the body (`email` valid or empty with an
//!   invitation, `username` in the sign-up format, `password`, `acceptTerms`, `adult`, optional `inviteToken`); the
//!   `oc_ref` cookie carries the referral, the `oc_locale` cookie the language. Answers `{ ok, signedIn }` and signs in
//!   at once only for an invitation.
//! - `POST /api/auth/login`: body, then 30 per 15 min per IP and 8 per 15 min per address; opens a 30-day session
//!   cookie (`oc_session`, httpOnly, SameSite=lax).
//! - `POST /api/auth/logout`: deletes the session and clears the cookie.
//! - `POST /api/auth/request-access`: 5 per hour per IP first, then the body (`adult` must be `true`: "You must be 18 or
//!   older."); always `{ ok: true }`.
//! - `POST /api/auth/resend-verification`, `POST /api/auth/forgot-password`: body, then per-IP and per-address limits;
//!   always `{ ok: true }`. `POST /api/auth/reset-password`: 20 per hour per IP first, then the body.
//! - `GET /api/auth/verify-email?token=`: 303 to `/?verified=1` or `/?error=invalid_link`.
//! - `GET /api/auth/config`: `{ google, devMail, inviteOnly }`.
//! - `POST /api/auth/dev-bypass`: development only (MAIL_DEV_LINKS=1), 404 without a body otherwise.
//!
//! ## What is tested
//! Those handlers of `src/http.rs`: check order, status, JSON, cookies and redirects.
//!
//! ## How
//! Real requests through the router with the common layers (`Ctx::call`); the database and the captured emails are read
//! back.

mod common;

use axum::http::StatusCode;
use common::{req, settings, setup, setup_with, PASSWORD};
use serde_json::json;

fn register_body(email: &str, username: &str) -> serde_json::Value {
    json!({ "email": email, "username": username, "password": PASSWORD, "acceptTerms": true, "adult": true })
}

/// Sign-up answers `{ ok, signedIn: false }`, sends the link in the visitor's language and keeps the referral cookie.
#[tokio::test]
async fn register_creates_the_account_with_the_cookies_language_and_referral() {
    let ctx = setup().await;
    let referrer = ctx.member("parrain", None).await;
    let code = engagement::referrals::ensure_referral_code(&ctx.p, &referrer.id).await.unwrap();
    let res = ctx.call(req("POST", "/api/auth/register").json(register_body("Fan@Test.local", "fan")).cookie(format!("oc_locale=fr; oc_ref={code}"))).await;
    platform::background::settle().await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true, "signedIn": false })));
    assert!(res.set_cookies().is_empty());
    let u = ctx.user("fan@test.local").await;
    assert_eq!((u.locale.as_str(), u.referred_by_id.as_deref()), ("fr", Some(referrer.id.as_str())));
}

/// Sign-up checks, in order: the `signups` flag (503), the rate limit (429 after 10 per hour), then the body (400).
#[tokio::test]
async fn register_checks_the_flag_then_the_rate_limit_then_the_body() {
    let ctx = setup().await;
    for bad in [
        json!({}),
        json!({ "email": "not-an-email", "username": "fan", "password": PASSWORD, "acceptTerms": true, "adult": true }),
        json!({ "email": "a@b.co", "username": "x y", "password": PASSWORD, "acceptTerms": true, "adult": true }),
        json!({ "email": "a@b.co", "username": "fan", "password": "", "acceptTerms": true, "adult": true }),
        json!({ "email": "a@b.co", "username": "fan", "password": PASSWORD, "acceptTerms": "yes", "adult": true }),
        json!({ "email": "a@b.co", "username": "fan", "password": PASSWORD, "acceptTerms": true, "adult": true, "inviteToken": 5 }),
    ] {
        let res = ctx.call(req("POST", "/api/auth/register").json(bad.clone())).await;
        platform::background::settle().await;
        assert_eq!((res.status, res.code()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")), "{bad}");
    }
    let res = ctx.call(req("POST", "/api/auth/register").json(json!({ "email": "a@b.co", "username": "x y", "password": PASSWORD, "acceptTerms": true, "adult": true }))).await;
    platform::background::settle().await;
    assert_eq!(res.json()["error"]["issues"][0]["message"], "3 to 20 characters: letters, digits or _");
    // 7 requests so far from this IP; the 11th is refused, before the body is read.
    for _ in 0..3 {
        ctx.call(req("POST", "/api/auth/register").json(json!({}))).await;
        platform::background::settle().await;
    }
    let res = ctx.call(req("POST", "/api/auth/register").json(json!({}))).await;
    platform::background::settle().await;
    assert_eq!((res.status, res.code()), (StatusCode::TOO_MANY_REQUESTS, json!("RATE_LIMITED")));
    ctx.set_flag("signups", false).await;
    let res = ctx.call(req("POST", "/api/auth/register").json(json!({}))).await;
    platform::background::settle().await;
    assert_eq!((res.status, res.code()), (StatusCode::SERVICE_UNAVAILABLE, json!("FEATURE_DISABLED")));
}

/// Domain refusals of the sign-up keep their status and translated message.
#[tokio::test]
async fn register_refusals_keep_their_status_and_message() {
    let ctx = setup().await;
    let res = ctx.call(req("POST", "/api/auth/register").json(json!({ "email": "a@b.co", "username": "fan", "password": PASSWORD, "acceptTerms": true, "adult": false })).cookie("oc_locale=fr")).await;
    platform::background::settle().await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
    assert_eq!(res.json()["error"]["message"], platform::i18n::t(platform::Locale::FR, "You must be 18 and accept the terms to create an account."));
    let res = ctx.call(req("POST", "/api/auth/register").json(json!({ "email": "a@b.co", "username": "fan", "password": "short", "acceptTerms": true, "adult": true }))).await;
    platform::background::settle().await;
    assert_eq!((res.status, res.code()), (StatusCode::BAD_REQUEST, json!("WEAK_PASSWORD")));
}

/// An invitation signs in at once (`signedIn: true` and a session cookie), whatever email is typed (even empty).
#[tokio::test]
async fn register_with_an_invitation_signs_in_at_once() {
    let ctx = setup_with(settings()).await;
    identity::access_requests::request_access(&ctx.p, identity::access_requests::AccessInput { email: "jeanne@test.local", first_name: "Jeanne", last_name: "Martin", username: "jeanne", creator: false, message: None, locale: None, referral_code: None }).await.unwrap();
    let id: String = sqlx::query_scalar(r#"SELECT "id" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    identity::access_requests::decide_access_request(&ctx.p, &id, true, None).await.unwrap();
    let token = ctx.invite_token("jeanne@test.local");
    let mut body = register_body("", "jeanne");
    body["inviteToken"] = json!(token);
    let res = ctx.call(req("POST", "/api/auth/register").json(body)).await;
    platform::background::settle().await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true, "signedIn": true })));
    let session = res.session_token().unwrap();
    let me = ctx.call(req("GET", "/api/me").session(&session)).await;
    assert_eq!(me.json()["email"], "jeanne@test.local");
}

/// Sign-in opens a session cookie (Path=/, 30 days, HttpOnly, SameSite=lax; Secure only in production) and the
/// session works; wrong pairs are 401 INVALID_CREDENTIALS, an unverified address 403.
#[tokio::test]
async fn login_opens_a_session_cookie() {
    let ctx = setup().await;
    ctx.member("ann", Some(PASSWORD)).await;
    let res = ctx.call(req("POST", "/api/auth/login").json(json!({ "email": "ANN@test.local", "password": PASSWORD }))).await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true })));
    let cookie = &res.set_cookies()[0];
    assert!(regex::Regex::new(r"^oc_session=[\w-]{43}; Path=/; Expires=\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT; Max-Age=2592000; HttpOnly; SameSite=lax$").unwrap().is_match(cookie), "{cookie}");
    let me = ctx.call(req("GET", "/api/me").session(&res.session_token().unwrap())).await;
    assert_eq!(me.status, StatusCode::OK);
    let res = ctx.call(req("POST", "/api/auth/login").json(json!({ "email": "ann@test.local", "password": "nope" }))).await;
    assert_eq!((res.status, res.json()["error"]["message"].clone()), (StatusCode::UNAUTHORIZED, json!("Incorrect email or password.")));
    ctx.exec(r#"UPDATE "User" SET "emailVerifiedAt" = NULL"#).await;
    let res = ctx.call(req("POST", "/api/auth/login").json(json!({ "email": "ann@test.local", "password": PASSWORD }))).await;
    assert_eq!((res.status, res.code()), (StatusCode::FORBIDDEN, json!("EMAIL_NOT_VERIFIED")));
}

/// Signing in on a browser without a language cookie gives it the account's language (a member finds their language
/// on a new device); a language already chosen is kept.
#[tokio::test]
async fn login_gives_the_browser_the_accounts_language() {
    let ctx = setup().await;
    let u = ctx.member("ann", Some(PASSWORD)).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "locale" = 'fr' WHERE "id" = '{}'"#, u.id)).await;
    let res = ctx.call(req("POST", "/api/auth/login").json(json!({ "email": "ann@test.local", "password": PASSWORD }))).await;
    let cookies = res.set_cookies();
    assert!(cookies[0].starts_with("oc_session=") && cookies[1].starts_with("oc_locale=fr; Path=/;") && cookies[1].ends_with("; Max-Age=31536000; SameSite=lax"), "{cookies:?}");
    let res = ctx.call(req("POST", "/api/auth/login").json(json!({ "email": "ann@test.local", "password": PASSWORD })).cookie("oc_locale=en")).await;
    assert_eq!(res.set_cookies().len(), 1, "{:?}", res.set_cookies());
}

/// Without a usable language cookie, the browser's language wins over the account's (an older version reset accounts
/// to English), and goes into both the cookie and the account; an unknown cookie is replaced.
#[tokio::test]
async fn login_prefers_the_browsers_language_and_stores_it() {
    let ctx = setup().await;
    let u = ctx.member("ann", Some(PASSWORD)).await;
    let login = |cookie: &'static str, accept: &'static str| ctx.call(req("POST", "/api/auth/login").json(json!({ "email": "ann@test.local", "password": PASSWORD })).cookie(cookie).header("accept-language", accept));
    let res = login("a=1", "fr-FR,fr;q=0.9").await;
    assert!(res.set_cookies()[1].starts_with("oc_locale=fr;"), "{:?}", res.set_cookies());
    assert_eq!(ctx.user_by_id(&u.id).await.locale, "fr");
    let res = login("oc_locale=de", "en").await;
    assert!(res.set_cookies()[1].starts_with("oc_locale=en;"), "{:?}", res.set_cookies());
    assert_eq!(ctx.user_by_id(&u.id).await.locale, "en");
}

/// The session cookie is Secure in production.
#[tokio::test]
async fn the_session_cookie_is_secure_in_production() {
    let ctx = setup_with(settings().with("NODE_ENV", "production").with("SEED_MASTER_KEY", &"ab".repeat(32))).await;
    ctx.member("ann", Some(PASSWORD)).await;
    let res = ctx.call(req("POST", "/api/auth/login").json(json!({ "email": "ann@test.local", "password": PASSWORD }))).await;
    assert!(res.set_cookies()[0].ends_with("; Max-Age=2592000; Secure; HttpOnly; SameSite=lax"), "{:?}", res.set_cookies());
}

/// Sign-in: an invalid body is 400 before any rate limit; 8 attempts per address per 15 minutes.
#[tokio::test]
async fn login_validates_the_body_then_limits_attempts_per_address() {
    let ctx = setup().await;
    ctx.member("ann", Some(PASSWORD)).await;
    for bad in [json!({ "email": "ann@test.local" }), json!({ "email": "nope", "password": "x" }), json!({ "email": "ann@test.local", "password": "" })] {
        assert_eq!(ctx.call(req("POST", "/api/auth/login").json(bad)).await.status, StatusCode::BAD_REQUEST);
    }
    for _ in 0..8 {
        assert_eq!(ctx.call(req("POST", "/api/auth/login").json(json!({ "email": "Ann@test.local", "password": "wrong" }))).await.status, StatusCode::UNAUTHORIZED);
    }
    let res = ctx.call(req("POST", "/api/auth/login").json(json!({ "email": "ann@test.local", "password": PASSWORD }))).await;
    assert_eq!(res.status, StatusCode::TOO_MANY_REQUESTS);
}

/// Sign-out deletes the session and clears the cookie (`Max-Age=0`), even without a session.
#[tokio::test]
async fn logout_deletes_the_session_and_clears_the_cookie() {
    let ctx = setup().await;
    let u = ctx.member("ann", None).await;
    let token = ctx.session_for(&u.id).await;
    let res = ctx.call(req("POST", "/api/auth/logout").session(&token)).await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true })));
    assert_eq!(res.set_cookies(), vec!["oc_session=; Path=/; Max-Age=0; HttpOnly; SameSite=lax".to_string()]);
    assert_eq!(ctx.count("Session", "").await, 0);
    assert_eq!(ctx.call(req("POST", "/api/auth/logout")).await.status, StatusCode::OK);
}

/// Request-access: rate limit first (5 per hour), then the body; `adult: true` required with its message; same answer
/// for a known address; the names are trimmed.
#[tokio::test]
async fn request_access_limits_first_then_validates_and_always_says_ok() {
    let ctx = setup_with(settings()).await;
    let ok = json!({ "email": "Jeanne@Test.local", "firstName": "  Jeanne  ", "lastName": " Martin ", "username": " jeanne_m ", "creator": true, "message": "hello", "adult": true });
    let res = ctx.call(req("POST", "/api/auth/request-access").json(ok.clone()).cookie("oc_locale=fr")).await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true })));
    let (first, last, username, creator, locale): (String, String, Option<String>, bool, String) =
        sqlx::query_as(r#"SELECT "firstName", "lastName", "username", "creator", "locale" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((first.as_str(), last.as_str(), username.as_deref(), creator, locale.as_str()), ("Jeanne", "Martin", Some("jeanne_m"), true, "fr"));
    let mut minor = ok.clone();
    minor["adult"] = json!(false);
    let res = ctx.call(req("POST", "/api/auth/request-access").json(minor)).await;
    assert_eq!(res.json()["error"]["issues"][0]["message"], "You must be 18 or older.");
    for bad in [json!({ "email": "x@y.fr", "name": "   ", "creator": false, "adult": true }), json!({ "email": "x@y.fr", "name": "N", "creator": false, "adult": true, "message": "m".repeat(501) })] {
        assert_eq!(ctx.call(req("POST", "/api/auth/request-access").json(bad)).await.status, StatusCode::BAD_REQUEST);
    }
    assert_eq!(ctx.call(req("POST", "/api/auth/request-access").json(ok.clone())).await.status, StatusCode::OK);
    let res = ctx.call(req("POST", "/api/auth/request-access").json(json!({}))).await;
    assert_eq!(res.status, StatusCode::TOO_MANY_REQUESTS);
}

/// Resend and forgot-password: always `{ ok: true }`; 3 per hour per address (after the body check).
#[tokio::test]
async fn resend_and_forgot_password_always_say_ok_and_limit_per_address() {
    let ctx = setup().await;
    ctx.member("ann", Some(PASSWORD)).await;
    for path in ["/api/auth/resend-verification", "/api/auth/forgot-password"] {
        assert_eq!(ctx.call(req("POST", path).json(json!({ "email": "bad" }))).await.status, StatusCode::BAD_REQUEST);
        platform::background::settle().await;
        for _ in 0..3 {
            let res = ctx.call(req("POST", path).json(json!({ "email": "ann@test.local" }))).await;
            platform::background::settle().await;
            assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true })), "{path}");
        }
        assert_eq!(ctx.call(req("POST", path).json(json!({ "email": "ANN@test.local" }))).await.status, StatusCode::TOO_MANY_REQUESTS, "{path}");
        platform::background::settle().await;
    }
    // ann is verified: three reset emails, no verification email.
    assert_eq!(ctx.sent_to("ann@test.local").len(), 3);
}

/// Reset-password: body checked (token 10 to 200 characters), then the link; the new password works.
#[tokio::test]
async fn reset_password_route_changes_the_password_with_the_emailed_link() {
    let ctx = setup().await;
    ctx.member("ann", Some(PASSWORD)).await;
    ctx.call(req("POST", "/api/auth/forgot-password").json(json!({ "email": "ann@test.local" }))).await;
    platform::background::settle().await;
    let token = ctx.reset_token("ann@test.local");
    assert_eq!(ctx.call(req("POST", "/api/auth/reset-password").json(json!({ "token": "short", "password": "x" }))).await.status, StatusCode::BAD_REQUEST);
    let res = ctx.call(req("POST", "/api/auth/reset-password").json(json!({ "token": token, "password": "a-new-password-1" }))).await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true })));
    let res = ctx.call(req("POST", "/api/auth/reset-password").json(json!({ "token": token, "password": "a-new-password-1" }))).await;
    assert_eq!((res.status, res.code()), (StatusCode::BAD_REQUEST, json!("INVALID_TOKEN")));
    identity::accounts::login(&ctx.p, "ann@test.local", "a-new-password-1").await.unwrap();
}

/// The verification link redirects (303) to `/?verified=1`, or `/?error=invalid_link` when used or made up.
#[tokio::test]
async fn verify_email_redirects_to_the_sign_in_screen() {
    let ctx = setup().await;
    identity::accounts::register(&ctx.p, common::signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    let token = ctx.verify_token("fan@test.local");
    let res = ctx.call(req("GET", format!("/api/auth/verify-email?token={token}"))).await;
    assert_eq!((res.status, res.location()), (StatusCode::SEE_OTHER, "http://app.test/?verified=1".to_string()));
    let res = ctx.call(req("GET", format!("/api/auth/verify-email?token={token}"))).await;
    assert_eq!(res.location(), "http://app.test/?error=invalid_link");
    assert_eq!(ctx.call(req("GET", "/api/auth/verify-email")).await.location(), "http://app.test/?error=invalid_link");
}

/// The sign-in screen's configuration.
#[tokio::test]
async fn auth_config_tells_the_sign_in_screen_what_is_available() {
    let ctx = setup().await;
    assert_eq!(ctx.call(req("GET", "/api/auth/config")).await.json(), json!({ "google": false, "devMail": false, "inviteOnly": false }));
    let ctx = setup_with(settings().with("GOOGLE_CLIENT_ID", "a").with("GOOGLE_CLIENT_SECRET", "b").with("MAIL_DEV_LINKS", "1")).await;
    assert_eq!(ctx.call(req("GET", "/api/auth/config")).await.json(), json!({ "google": true, "devMail": true, "inviteOnly": true }));
}

/// Dev bypass: 404 without a body unless MAIL_DEV_LINKS=1 outside production; then a verified `dev-…@onlycase.local`
/// account, signed in.
#[tokio::test]
async fn dev_bypass_creates_a_signed_in_test_account_in_development_only() {
    let ctx = setup().await;
    let res = ctx.call(req("POST", "/api/auth/dev-bypass")).await;
    assert_eq!((res.status, res.body.len()), (StatusCode::NOT_FOUND, 0));
    let prod = setup_with(settings().with("MAIL_DEV_LINKS", "1").with("NODE_ENV", "production").with("SEED_MASTER_KEY", &"ab".repeat(32))).await;
    assert_eq!(prod.call(req("POST", "/api/auth/dev-bypass")).await.status, StatusCode::NOT_FOUND);
    let dev = setup_with(settings().with("MAIL_DEV_LINKS", "1")).await;
    let res = dev.call(req("POST", "/api/auth/dev-bypass")).await;
    assert_eq!(res.status, StatusCode::OK);
    let email = res.json()["email"].as_str().unwrap().to_string();
    assert!(regex::Regex::new(r"^dev-[0-9a-z]{6}@onlycase\.local$").unwrap().is_match(&email), "{email}");
    let u = dev.user(&email).await;
    assert!(u.email_verified_at.is_some() && u.age_verified_at.is_some() && u.terms_accepted_at.is_some());
    assert!(u.username.starts_with("dev_"));
    assert!(res.session_token().is_some());
}

/// A state-changing request from another site is refused (403) before anything else.
#[tokio::test]
async fn a_foreign_origin_is_refused() {
    let ctx = setup().await;
    let res = ctx.call(req("POST", "/api/auth/login").json(json!({})).header("origin", "https://evil.example")).await;
    assert_eq!((res.status, res.code()), (StatusCode::FORBIDDEN, json!("FORBIDDEN_ORIGIN")));
}
