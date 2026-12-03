//! # Feature: browser error reports (flag `clientErrors`)
//!
//! Pages post the JavaScript errors visitors hit to `POST /api/client-errors`. With the flag off (the default) the route
//! answers 204 and counts, stores and logs nothing. On: a body over 8 KiB is refused (413), the reports are rate-limited
//! per address and per session (429), a request from another site is refused (403 FORBIDDEN_ORIGIN), a body that is not
//! a report gets 204 and nothing stored. A report is reduced again (no email, no query, no user) and stored as one row per
//! fingerprint and UTC day: the same error only raises `count`. Rows are purged 30 days after their last report.
//!
//! ## What is tested
//! `moderation::client_errors::{client_errors, record_client_error}` through the whole router — the tests of
//! `src/server/client-errors.test.ts`.
//!
//! ## How
//! The moderation fixtures; requests with their own headers (address, user agent, origin, cookie); rows read in SQL.

mod common;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{count, setup, Ctx};
use moderation::client_errors::{fingerprint_of, record_client_error, ClientErrorReport, CLIENT_ERRORS_PER_IP, CLIENT_ERRORS_PER_SESSION, CLIENT_ERROR_MAX_BYTES};
use moderation::retention::purge_expired_data;
use platform::{Flag, Platform};
use serde_json::{json, Value};
use tower::ServiceExt;

const CHROME: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.85 Safari/537.36";

fn report(message: &str) -> String {
    json!({ "kind": "error", "message": message, "frames": ["/_next/static/chunks/a.js:1:2"], "path": "/fr/collection?reset=SECRET" }).to_string()
}

async fn post(p: &Arc<Platform>, body: Body, headers: &[(&str, &str)]) -> (StatusCode, Value) {
    let mut req = Request::builder().method("POST").uri("/api/client-errors").header("host", "localhost:3000").header("content-type", "text/plain;charset=UTF-8");
    let mut defaults = vec![("x-forwarded-for", "203.0.113.9"), ("user-agent", CHROME), ("origin", "http://localhost:3000")];
    defaults.retain(|(k, _)| !headers.iter().any(|(h, _)| h == k));
    for (k, v) in defaults.iter().chain(headers) {
        req = req.header(*k, *v);
    }
    let res = common::app(p).oneshot(req.body(body).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = http_body_util::BodyExt::collect(res.into_body()).await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn send(ctx: &Ctx, body: &str, headers: &[(&str, &str)]) -> StatusCode {
    post(&ctx.p, Body::from(body.to_string()), headers).await.0
}

async fn on(ctx: &Ctx) {
    ctx.p.flags.set(&ctx.admin, Flag::ClientErrors, true, ctx.p.now()).await.unwrap();
}

/// Flag off (the default): 204, nothing counted, stored.
#[tokio::test]
async fn flag_off_stores_and_counts_nothing() {
    let ctx = setup().await;
    assert_eq!(send(&ctx, &report("TypeError: x"), &[]).await, StatusCode::NO_CONTENT);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ClientError""#).await, 0);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "RateLimitHit""#).await, 0);
}

/// One reduced row per error and day: ten reports of the same error, one row counted 10, one signed in.
#[tokio::test]
async fn a_storm_raises_one_rows_count() {
    let ctx = setup().await;
    on(&ctx).await;
    let token = ctx.session_for(&ctx.fans[0]).await;
    let cookie = format!("oc_session={token}");
    assert_eq!(send(&ctx, &report("TypeError: x for lena@gmail.com"), &[("cookie", &cookie)]).await, StatusCode::NO_CONTENT);
    for i in 0..9 {
        let ip = format!("198.51.100.{i}");
        assert_eq!(send(&ctx, &report("TypeError: x for lena@gmail.com"), &[("x-forwarded-for", &ip)]).await, StatusCode::NO_CONTENT);
    }
    let row: (String, String, Vec<String>, String, String, i32, i32, String) = sqlx::query_as(
        r#"SELECT "kind", "message", "frames", "path", "browser", "count", "signedInCount", "fingerprint" FROM "ClientError""#,
    )
    .fetch_one(ctx.pool())
    .await
    .unwrap();
    assert_eq!(
        (row.0.as_str(), row.1.as_str(), row.2.clone(), row.3.as_str(), row.4.as_str(), row.5, row.6),
        ("error", "TypeError: x for <email>", vec!["/_next/static/chunks/a.js:1:2".to_string()], "/fr/collection", "Chrome 131", 10, 1)
    );
    let e = ClientErrorReport { kind: "error", message: "TypeError: x for <email>".into(), frames: vec!["/_next/static/chunks/a.js:1:2".into()], path: "/fr/collection".into() };
    assert_eq!(row.7, fingerprint_of(&e));
    assert_eq!(send(&ctx, &report("RangeError: y"), &[("x-forwarded-for", "198.51.100.200")]).await, StatusCode::NO_CONTENT);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ClientError""#).await, 2);
}

/// A new UTC day starts a new row for the same error.
#[tokio::test]
async fn a_new_day_starts_a_new_row() {
    let ctx = setup().await;
    let e = ClientErrorReport { kind: "error", message: "TypeError: x".into(), frames: vec![], path: "/".into() };
    let at = |s: &str| chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").unwrap();
    assert_eq!(record_client_error(&ctx.p, &e, "Firefox 133", false, at("2026-12-01 23:59:00")).await.unwrap(), 1);
    assert_eq!(record_client_error(&ctx.p, &e, "Firefox 133", false, at("2026-12-01 23:59:30")).await.unwrap(), 2);
    assert_eq!(record_client_error(&ctx.p, &e, "Firefox 133", true, at("2026-12-02 00:00:10")).await.unwrap(), 1);
    let rows: Vec<(String, i32, i32, String, String)> = sqlx::query_as(
        r#"SELECT "day"::text, "count", "signedInCount", to_char("firstSeen", 'HH24:MI:SS'), to_char("lastSeen", 'HH24:MI:SS') FROM "ClientError" ORDER BY "day""#,
    )
    .fetch_all(ctx.pool())
    .await
    .unwrap();
    assert_eq!(rows, vec![("2026-12-01".into(), 2, 0, "23:59:00".into(), "23:59:30".into()), ("2026-12-02".into(), 1, 1, "00:00:10".into(), "00:00:10".into())]);
}

/// A body over 8 KiB, declared or streamed, is refused before it is read.
#[tokio::test]
async fn a_body_over_the_cap_is_refused() {
    let ctx = setup().await;
    on(&ctx).await;
    let big = report(&"x".repeat(CLIENT_ERROR_MAX_BYTES));
    let len = big.len().to_string();
    assert_eq!(send(&ctx, &big, &[("content-length", &len)]).await, StatusCode::PAYLOAD_TOO_LARGE);
    // No Content-Length: only too big once read.
    assert_eq!(send(&ctx, &"y".repeat(12 * 1024), &[]).await, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ClientError""#).await, 0);
}

/// Rate-limited per address, then per session cookie across addresses.
#[tokio::test]
async fn rate_limited_per_address_and_per_session() {
    let ctx = setup().await;
    on(&ctx).await;
    for i in 0..CLIENT_ERRORS_PER_IP {
        assert_eq!(send(&ctx, &report(&format!("E{i}")), &[]).await, StatusCode::NO_CONTENT);
    }
    let (status, body) = post(&ctx.p, Body::from(report("x")), &[]).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::TOO_MANY_REQUESTS, json!("RATE_LIMITED")));
    assert_eq!(send(&ctx, &report("x"), &[("x-forwarded-for", "198.51.100.1")]).await, StatusCode::NO_CONTENT);
    for i in 0..CLIENT_ERRORS_PER_SESSION {
        let ip = format!("192.0.2.{i}");
        assert_eq!(send(&ctx, &report("x"), &[("cookie", "oc_session=some-token"), ("x-forwarded-for", &ip)]).await, StatusCode::NO_CONTENT);
    }
    assert_eq!(send(&ctx, &report("x"), &[("cookie", "oc_session=some-token"), ("x-forwarded-for", "192.0.2.250")]).await, StatusCode::TOO_MANY_REQUESTS);
}

/// Another site: 403 FORBIDDEN_ORIGIN; a body that is not a report: 204, nothing stored.
#[tokio::test]
async fn other_sites_and_non_reports() {
    let ctx = setup().await;
    on(&ctx).await;
    let (status, body) = post(&ctx.p, Body::from(report("x")), &[("origin", "https://evil.example")]).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::FORBIDDEN, json!("FORBIDDEN_ORIGIN")));
    for body in ["garbage", "[]", r#"{"message":""}"#] {
        assert_eq!(send(&ctx, body, &[]).await, StatusCode::NO_CONTENT, "{body}");
    }
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ClientError""#).await, 0);
}

/// Rows go 30 days after their last report.
#[tokio::test]
async fn rows_are_purged_after_thirty_days() {
    let ctx = setup().await;
    let e = ClientErrorReport { kind: "error", message: "TypeError: x".into(), frames: vec![], path: "/".into() };
    let now = ctx.p.now();
    record_client_error(&ctx.p, &e, "Chrome 131", false, now - chrono::Duration::days(31)).await.unwrap();
    record_client_error(&ctx.p, &e, "Chrome 131", false, now - chrono::Duration::days(29)).await.unwrap();
    let r = purge_expired_data(&ctx.p, false, moderation::retention::BATCH).await.unwrap();
    assert_eq!(r.counts.iter().find(|(t, _)| *t == "ClientError").map(|(_, n)| *n), Some(1));
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ClientError""#).await, 1);
}
