//! # Feature: who is signed in, and who may moderate
//!
//! A member is signed in with a valid session **and** a verified email **and** no ban. The cookie is read exactly as
//! Next.js reads it. When `SUPER_ADMIN_EMAIL` is set, that account is the only moderator: it is promoted to ADMIN when
//! it signs in, every other ADMIN is demoted at start-up (to CREATOR when it runs an active creator profile, else USER),
//! and admin routes answer "not found" to everyone else. Signing in and out set the `oc_session` cookie with the
//! attributes Next.js writes (`Secure` in production only).
//!
//! ## What is tested
//! `cookie`, `decode_uri_component`, `current_user`, `require_user`, `require_admin`, `require_super_admin`,
//! `may_moderate`, `is_super_admin`, `promote_if_super_admin`, `demote_other_admins`, `start_session`, `end_session`,
//! `forget_stale_session` (src/auth.rs).
//!
//! ## How
//! Cookie parsing is compared with Next.js's own `RequestCookies` (golden vectors); the rest runs on a real database
//! with users and sessions created in SQL.

mod common;

use axum::http::HeaderMap;
use chrono::Duration;
use common::{cookie_headers, golden, platform};
use platform::auth::{
    cookie, current_user, decode_uri_component, demote_other_admins, end_session, is_super_admin, may_moderate, require_admin,
    require_super_admin, require_user, start_session,
};
use platform::http::with_common_layers;
use platform::{ErrorCode, Settings};
use test_support::{create_fan, create_session, create_user, now, NewUser};

/// `cookies().get("oc_session")?.value` on 16 headers: last value wins, `=` inside values, no `=` means "true", percent
/// decoding (a value that does not decode is skipped), names not trimmed.
#[test]
fn cookies_are_parsed_like_nextjs() {
    for v in golden()["cookieParses"].as_array().unwrap() {
        assert_eq!(cookie(&cookie_headers(v["cookie"].as_str().unwrap()), "oc_session").as_deref(), v["value"].as_str(), "{v}");
    }
    assert_eq!(cookie(&HeaderMap::new(), "oc_session"), None);
    assert_eq!(cookie(&common::headers(&[("cookie", "a=1"), ("cookie", "oc_session=x")]), "oc_session").as_deref(), Some("x"));
}

/// `decodeURIComponent`: escapes decoded as UTF-8, bad escapes and invalid UTF-8 refused.
#[test]
fn uri_components_decode_like_javascript() {
    assert_eq!(decode_uri_component("a%20b%E2%82%AC").as_deref(), Some("a b€"));
    assert_eq!(decode_uri_component("100%"), None);
    assert_eq!(decode_uri_component("%zz"), None);
    assert_eq!(decode_uri_component("%+1"), None);
    assert_eq!(decode_uri_component("%FF"), None);
}

fn session_cookie(token: &str) -> HeaderMap {
    cookie_headers(&format!("theme=dark; oc_session={token}"))
}

/// A verified, unbanned member with a valid session is signed in; without a cookie, with an empty or unknown token,
/// unverified, banned or expired: nobody, and `require_user` answers 401 "Sign in to continue.".
#[tokio::test]
async fn only_a_verified_unbanned_member_with_a_valid_session_is_signed_in() {
    let (db, p) = platform(Settings::development()).await;
    let pool = &db.pool;
    let fan = create_fan(pool, "fan@test.local", "fan").await;
    let ok = create_session(pool, &fan, now() + Duration::days(1)).await;
    assert_eq!(require_user(&p, &session_cookie(&ok)).await.unwrap().id, fan);

    let unverified = create_user(pool, NewUser { email: "u@test.local", username: "u", ..Default::default() }).await;
    let unverified = create_session(pool, &unverified, now() + Duration::days(1)).await;
    let banned = create_fan(pool, "b@test.local", "b").await;
    sqlx::query(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = $1"#).bind(&banned).execute(pool).await.unwrap();
    let banned = create_session(pool, &banned, now() + Duration::days(1)).await;
    let expired = create_session(pool, &fan, now() - Duration::seconds(1)).await;
    for headers in [HeaderMap::new(), cookie_headers("oc_session="), session_cookie("forged"), session_cookie(&unverified), session_cookie(&banned), session_cookie(&expired)] {
        assert!(current_user(&p, &headers).await.unwrap().is_none(), "{headers:?}");
        let e = require_user(&p, &headers).await.unwrap_err();
        assert_eq!((e.code(), e.message().as_str()), (Some(ErrorCode::UNAUTHENTICATED), "Sign in to continue."));
    }
}

async fn admin_and_member(p: &platform::Platform, pool: &sqlx::PgPool) -> (String, String, String, String) {
    let _ = p;
    let admin = create_fan(pool, "boss@test.local", "boss").await;
    let other_admin = create_fan(pool, "other@test.local", "other").await;
    sqlx::query(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" IN ($1, $2)"#).bind(&admin).bind(&other_admin).execute(pool).await.unwrap();
    let a = create_session(pool, &admin, now() + Duration::days(1)).await;
    let o = create_session(pool, &other_admin, now() + Duration::days(1)).await;
    (admin, other_admin, a, o)
}

/// Without SUPER_ADMIN_EMAIL every ADMIN moderates; a member gets "not found" from admin routes, and nobody passes
/// `require_super_admin`.
#[tokio::test]
async fn without_a_super_admin_every_admin_moderates() {
    let (db, p) = platform(Settings::development()).await;
    let (admin, _, a, o) = admin_and_member(&p, &db.pool).await;
    assert_eq!(require_admin(&p, &session_cookie(&a)).await.unwrap().id, admin);
    assert!(require_admin(&p, &session_cookie(&o)).await.is_ok());
    let fan = create_fan(&db.pool, "fan@test.local", "fan").await;
    let f = create_session(&db.pool, &fan, now() + Duration::days(1)).await;
    assert_eq!(require_admin(&p, &session_cookie(&f)).await.unwrap_err().code(), Some(ErrorCode::NOT_FOUND));
    assert_eq!(require_super_admin(&p, &session_cookie(&a)).await.unwrap_err().code(), Some(ErrorCode::NOT_FOUND));
    assert_eq!(require_admin(&p, &HeaderMap::new()).await.unwrap_err().code(), Some(ErrorCode::UNAUTHENTICATED));
}

/// With SUPER_ADMIN_EMAIL (compared trimmed and case-insensitively), only that account moderates; the other ADMIN gets
/// "not found"; the super admin passes `require_super_admin`.
#[tokio::test]
async fn with_a_super_admin_only_that_account_moderates() {
    let (db, p) = platform(Settings::development().with("SUPER_ADMIN_EMAIL", " BOSS@test.local ")).await;
    let (admin, _, a, o) = admin_and_member(&p, &db.pool).await;
    assert_eq!(require_admin(&p, &session_cookie(&a)).await.unwrap().id, admin);
    assert_eq!(require_super_admin(&p, &session_cookie(&a)).await.unwrap().id, admin);
    assert_eq!(require_admin(&p, &session_cookie(&o)).await.unwrap_err().code(), Some(ErrorCode::NOT_FOUND));
    assert!(is_super_admin(&p, " Boss@Test.Local"));
    assert!(!is_super_admin(&p, "other@test.local"));
}

/// The super admin signing in without the ADMIN role is promoted (in the database too); a USER is never a moderator.
#[tokio::test]
async fn the_super_admin_is_promoted_when_signing_in() {
    let (db, p) = platform(Settings::development().with("SUPER_ADMIN_EMAIL", "boss@test.local")).await;
    let boss = create_fan(&db.pool, "boss@test.local", "boss").await;
    let s = create_session(&db.pool, &boss, now() + Duration::days(1)).await;
    let user = current_user(&p, &session_cookie(&s)).await.unwrap().unwrap();
    assert_eq!(user.role, "ADMIN");
    let role: String = sqlx::query_scalar(r#"SELECT "role"::text FROM "User" WHERE "id" = $1"#).bind(&boss).fetch_one(&db.pool).await.unwrap();
    assert_eq!(role, "ADMIN");
    let mut member = user.clone();
    member.role = "USER".into();
    assert!(!may_moderate(&p, &member));
}

/// At start-up with a super admin, the other ADMINs go back to CREATOR (active creator profile) or USER; the super
/// admin keeps its role. Without a super admin nothing changes.
#[tokio::test]
async fn other_admins_are_demoted_at_start_up() {
    let (db, p) = platform(Settings::development().with("SUPER_ADMIN_EMAIL", "boss@test.local")).await;
    let pool = &db.pool;
    let (boss, other, _, _) = admin_and_member(&p, pool).await;
    let creator = create_fan(pool, "c@test.local", "c").await;
    let inactive = create_fan(pool, "i@test.local", "i").await;
    sqlx::query(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" IN ($1, $2)"#).bind(&creator).bind(&inactive).execute(pool).await.unwrap();
    for (user, active) in [(&creator, true), (&inactive, false)] {
        sqlx::query(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName", "active") VALUES ($1, $1, $1, 'C', $2)"#)
            .bind(user)
            .bind(active)
            .execute(pool)
            .await
            .unwrap();
    }
    let unset = platform::Platform::for_tests(pool.clone(), Settings::development());
    assert_eq!(demote_other_admins(&unset).await.unwrap(), 0);
    assert_eq!(demote_other_admins(&p).await.unwrap(), 3);
    let role = |id: String| async move { sqlx::query_scalar::<_, String>(r#"SELECT "role"::text FROM "User" WHERE "id" = $1"#).bind(id).fetch_one(pool).await.unwrap() };
    assert_eq!(role(boss).await, "ADMIN");
    assert_eq!(role(other).await, "USER");
    assert_eq!(role(creator).await, "CREATOR");
    assert_eq!(role(inactive).await, "USER");
}

/// Signing in sets `oc_session=<token>; Path=/; Expires=…; Max-Age=2592000; HttpOnly; SameSite=lax` (plus `Secure` in
/// production) and the token opens the session; signing out clears it (`Max-Age=0`, no `Expires`) and deletes it.
#[tokio::test]
async fn session_cookies_have_the_nextjs_attributes() {
    for production in [false, true] {
        let settings = if production { Settings::development().with("NODE_ENV", "production") } else { Settings::development() };
        let (db, p) = platform(settings).await;
        let fan = create_fan(&db.pool, "fan@test.local", "fan").await;
        p.clock.set(test_support::now());
        let set = start_session(&p, &fan).await.unwrap();
        let set = set.to_str().unwrap();
        let token = set.strip_prefix("oc_session=").unwrap().split(';').next().unwrap();
        let expires = (p.now() + Duration::days(30)).and_utc().format("%a, %d %b %Y %H:%M:%S GMT").to_string();
        let secure = if production { "; Secure" } else { "" };
        assert_eq!(set, format!("oc_session={token}; Path=/; Expires={expires}; Max-Age=2592000{secure}; HttpOnly; SameSite=lax"));
        assert_eq!(require_user(&p, &session_cookie(token)).await.unwrap().id, fan);

        let cleared = end_session(&p, &session_cookie(token)).await.unwrap();
        assert_eq!(cleared.to_str().unwrap(), format!("oc_session=; Path=/; Max-Age=0{secure}; HttpOnly; SameSite=lax"));
        assert!(current_user(&p, &session_cookie(token)).await.unwrap().is_none());
        assert!(end_session(&p, &HeaderMap::new()).await.is_ok());
    }
}

/// A route that reads the member (`requireUser`) through the common layers, and one that then opens a new session.
fn stale_app(p: platform::AppState) -> axum::Router {
    use axum::extract::State;
    use axum::response::IntoResponse;
    let router = axum::Router::new()
        .route("/me", axum::routing::get(|State(p): State<platform::AppState>, h: HeaderMap| async move { require_user(&p, &h).await.map(|u| u.id) }))
        .route(
            "/switch",
            axum::routing::get(|State(p): State<platform::AppState>, h: HeaderMap| async move {
                let _ = current_user(&p, &h).await;
                let fan: String = sqlx::query_scalar(r#"SELECT "id" FROM "User" LIMIT 1"#).fetch_one(&p.pool).await.unwrap();
                ([(axum::http::header::SET_COOKIE, start_session(&p, &fan).await.unwrap())], "ok").into_response()
            }),
        );
    with_common_layers(router, p)
}

/// A session cookie the server no longer knows (unknown, revoked, expired) is cleared on the response (`Max-Age=0`),
/// so the bare-path rewrites follow the browser's language again. A valid session, an unverified member's, no cookie,
/// or a response that opens a new session leave it alone.
#[tokio::test]
async fn a_stale_session_cookie_is_cleared_on_the_response() {
    let (db, p) = platform(Settings::development()).await;
    let pool = &db.pool;
    let fan = create_fan(pool, "fan@test.local", "fan").await;
    let app = stale_app(p.clone());
    let set_cookies = |h: &HeaderMap| h.get_all("set-cookie").iter().map(|v| v.to_str().unwrap().to_string()).collect::<Vec<_>>();
    let cleared = vec!["oc_session=; Path=/; Max-Age=0; HttpOnly; SameSite=lax".to_string()];

    let revoked = create_session(pool, &fan, now() + Duration::days(1)).await;
    sqlx::query(r#"DELETE FROM "Session" WHERE "tokenHash" = $1"#).bind(platform::session::sha256(&revoked)).execute(pool).await.unwrap();
    let expired = create_session(pool, &fan, now() - Duration::seconds(1)).await;
    for token in ["forged", revoked.as_str(), expired.as_str()] {
        let (status, h, _) = common::send(&app, "GET", "/me", &[("cookie", &format!("theme=dark; oc_session={token}"))]).await;
        assert_eq!((status.as_u16(), set_cookies(&h)), (401, cleared.clone()), "{token}");
    }

    let ok = create_session(pool, &fan, now() + Duration::days(1)).await;
    let unverified = create_user(pool, NewUser { email: "u@test.local", username: "u", ..Default::default() }).await;
    let unverified = create_session(pool, &unverified, now() + Duration::days(1)).await;
    for (cookie, status) in [(format!("oc_session={ok}"), 200), (format!("oc_session={unverified}"), 401), ("theme=dark".into(), 401), ("oc_session=".into(), 401)] {
        let (got, h, _) = common::send(&app, "GET", "/me", &[("cookie", &cookie)]).await;
        assert_eq!((got.as_u16(), set_cookies(&h)), (status, Vec::<String>::new()), "{cookie}");
    }

    // A route that opens a session after meeting a stale one: only the new session cookie is sent.
    let (_, h, _) = common::send(&app, "GET", "/switch", &[("cookie", "oc_session=forged")]).await;
    let set = set_cookies(&h);
    assert!(set.len() == 1 && set[0].starts_with("oc_session=") && set[0].contains("Max-Age=2592000"), "{set:?}");

    // Called outside a request (no layer), a stale cookie is simply nobody.
    assert!(current_user(&p, &session_cookie("forged")).await.unwrap().is_none());
}
