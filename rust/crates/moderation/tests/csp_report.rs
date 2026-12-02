//! # Feature: the Content Security Policy report endpoint
//!
//! Browsers post the violations of the report-only CSP to `/api/csp-report`, in either format. The endpoint answers 204
//! whatever the Origin, refuses a body over 16 KiB (413) and limits each address to 60 reports per 10 minutes (429).
//!
//! ## What is tested
//! `moderation::csp_report` through the whole router (origin check included) — the tests of
//! `src/server/csp-report.test.ts`; the redaction itself is tested in the module (`cargo test -p moderation --lib`).
//!
//! ## How
//! Raw requests with their own `Content-Type`, `Origin` and `X-Forwarded-For`; the limiter's rows are inserted in SQL.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{app, set, setup};
use tower::ServiceExt;

const REPORT: &str = r#"{"csp-report":{"document-uri":"https://onlycase.fr/aide?token=SECRET","effective-directive":"script-src-elem","blocked-uri":"inline"}}"#;

async fn post(ctx: &common::Ctx, body: Body, headers: &[(&str, &str)]) -> StatusCode {
    let mut req = Request::builder().method("POST").uri("/api/csp-report").header("host", "localhost:3000");
    if !headers.iter().any(|(k, _)| *k == "x-forwarded-for") {
        req = req.header("x-forwarded-for", "203.0.113.9");
    }
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    app(&ctx.p).oneshot(req.body(body).unwrap()).await.unwrap().status()
}

/// Both formats, a foreign or `null` Origin: 204.
#[tokio::test]
async fn takes_both_formats_whatever_the_origin() {
    let ctx = setup().await;
    assert_eq!(post(&ctx, Body::from(REPORT), &[("content-type", "application/csp-report"), ("origin", "null")]).await, StatusCode::NO_CONTENT);
    let batch = r#"[{"type":"csp-violation","body":{"documentURL":"https://onlycase.fr/demo","effectiveDirective":"img-src","blockedURL":"data"}}]"#;
    assert_eq!(post(&ctx, Body::from(batch), &[("content-type", "application/reports+json"), ("origin", "https://elsewhere.example")]).await, StatusCode::NO_CONTENT);
    assert_eq!(post(&ctx, Body::from("garbage"), &[]).await, StatusCode::NO_CONTENT);
}

/// Over 16 KiB, declared or not: 413.
#[tokio::test]
async fn refuses_a_body_over_the_cap() {
    let ctx = setup().await;
    let big = "x".repeat(16 * 1024 + 1);
    assert_eq!(post(&ctx, Body::from(big.clone()), &[("content-length", &big.len().to_string())]).await, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(post(&ctx, Body::from(big), &[]).await, StatusCode::PAYLOAD_TOO_LARGE);
}

/// The 61st report of an address within 10 minutes: 429; another address still gets through.
#[tokio::test]
async fn is_rate_limited_per_address() {
    let ctx = setup().await;
    for _ in 0..60 {
        set(ctx.pool(), r#"INSERT INTO "RateLimitHit" ("key", "at") VALUES ('csp-report:203.0.113.9', now())"#).await;
    }
    assert_eq!(post(&ctx, Body::from(REPORT), &[]).await, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(post(&ctx, Body::from(REPORT), &[("x-forwarded-for", "198.51.100.1")]).await, StatusCode::NO_CONTENT);
}

/// Known noise of the static shells (React's boundary script, Next's shell scripts): 204, never counted, even for an
/// address already rate-limited.
#[tokio::test]
async fn known_noise_is_answered_without_the_database() {
    let ctx = setup().await;
    for _ in 0..60 {
        set(ctx.pool(), r#"INSERT INTO "RateLimitHit" ("key", "at") VALUES ('csp-report:203.0.113.9', now())"#).await;
    }
    for sample in ["$RB=[];$RV=function(a){$RT=performance", "self.__next_f.push([1,\"1:I[2"] {
        let body = serde_json::json!({"csp-report": {"document-uri": "https://onlycase.fr/fr/aide", "effective-directive": "script-src-elem", "blocked-uri": "inline", "script-sample": sample}}).to_string();
        assert_eq!(post(&ctx, Body::from(body), &[]).await, StatusCode::NO_CONTENT, "{sample}");
    }
    assert_eq!(common::count(ctx.pool(), r#"SELECT count(*) FROM "RateLimitHit""#).await, 60);
}
