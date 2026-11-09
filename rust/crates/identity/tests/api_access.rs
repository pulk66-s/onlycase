//! # Feature: deciding on access requests — from the panel and from the super admin's email
//!
//! - `GET /api/admin/access-requests?status=` (moderators; unknown or missing status = PENDING) and
//!   `POST /api/admin/access-requests/{id}` with `{ action: "approve" | "reject" }` → `{ mailed }`.
//! - `/api/access-requests/decide`: the one-click links of the notification email. GET only shows a confirmation page
//!   (mail scanners open links on their own), the POST of its button (form field `t`, same origin) decides. Every
//!   answer is a self-contained HTML page (`no-store`, `Referrer-Policy: same-origin`) in the visitor's language: 404
//!   for a request that no longer exists, the error's status for an invalid or expired link, 500 for anything else.
//! - `GET /api/beta/invite?token=`: who an invitation is for (`{ email, name }`), 400 when invalid; 30 per 15 min per IP.
//!
//! ## What is tested
//! `admin_list`, `admin_decide`, `decide_get`, `decide_post`, `beta_invite` of `src/http.rs`.
//!
//! ## How
//! Requests through the router; signed links are made with `mail::access_email::sign_access_action` (the same
//! signature the notification email carries).

mod common;

use axum::http::StatusCode;
use common::{req, settings, setup_with, Ctx};
use identity::access_requests::{request_access, AccessInput};
use mail::access_email::{sign_access_action, AccessAction};
use serde_json::json;

async fn with_request() -> (Ctx, String) {
    let ctx = setup_with(settings()).await;
    request_access(&ctx.p, AccessInput { email: "jeanne@test.local", first_name: "Jeanne", last_name: "Martin", username: "jeanne_m", creator: false, message: Some("hi"), locale: None, referral_code: None }).await.unwrap();
    let id: String = sqlx::query_scalar(r#"SELECT "id" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    (ctx, id)
}

async fn admin_session(ctx: &Ctx) -> String {
    let admin = ctx.member("admin", None).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, admin.id)).await;
    ctx.session_for(&admin.id).await
}

fn token(ctx: &Ctx, id: &str, action: AccessAction) -> String {
    sign_access_action(&ctx.p.settings, id, action, ctx.p.clock.now_millis()).unwrap()
}

async fn status(ctx: &Ctx) -> String {
    sqlx::query_scalar(r#"SELECT "status"::text FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap()
}

/// Moderators list requests by status (PENDING when missing or unknown) and decide; everyone else gets 404.
#[tokio::test]
async fn moderators_list_and_decide_from_the_panel() {
    let (ctx, id) = with_request().await;
    let fan = ctx.member("fan", None).await;
    let fan_session = ctx.session_for(&fan.id).await;
    assert_eq!(ctx.call(req("GET", "/api/admin/access-requests").session(&fan_session)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(ctx.call(req("GET", "/api/admin/access-requests")).await.status, StatusCode::UNAUTHORIZED);
    let admin = admin_session(&ctx).await;
    for q in ["", "?status=bogus", "?status=PENDING"] {
        let res = ctx.call(req("GET", format!("/api/admin/access-requests{q}")).session(&admin)).await;
        assert_eq!(res.json()["requests"][0]["email"], "jeanne@test.local", "{q}");
    }
    let listed = ctx.call(req("GET", "/api/admin/access-requests").session(&admin)).await.json();
    let r = &listed["requests"][0];
    assert_eq!((r["status"].clone(), r["registered"].clone(), r["inviteExpired"].clone(), r["decidedBy"].clone()), (json!("PENDING"), json!(false), json!(false), json!(null)));
    assert!(r["createdAt"].as_str().unwrap().ends_with('Z'));
    let bad = ctx.call(req("POST", format!("/api/admin/access-requests/{id}")).session(&admin).json(json!({ "action": "maybe" }))).await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);
    let res = ctx.call(req("POST", format!("/api/admin/access-requests/{id}")).session(&admin).json(json!({ "action": "approve" }))).await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "mailed": true })));
    assert_eq!(ctx.call(req("GET", "/api/admin/access-requests?status=APPROVED").session(&admin)).await.json()["requests"][0]["decidedBy"], "admin");
    let missing = ctx.call(req("POST", "/api/admin/access-requests/nope").session(&admin).json(json!({ "action": "reject" }))).await;
    assert_eq!(missing.status, StatusCode::NOT_FOUND);
}

fn assert_page(res: &common::Res, status: StatusCode, title: &str) {
    assert_eq!(res.status, status, "{}", res.text());
    assert_eq!(res.headers["content-type"], "text/html; charset=utf-8");
    assert_eq!(res.headers["cache-control"], "no-store");
    assert_eq!(res.headers["referrer-policy"], "same-origin");
    assert!(res.text().contains(&format!("<h1 style=\"font-size:20px;margin:18px 0 4px\">{title}</h1>")), "{title}: {}", res.text());
}

/// GET only asks for confirmation (the button posts the same token); nothing is decided.
#[tokio::test]
async fn the_email_link_only_shows_a_confirmation_page() {
    let (ctx, id) = with_request().await;
    let t = token(&ctx, &id, AccessAction::Approve);
    let res = ctx.call(req("GET", format!("/api/access-requests/decide?t={t}"))).await;
    assert_page(&res, StatusCode::OK, "Accept this request?");
    assert!(res.text().contains(&format!("name=\"t\" value=\"{t}\"")));
    assert_eq!(status(&ctx).await, "PENDING");
    let decline = ctx.call(req("GET", format!("/api/access-requests/decide?t={}", token(&ctx, &id, AccessAction::Reject))).cookie("oc_locale=fr")).await;
    assert_page(&decline, StatusCode::OK, &platform::i18n::t(platform::Locale::Fr, "Decline this request?"));
}

/// The button's POST decides: approval emails the invitation ("Access granted" + note), refusal says "Request
/// declined"; a second click says it was already done.
#[tokio::test]
async fn the_confirmation_button_decides() {
    let (ctx, id) = with_request().await;
    let t = token(&ctx, &id, AccessAction::Approve);
    let res = ctx.call(req("POST", "/api/access-requests/decide").raw(&format!("t={t}"), "application/x-www-form-urlencoded")).await;
    assert_page(&res, StatusCode::OK, "Access granted");
    assert!(res.text().contains("An email with the sign-up link was sent to jeanne@test.local."));
    assert_eq!(status(&ctx).await, "APPROVED");
    assert!(ctx.link("jeanne@test.local", "?invite=").starts_with("http://app.test/?invite="));
    // The decision of an email link has no moderator.
    let admin: Option<String> = sqlx::query_scalar(r#"SELECT "decidedById" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(admin, None);
    let again = ctx.call(req("GET", format!("/api/access-requests/decide?t={t}"))).await;
    assert_page(&again, StatusCode::OK, "Already accepted");

    // Reversing it: the GET page notes the earlier decision, the POST (multipart this time) declines.
    let r = token(&ctx, &id, AccessAction::Reject);
    let page = ctx.call(req("GET", format!("/api/access-requests/decide?t={r}"))).await;
    assert!(page.text().contains("This request was already accepted: confirming changes the decision."));
    let body = format!("--XyZ\r\nContent-Disposition: form-data; name=\"t\"\r\n\r\n{r}\r\n--XyZ--\r\n");
    let res = ctx.call(req("POST", "/api/access-requests/decide").raw(&body, "multipart/form-data; boundary=XyZ")).await;
    assert_page(&res, StatusCode::OK, "Request declined");
    assert_eq!(status(&ctx).await, "REJECTED");
    assert_page(&ctx.call(req("GET", format!("/api/access-requests/decide?t={r}"))).await, StatusCode::OK, "Already declined");
}

/// The confirmation POST from another site is refused by the route itself, with its HTML page (403 "Origin not
/// allowed"), as in Node where this route is not wrapped in `handle()`; nothing is decided.
#[tokio::test]
async fn a_confirmation_from_another_site_gets_the_html_refusal_page() {
    let (ctx, id) = with_request().await;
    let t = token(&ctx, &id, AccessAction::Approve);
    let res = ctx
        .call(req("POST", "/api/access-requests/decide").raw(&format!("t={t}"), "application/x-www-form-urlencoded").header("origin", "https://evil.example"))
        .await;
    assert_page(&res, StatusCode::FORBIDDEN, "Origin not allowed");
    assert_eq!(status(&ctx).await, "PENDING");
}

/// An approval whose email fails says so on the page.
#[tokio::test]
async fn the_page_says_when_the_invitation_email_could_not_be_sent() {
    let db = test_support::TestDb::new().await;
    let mut p = platform::Platform::for_tests(db.pool.clone(), settings());
    p.mailer = platform::MailTransport::Failing("down".into());
    let ctx = Ctx { p: std::sync::Arc::new(p), db };
    request_access(&ctx.p, AccessInput { email: "jeanne@test.local", first_name: "Jeanne", last_name: "Martin", username: "jeanne", creator: false, message: None, locale: None, referral_code: None }).await.unwrap();
    let id: String = sqlx::query_scalar(r#"SELECT "id" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    let res = ctx.call(req("POST", "/api/access-requests/decide").raw(&format!("t={}", token(&ctx, &id, AccessAction::Approve)), "application/x-www-form-urlencoded")).await;
    assert!(res.text().contains("The email couldn&#39;t be sent: tell jeanne@test.local they can sign up."), "{}", res.text());
}

/// Invalid, missing or expired links show the error page with its status (400); a deleted request 404; a POST
/// without a form field or with another content type is an invalid link too.
#[tokio::test]
async fn invalid_links_and_missing_requests_have_their_page() {
    let (ctx, id) = with_request().await;
    let invalid = "This link is invalid or has expired.";
    assert_page(&ctx.call(req("GET", "/api/access-requests/decide?t=forged.token")).await, StatusCode::BAD_REQUEST, invalid);
    assert_page(&ctx.call(req("GET", "/api/access-requests/decide")).await, StatusCode::BAD_REQUEST, invalid);
    assert_page(&ctx.call(req("POST", "/api/access-requests/decide").raw("{}", "application/json")).await, StatusCode::BAD_REQUEST, invalid);
    let expired = sign_access_action(&ctx.p.settings, &id, AccessAction::Approve, ctx.p.clock.now_millis() - 15 * 86_400_000).unwrap();
    assert_page(&ctx.call(req("GET", format!("/api/access-requests/decide?t={expired}"))).await, StatusCode::BAD_REQUEST, invalid);
    let t = token(&ctx, &id, AccessAction::Approve);
    ctx.exec(r#"DELETE FROM "AccessRequest""#).await;
    assert_page(&ctx.call(req("GET", format!("/api/access-requests/decide?t={t}"))).await, StatusCode::NOT_FOUND, "This request no longer exists");
}

/// Deciding on a request already used by an account shows the refusal message with its status (400).
#[tokio::test]
async fn deciding_on_a_used_request_shows_the_refusal() {
    let (ctx, id) = with_request().await;
    ctx.exec(r#"UPDATE "AccessRequest" SET "usedAt" = now()"#).await;
    let res = ctx.call(req("POST", "/api/access-requests/decide").raw(&format!("t={}", token(&ctx, &id, AccessAction::Approve)), "application/x-www-form-urlencoded")).await;
    assert_page(&res, StatusCode::BAD_REQUEST, "This person has already created their account.");
}

/// The invitation lookup: `{ email, name }`, 400 INVALID_TOKEN otherwise, 30 per 15 minutes per IP.
#[tokio::test]
async fn the_invitation_lookup_tells_who_it_is_for() {
    let (ctx, id) = with_request().await;
    identity::access_requests::decide_access_request(&ctx.p, &id, true, None).await.unwrap();
    let invite = ctx.invite_token("jeanne@test.local");
    let res = ctx.call(req("GET", format!("/api/beta/invite?token={invite}"))).await;
    assert_eq!((res.status, res.text()), (StatusCode::OK, r#"{"email":"jeanne@test.local","firstName":"Jeanne","username":"jeanne_m"}"#.to_string()));
    for q in ["", "?token=", "?token=nope"] {
        let res = ctx.call(req("GET", format!("/api/beta/invite{q}"))).await;
        assert_eq!((res.status, res.json()["error"]["message"].clone()), (StatusCode::BAD_REQUEST, json!("This invitation is invalid, already used or expired.")), "{q}");
    }
    ctx.exec(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT 'invite-check:local', now() FROM generate_series(1, 30)"#).await;
    assert_eq!(ctx.call(req("GET", format!("/api/beta/invite?token={invite}"))).await.status, StatusCode::TOO_MANY_REQUESTS);
}
