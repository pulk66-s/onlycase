//! Helpers shared by the platform test files. No logic under test lives here: loaders, fixtures and request builders.
#![allow(dead_code)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use platform::{Platform, Settings};
use serde_json::Value;
use test_support::TestDb;
use tower::ServiceExt;

/// `golden.json`, produced by the TypeScript code itself (`npx tsx rust/tools/platform-golden.ts`).
pub fn golden() -> Value {
    serde_json::from_str(include_str!("../golden.json")).unwrap()
}

/// A fresh database and a platform on it (emails captured in memory).
pub async fn platform(settings: Settings) -> (TestDb, Arc<Platform>) {
    let db = TestDb::new().await;
    let p = Arc::new(Platform::for_tests(db.pool.clone(), settings));
    (db, p)
}

/// Headers with a single `Cookie` header.
pub fn cookie_headers(cookie: &str) -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert("cookie", HeaderValue::from_str(cookie).unwrap());
    h
}

pub fn headers(pairs: &[(&str, &str)]) -> HeaderMap {
    let mut h = HeaderMap::new();
    for (k, v) in pairs {
        h.append(axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), HeaderValue::from_str(v).unwrap());
    }
    h
}

/// Sends a request through a router; returns the status, the headers and the body (JSON, or `Null`).
pub async fn send(app: &Router, method: &str, uri: &str, pairs: &[(&str, &str)]) -> (StatusCode, HeaderMap, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    for (k, v) in pairs {
        req = req.header(*k, *v);
    }
    let res = app.clone().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
    let (status, headers) = (res.status(), res.headers().clone());
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, headers, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}
