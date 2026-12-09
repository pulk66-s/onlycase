//! # Feature: the member's own routes (`/api/me/*`), the language and the development switcher
//!
//! Every `/api/me*` route needs a session (401 otherwise).
//! - `GET /api/me`: the profile; the account's language follows the `oc_locale` cookie (it is the emails' language);
//!   without that cookie, the account's language becomes the cookie. Signing in also sets it when the browser has none.
//! - `PUT /api/me/limit` `{ weeklySpendLimitCents: int ≥ 0 }`, `POST /api/me/self-exclusion` `{ days: int }`,
//!   `POST /api/me/withdrawal-waiver`, `POST /api/me/terms`, `PUT /api/me/username` `{ username: ≤ 40 }` (trimmed),
//!   `GET /api/me/history` (list parameters + `onlyNew=1`, `bundle=1`).
//! - `PUT /api/me/tips` `{ seen?: TipId, off?: boolean, reset?: true }`: behind the `onboardingTips` flag (503 while
//!   off), 120 per hour, answers `{ tipsSeen, tipsOff }`; `/api/me` carries the same two fields. The migration marks the
//!   accounts that existed before the tips as having seen them all.
//! - `PUT /api/me/password` `{ current?, password }`: 10 per hour, then a fresh session cookie (every other session ends).
//! - `POST /api/me/delete` `{ password? }` (a body that is not JSON reads as `{}`): 5 per hour, erases, clears the cookie.
//! - `GET /api/me/export`: the data as a pretty-printed JSON attachment (`onlycase-mes-donnees.json`, `private, no-store`).
//! - `PUT /api/locale` `{ locale: "en" | "fr" }`: a one-year `oc_locale` cookie, and the account when signed in.
//! - `GET /api/dev/accounts`, `POST /api/dev/switch` `{ userId }`: development only (MAIL_DEV_LINKS=1), 404 otherwise;
//!   the switcher lists and signs into verified, unbanned `@onlycase.local` accounts.
//!
//! ## What is tested
//! Those handlers of `src/http.rs`.
//!
//! ## How
//! A member with a session (`Ctx::session_for`), requests through the router, results read back in SQL.

mod common;

use axum::http::StatusCode;
use common::{req, settings, setup, setup_with, Ctx, PASSWORD};
use serde_json::json;

async fn signed_in(ctx: &Ctx, password: Option<&str>) -> (platform::users::User, String) {
    let u = ctx.member("ann", password).await;
    let token = ctx.session_for(&u.id).await;
    (u, token)
}

/// Every `/api/me` route answers 401 without a session.
#[tokio::test]
async fn every_me_route_needs_a_session() {
    let ctx = setup().await;
    for (method, path) in [
        ("GET", "/api/me"),
        ("POST", "/api/me/delete"),
        ("GET", "/api/me/export"),
        ("GET", "/api/me/history"),
        ("PUT", "/api/me/limit"),
        ("PUT", "/api/me/password"),
        ("POST", "/api/me/self-exclusion"),
        ("POST", "/api/me/terms"),
        ("PUT", "/api/me/tips"),
        ("PUT", "/api/me/username"),
        ("POST", "/api/me/withdrawal-waiver"),
    ] {
        let res = ctx.call(req(method, path).json(json!({}))).await;
        assert_eq!((res.status, res.code()), (StatusCode::UNAUTHORIZED, json!("UNAUTHENTICATED")), "{method} {path}");
    }
}

/// The profile route returns the profile and aligns the account's language with the cookie.
#[tokio::test]
async fn me_returns_the_profile_and_follows_the_language_cookie() {
    let ctx = setup().await;
    let (u, token) = signed_in(&ctx, None).await;
    let res = ctx.call(req("GET", "/api/me").cookie(format!("oc_session={token}; oc_locale=fr"))).await;
    assert_eq!(res.status, StatusCode::OK);
    let v = res.json();
    assert_eq!((v["username"].clone(), v["email"].clone(), v["maxWeeklyLimitCents"].clone()), (json!("ann"), json!("ann@test.local"), json!(50000)));
    for key in ["memberSince", "stats", "pendingLimit", "spendAlert", "termsOutdated", "hasPassword", "googleLinked", "weeklySpentCents", "tipsSeen", "tipsOff"] {
        assert!(v.get(key).is_some(), "{key}");
    }
    assert_eq!(ctx.user_by_id(&u.id).await.locale, "fr");
    // No cookie: the account keeps its language, which the browser gets as its cookie.
    let res = ctx.call(req("GET", "/api/me").session(&token)).await;
    assert_eq!(ctx.user_by_id(&u.id).await.locale, "fr");
    assert!(res.set_cookies().iter().any(|c| c.starts_with("oc_locale=fr; Path=/;")), "{:?}", res.set_cookies());
    // A cookie with an unknown language is replaced by the member's language (browser, else account).
    let res = ctx.call(req("GET", "/api/me").cookie(format!("oc_session={token}; oc_locale=de"))).await;
    assert_eq!(ctx.user_by_id(&u.id).await.locale, "fr");
    assert!(res.set_cookies().iter().any(|c| c.starts_with("oc_locale=fr;")), "{:?}", res.set_cookies());
    ctx.call(req("GET", "/api/me").cookie(format!("oc_session={token}; oc_locale=en"))).await;
    assert_eq!(ctx.user_by_id(&u.id).await.locale, "en");
}

/// Limit, self-exclusion, waiver, terms and username routes validate their body and answer like the service.
#[tokio::test]
async fn the_settings_routes_validate_and_apply() {
    let ctx = setup().await;
    let (u, token) = signed_in(&ctx, None).await;
    let call = |method: &'static str, path: &'static str, body: serde_json::Value| ctx.call(req(method, path).session(&token).json(body));
    assert_eq!(call("PUT", "/api/me/limit", json!({ "weeklySpendLimitCents": -1 })).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(call("PUT", "/api/me/limit", json!({ "weeklySpendLimitCents": 1.5 })).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(call("PUT", "/api/me/limit", json!({ "weeklySpendLimitCents": 2000 })).await.json(), json!({ "weeklySpendLimitCents": 2000, "pendingLimit": null }));
    let raised = call("PUT", "/api/me/limit", json!({ "weeklySpendLimitCents": 3000 })).await.json();
    assert_eq!((raised["weeklySpendLimitCents"].clone(), raised["pendingLimit"]["cents"].clone()), (json!(2000), json!(3000)));
    assert!(raised["pendingLimit"]["effectiveAt"].as_str().unwrap().ends_with('Z'));
    let too_high = call("PUT", "/api/me/limit", json!({ "weeklySpendLimitCents": 50001 })).await;
    assert_eq!((too_high.status, too_high.json()["error"]["message"].clone()), (StatusCode::BAD_REQUEST, json!("The limit must be between 0 and 500 €.")));

    assert_eq!(call("POST", "/api/me/self-exclusion", json!({ "days": "7" })).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(call("POST", "/api/me/self-exclusion", json!({ "days": 12 })).await.code(), json!("INVALID_INPUT"));
    let excluded = call("POST", "/api/me/self-exclusion", json!({ "days": 7 })).await.json();
    assert!(excluded["selfExcludedUntil"].as_str().unwrap().ends_with('Z'));

    assert_eq!(call("POST", "/api/me/withdrawal-waiver", json!({})).await.json(), json!({ "ok": true }));
    assert_eq!(call("POST", "/api/me/terms", json!({})).await.json(), json!({ "ok": true }));
    let me = ctx.user_by_id(&u.id).await;
    assert!(me.withdrawal_waived_at.is_some());
    assert_eq!(me.terms_version.as_deref(), Some(economy::company::terms_version_for("en")));

    assert_eq!(call("PUT", "/api/me/username", json!({ "username": "  new_name  " })).await.json(), json!({ "username": "new_name" }));
    assert_eq!(call("PUT", "/api/me/username", json!({ "username": "x".repeat(41) })).await.code(), json!("INVALID_BODY"));
    assert_eq!(call("PUT", "/api/me/username", json!({ "username": "no spaces" })).await.code(), json!("INVALID_INPUT"));
}

/// Changing the password opens a fresh session on this device and ends the others; 10 per hour.
#[tokio::test]
async fn the_password_route_keeps_this_device_signed_in() {
    let ctx = setup().await;
    let (u, token) = signed_in(&ctx, Some(PASSWORD)).await;
    let other = ctx.session_for(&u.id).await;
    let res = ctx.call(req("PUT", "/api/me/password").session(&token).json(json!({ "current": PASSWORD, "password": "another-password-1" }))).await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true })));
    let fresh = res.session_token().unwrap();
    assert_eq!(ctx.call(req("GET", "/api/me").session(&fresh)).await.status, StatusCode::OK);
    assert_eq!(ctx.call(req("GET", "/api/me").session(&other)).await.status, StatusCode::UNAUTHORIZED);
    let wrong = ctx.call(req("PUT", "/api/me/password").session(&fresh).json(json!({ "current": "nope", "password": "another-password-2" }))).await;
    assert_eq!((wrong.status, wrong.code()), (StatusCode::UNAUTHORIZED, json!("INVALID_CREDENTIALS")));
    assert_eq!(ctx.call(req("PUT", "/api/me/password").session(&fresh).json(json!({ "password": "" }))).await.status, StatusCode::BAD_REQUEST);
    for _ in 0..7 {
        ctx.call(req("PUT", "/api/me/password").session(&fresh).json(json!({}))).await;
    }
    assert_eq!(ctx.call(req("PUT", "/api/me/password").session(&fresh).json(json!({}))).await.status, StatusCode::TOO_MANY_REQUESTS);
}

/// A session the server no longer knows: `GET /api/me` (the app's bootstrap call) answers 401 and clears the cookie
/// (`Max-Age=0`); any other route answers a plain 401 with no `Set-Cookie`, so a request still in flight after a
/// password change cannot delete the new cookie.
#[tokio::test]
async fn only_the_profile_route_clears_a_stale_session_cookie() {
    let ctx = setup().await;
    let (_, token) = signed_in(&ctx, Some(PASSWORD)).await;
    let res = ctx.call(req("PUT", "/api/me/password").session(&token).json(json!({ "current": PASSWORD, "password": "another-password-1" }))).await;
    assert_eq!(res.status, StatusCode::OK);
    for stale in [token.as_str(), "forged"] {
        let me = ctx.call(req("GET", "/api/me").session(stale)).await;
        assert_eq!((me.status, me.code()), (StatusCode::UNAUTHORIZED, json!("UNAUTHENTICATED")), "{stale}");
        assert_eq!(me.set_cookies(), vec!["oc_session=; Path=/; Max-Age=0; HttpOnly; SameSite=lax".to_string()], "{stale}");
        for path in ["/api/me/history", "/api/me/export"] {
            let other = ctx.call(req("GET", path).session(stale)).await;
            assert_eq!((other.status, other.set_cookies()), (StatusCode::UNAUTHORIZED, Vec::<String>::new()), "{path} {stale}");
        }
    }
    // A valid session is never cleared.
    let fresh = res.session_token().unwrap();
    let me = ctx.call(req("GET", "/api/me").session(&fresh)).await;
    assert!(me.set_cookies().iter().all(|c| !c.starts_with("oc_session=")), "{:?}", me.set_cookies());
}

/// Erasing: the password is checked; a body that is not JSON reads as `{}`; the cookie is cleared.
#[tokio::test]
async fn the_delete_route_erases_the_account_and_signs_out() {
    let ctx = setup().await;
    let (u, token) = signed_in(&ctx, Some(PASSWORD)).await;
    let res = ctx.call(req("POST", "/api/me/delete").session(&token).raw("not json", "text/plain")).await;
    assert_eq!((res.status, res.code()), (StatusCode::UNAUTHORIZED, json!("INVALID_CREDENTIALS")));
    assert_eq!(ctx.call(req("POST", "/api/me/delete").session(&token).json(json!({ "password": 5 }))).await.status, StatusCode::BAD_REQUEST);
    let res = ctx.call(req("POST", "/api/me/delete").session(&token).json(json!({ "password": PASSWORD }))).await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true, "erasureDeferred": false })));
    assert!(res.set_cookies()[0].starts_with("oc_session=; Path=/; Max-Age=0"));
    assert!(ctx.user_by_id(&u.id).await.deleted_at.is_some());
}

/// Erasing is limited to 5 attempts per hour.
#[tokio::test]
async fn the_delete_route_is_rate_limited() {
    let ctx = setup().await;
    let (_, token) = signed_in(&ctx, Some(PASSWORD)).await;
    for _ in 0..5 {
        ctx.call(req("POST", "/api/me/delete").session(&token).json(json!({ "password": "wrong" }))).await;
    }
    assert_eq!(ctx.call(req("POST", "/api/me/delete").session(&token).json(json!({ "password": PASSWORD }))).await.status, StatusCode::TOO_MANY_REQUESTS);
}

/// The export is a pretty-printed JSON attachment.
#[tokio::test]
async fn the_export_route_downloads_a_pretty_json_file() {
    let ctx = setup().await;
    let (_, token) = signed_in(&ctx, None).await;
    let res = ctx.call(req("GET", "/api/me/export").session(&token)).await;
    assert_eq!(res.status, StatusCode::OK);
    assert_eq!(res.headers["content-type"], "application/json");
    assert_eq!(res.headers["content-disposition"], "attachment; filename=\"onlycase-mes-donnees.json\"");
    assert_eq!(res.headers["cache-control"], "private, no-store");
    assert!(res.text().starts_with("{\n  \"exportedAt\": \""));
    assert_eq!(res.json()["user"]["email"], "ann@test.local");
}

/// The history route takes the list parameters plus `onlyNew=1` / `bundle=1` (any other value is refused).
#[tokio::test]
async fn the_history_route_validates_its_query() {
    let ctx = setup().await;
    let (_, token) = signed_in(&ctx, None).await;
    let res = ctx.call(req("GET", "/api/me/history?page=2&pageSize=5&onlyNew=1&bundle=1&order=asc&q=x&from=2026-01-01&to=2026-12-31").session(&token)).await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "openings": [], "total": 0, "page": 2, "pageSize": 5 })));
    for q in ["onlyNew=yes", "bundle=0", "pageSize=4", "page=0", "order=up", "from=nope"] {
        assert_eq!(ctx.call(req("GET", format!("/api/me/history?{q}")).session(&token)).await.status, StatusCode::BAD_REQUEST, "{q}");
    }
    // Empty values are ignored.
    assert_eq!(ctx.call(req("GET", "/api/me/history?onlyNew=&q=").session(&token)).await.status, StatusCode::OK);
}

/// The language route sets a one-year cookie for everyone and the account of a signed-in member.
#[tokio::test]
async fn the_locale_route_sets_the_cookie_and_the_account() {
    let ctx = setup().await;
    let res = ctx.call(req("PUT", "/api/locale").json(json!({ "locale": "fr" }))).await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "locale": "fr" })));
    let cookie = &res.set_cookies()[0];
    assert!(regex::Regex::new(r"^oc_locale=fr; Path=/; Expires=[^;]+ GMT; Max-Age=31536000; SameSite=lax$").unwrap().is_match(cookie), "{cookie}");
    assert_eq!(ctx.call(req("PUT", "/api/locale").json(json!({ "locale": "de" }))).await.status, StatusCode::BAD_REQUEST);
    let (u, token) = signed_in(&ctx, None).await;
    ctx.call(req("PUT", "/api/locale").session(&token).json(json!({ "locale": "fr" }))).await;
    assert_eq!(ctx.user_by_id(&u.id).await.locale, "fr");
}

/// Dev switcher: 404 unless MAIL_DEV_LINKS=1 outside production; it lists verified unbanned local accounts (newest
/// first) and signs into one of them; anything else is NOT_FOUND.
#[tokio::test]
async fn the_dev_switcher_lists_and_signs_into_local_accounts_in_development_only() {
    let ctx = setup().await;
    assert_eq!(ctx.call(req("GET", "/api/dev/accounts")).await.status, StatusCode::NOT_FOUND);
    assert_eq!(ctx.call(req("POST", "/api/dev/switch").json(json!({ "userId": "x" }))).await.status, StatusCode::NOT_FOUND);

    let dev = setup_with(settings().with("MAIL_DEV_LINKS", "1")).await;
    let local = test_support::create_user(dev.pool(), test_support::NewUser { email: "luna@onlycase.local", username: "luna", email_verified: true, ..Default::default() }).await;
    test_support::create_user(dev.pool(), test_support::NewUser { email: "unverified@onlycase.local", username: "unv", ..Default::default() }).await;
    let outsider = dev.member("outsider", None).await;
    let res = dev.call(req("GET", "/api/dev/accounts")).await;
    assert_eq!(res.json(), json!({ "current": null, "accounts": [{ "id": local, "username": "luna", "email": "luna@onlycase.local", "role": "USER" }] }));

    let old = dev.session_for(&outsider.id).await;
    let res = dev.call(req("POST", "/api/dev/switch").session(&old).json(json!({ "userId": local }))).await;
    assert_eq!((res.status, res.json()), (StatusCode::OK, json!({ "ok": true })));
    assert_eq!(res.set_cookies().iter().filter(|c| c.starts_with("oc_session=")).count(), 1, "one cookie per name, the new session");
    let token = res.session_token().unwrap();
    assert_eq!(dev.call(req("GET", "/api/dev/accounts").session(&token)).await.json()["current"], json!(local));
    assert_eq!(dev.count("Session", &format!(r#""userId" = '{}'"#, outsider.id)).await, 0, "the previous session ended");
    for body in [json!({ "userId": outsider.id }), json!({ "userId": "nope" })] {
        assert_eq!(dev.call(req("POST", "/api/dev/switch").json(body)).await.status, StatusCode::NOT_FOUND);
    }
    assert_eq!(dev.call(req("POST", "/api/dev/switch").json(json!({ "userId": "" }))).await.status, StatusCode::BAD_REQUEST);
}

/// The tips route: the flag first (503 while off), then the body; marks a tip seen once, turns tips off and on, and
/// starts over; `/api/me` follows.
#[tokio::test]
async fn the_tips_route_marks_turns_off_and_resets() {
    let ctx = setup().await;
    let (_, token) = signed_in(&ctx, None).await;
    let tips = |body: serde_json::Value| ctx.call(req("PUT", "/api/me/tips").session(&token).json(body));
    let off = tips(json!({ "seen": "welcome" })).await;
    assert_eq!((off.status, off.code()), (StatusCode::SERVICE_UNAVAILABLE, json!("FEATURE_DISABLED")));
    ctx.set_flag("onboardingTips", true).await;
    let me = ctx.call(req("GET", "/api/me").session(&token)).await.json();
    assert_eq!((me["tipsSeen"].clone(), me["tipsOff"].clone()), (json!([]), json!(false)));
    assert_eq!(tips(json!({ "seen": "welcome" })).await.json(), json!({ "tipsSeen": ["welcome"], "tipsOff": false }));
    assert_eq!(tips(json!({ "seen": "welcome" })).await.json(), json!({ "tipsSeen": ["welcome"], "tipsOff": false }));
    assert_eq!(tips(json!({ "seen": "case" })).await.json(), json!({ "tipsSeen": ["welcome", "case"], "tipsOff": false }));
    assert_eq!(tips(json!({ "off": true })).await.json(), json!({ "tipsSeen": ["welcome", "case"], "tipsOff": true }));
    let me = ctx.call(req("GET", "/api/me").session(&token)).await.json();
    assert_eq!((me["tipsSeen"].clone(), me["tipsOff"].clone()), (json!(["welcome", "case"]), json!(true)));
    assert_eq!(tips(json!({ "off": false })).await.json(), json!({ "tipsSeen": ["welcome", "case"], "tipsOff": false }));
    assert_eq!(tips(json!({ "reset": true })).await.json(), json!({ "tipsSeen": [], "tipsOff": false }));
    for body in [json!({ "seen": "shards" }), json!({ "off": "yes" }), json!({ "reset": false }), json!([])] {
        let res = tips(body.clone()).await;
        assert_eq!((res.status, res.code()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")), "{body}");
    }
}

/// 120 changes per hour, then 429.
#[tokio::test]
async fn the_tips_route_is_rate_limited() {
    let ctx = setup().await;
    let (_, token) = signed_in(&ctx, None).await;
    ctx.set_flag("onboardingTips", true).await;
    for _ in 0..120 {
        assert_eq!(ctx.call(req("PUT", "/api/me/tips").session(&token).json(json!({ "seen": "case" }))).await.status, StatusCode::OK);
    }
    let res = ctx.call(req("PUT", "/api/me/tips").session(&token).json(json!({ "seen": "case" }))).await;
    assert_eq!((res.status, res.code()), (StatusCode::TOO_MANY_REQUESTS, json!("RATE_LIMITED")));
}

/// The migration's backfill marks every account that exists at deploy time as having seen all the current tips; an
/// account created afterwards starts with none.
#[tokio::test]
async fn the_migration_marks_existing_accounts_as_having_seen_every_tip() {
    let ctx = setup().await;
    let (old, _) = signed_in(&ctx, None).await;
    let sql = include_str!("../../../../prisma/migrations/20261124120000_onboarding_tips/migration.sql");
    let ids = identity::tips::TIP_IDS.iter().map(|id| format!("'{id}'")).collect::<Vec<_>>().join(", ");
    assert!(sql.contains(&format!("ARRAY[{ids}]")), "the backfill lists every tip");
    ctx.exec(&sql[sql.find("UPDATE").unwrap()..]).await;
    let newcomer = ctx.member("noah", None).await;
    assert_eq!(identity::tips::read_tips(&ctx.p, &old.id).await.unwrap().tips_seen, identity::tips::TIP_IDS.to_vec());
    assert_eq!(identity::tips::read_tips(&ctx.p, &newcomer.id).await.unwrap().tips_seen, Vec::<String>::new());
}
