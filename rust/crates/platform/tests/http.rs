//! # Feature: what every API route does around its handler
//!
//! Like `handle()` in `src/server/http.ts`:
//! - an expected refusal becomes `{ error: { code, message } }` with its status, the message **translated** into the
//!   request's language (`oc_locale` cookie) with its placeholders filled; an invalid body becomes 400 `INVALID_BODY`
//!   with its issues (messages translated too); anything unexpected becomes 500 `{ error: { code: "INTERNAL" } }`;
//! - a state-changing request (not GET/HEAD/OPTIONS) whose `Origin` is neither the request's `Host` nor `APP_URL`'s host
//!   is refused with 403 `FORBIDDEN_ORIGIN` (no `Origin`: accepted; an origin that does not parse counts as "");
//! - a body is read like `await req.json()`: not JSON is an uncaught exception, so 500.
//!
//! ## What is tested
//! `IntoResponse for Error`, `localize`, `same_origin`, `assert_same_origin`, `url_host`, `with_common_layers`,
//! `json_body`, `as_int`, `cookie_header`, `header` (src/http.rs).
//!
//! ## How
//! A small router whose handlers return each kind of error, called through the common layers; `url_host` compared with
//! `new URL(…).host` (golden vectors).

mod common;

use std::sync::Arc;

use axum::body::Bytes;
use axum::http::{HeaderValue, Method, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::Router;
use common::{golden, headers, send};
use platform::http::{as_int, assert_same_origin, cookie_header, header, json_body, url_host, with_common_layers};
use platform::{vars, AppState, Error, ErrorCode, Platform, Settings};
use serde_json::json;

async fn app(settings: Settings) -> (test_support::TestDb, Router) {
    let db = test_support::TestDb::new().await;
    let state: AppState = Arc::new(Platform::for_tests(db.pool.clone(), settings));
    let router = Router::new()
        .route("/app", post(|| async { Err::<(), _>(Error::with_vars(ErrorCode::PURCHASE_NOT_PAID, "Purchase is {status}", vars! { "status" => "FAILED" })) }))
        .route("/code", get(|| async { Err::<(), _>(Error::app(ErrorCode::NOT_FOUND)) }))
        .route("/untranslated", get(|| async { Err::<(), _>(Error::msg(ErrorCode::INVALID_INPUT, "No French for {x}")) }))
        .route("/invalid", post(|| async { Err::<(), _>(Error::invalid(&["adult"], "You must be 18 or older.")) }))
        .route("/internal", get(|| async { Err::<(), _>(Error::internal("boom")) }))
        .route("/db", get(|| async { Err::<(), _>(Error::from(sqlx::Error::RowNotFound)) }))
        .route("/ok", post(|| async { "done" }).get(|| async { "done" }))
        .route(
            "/cookie-error",
            get(|| async {
                let mut res = Error::app(ErrorCode::UNAUTHENTICATED).into_response();
                res.headers_mut().insert("set-cookie", HeaderValue::from_static("oc_session=; Max-Age=0"));
                res
            }),
        )
        .route("/body", post(|body: Bytes| async move { json_body(&body).map(|v| v.to_string()) }));
    (db, with_common_layers(router, state))
}

/// An app error keeps its status and code; its message is in English without `oc_locale` and in French with
/// `oc_locale=fr`, placeholders filled after translation.
#[tokio::test]
async fn errors_are_translated_into_the_request_language() {
    let (_db, app) = app(Settings::development()).await;
    let (s, _, body) = send(&app, "POST", "/app", &[]).await;
    assert_eq!((s, body), (StatusCode::CONFLICT, json!({ "error": { "code": "PURCHASE_NOT_PAID", "message": "Purchase is FAILED" } })));
    let (_, _, body) = send(&app, "POST", "/app", &[("cookie", "theme=dark; oc_locale=fr")]).await;
    assert_eq!(body["error"]["message"], "L'achat est « FAILED »");
    let (s, _, body) = send(&app, "GET", "/code", &[("cookie", "oc_locale=fr")]).await;
    assert_eq!((s, body["error"]["message"].clone()), (StatusCode::NOT_FOUND, json!("Introuvable.")));
    let (_, _, body) = send(&app, "GET", "/untranslated", &[("cookie", "oc_locale=fr")]).await;
    assert_eq!(body["error"]["message"], "No French for {x}");
}

/// An invalid body is 400 INVALID_BODY with its issues, messages translated; no `message` field.
#[tokio::test]
async fn invalid_bodies_list_their_issues() {
    let (_db, app) = app(Settings::development()).await;
    let (s, _, body) = send(&app, "POST", "/invalid", &[]).await;
    assert_eq!((s, body), (StatusCode::BAD_REQUEST, json!({ "error": { "code": "INVALID_BODY", "issues": [{ "path": ["adult"], "message": "You must be 18 or older." }] } })));
    let (_, _, body) = send(&app, "POST", "/invalid", &[("cookie", "oc_locale=fr")]).await;
    assert_eq!(body["error"]["issues"][0]["message"], "Vous devez avoir 18 ans ou plus.");
}

/// Internal and database errors are a bare 500 INTERNAL, whatever the language.
#[tokio::test]
async fn unexpected_errors_are_a_bare_500() {
    let (_db, app) = app(Settings::development()).await;
    for uri in ["/internal", "/db"] {
        let (s, _, body) = send(&app, "GET", uri, &[("cookie", "oc_locale=fr")]).await;
        assert_eq!((s, body), (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": { "code": "INTERNAL" } })));
    }
}

/// Translating an error keeps the other headers of the response (a cookie being cleared, for instance).
#[tokio::test]
async fn translation_keeps_the_other_headers() {
    let (_db, app) = app(Settings::development()).await;
    let (s, h, body) = send(&app, "GET", "/cookie-error", &[("cookie", "oc_locale=fr")]).await;
    assert_eq!((s, body["error"]["message"].clone()), (StatusCode::UNAUTHORIZED, json!("Connectez-vous pour continuer.")));
    assert_eq!(h.get("set-cookie").unwrap(), "oc_session=; Max-Age=0");
    assert_eq!(h.get("content-type").unwrap(), "application/json");
}

/// A foreign origin is refused (403, translated), the request's host or APP_URL's host (default port omitted) is
/// accepted, no origin is accepted, and reads are never checked.
#[tokio::test]
async fn state_changing_requests_from_other_sites_are_refused() {
    let (_db, app) = app(Settings::development().with("APP_URL", "https://onlycase.fr")).await;
    let post = |origin: Option<&'static str>| {
        let app = app.clone();
        async move {
            let mut h = vec![("host", "localhost:4001")];
            if let Some(o) = origin {
                h.push(("origin", o));
            }
            send(&app, "POST", "/ok", &h).await.0
        }
    };
    assert_eq!(post(Some("https://evil.example")).await, StatusCode::FORBIDDEN);
    assert_eq!(post(Some("null")).await, StatusCode::FORBIDDEN);
    assert_eq!(post(Some("https://onlycase.fr")).await, StatusCode::OK);
    assert_eq!(post(Some("https://onlycase.fr:443")).await, StatusCode::OK);
    assert_eq!(post(Some("http://localhost:4001")).await, StatusCode::OK);
    assert_eq!(post(None).await, StatusCode::OK);
    assert_eq!(post(Some("")).await, StatusCode::OK);
    let (s, _, body) = send(&app, "GET", "/ok", &[("origin", "https://evil.example")]).await;
    assert_eq!((s, body), (StatusCode::OK, serde_json::Value::Null));
    let (_, _, body) = send(&app, "POST", "/ok", &[("origin", "https://evil.example"), ("cookie", "oc_locale=fr")]).await;
    assert_eq!(body, json!({ "error": { "code": "FORBIDDEN_ORIGIN", "message": "Origine non autorisée." } }));
}

/// The check itself, for every method: GET, HEAD and OPTIONS are never checked; an `APP_URL` that `new URL` rejects
/// is a 500 once an origin is present, as in Node.
#[test]
fn the_origin_check_follows_node() {
    let h = |o: &str| headers(&[("host", "a.test"), ("origin", o)]);
    for m in [Method::GET, Method::HEAD, Method::OPTIONS] {
        assert!(assert_same_origin(&m, &h("https://evil.example"), None).is_ok());
    }
    for m in [Method::POST, Method::PUT, Method::PATCH, Method::DELETE] {
        assert_eq!(assert_same_origin(&m, &h("https://evil.example"), None).unwrap_err().code(), Some(ErrorCode::FORBIDDEN_ORIGIN));
        assert!(assert_same_origin(&m, &h("http://a.test"), None).is_ok());
    }
    let bad_app_url = assert_same_origin(&Method::POST, &h("https://evil.example"), Some("not a url")).unwrap_err();
    assert_eq!(bad_app_url.code(), None);
    assert!(assert_same_origin(&Method::POST, &headers(&[("host", "a.test")]), Some("not a url")).is_ok());
    assert_eq!(assert_same_origin(&Method::POST, &h("https://evil.example"), Some("")).unwrap_err().code(), Some(ErrorCode::FORBIDDEN_ORIGIN));
    // A request without Host and an origin that does not parse: "" is not an allowed host.
    assert!(assert_same_origin(&Method::POST, &headers(&[("origin", "nope")]), None).is_err());
}

/// `new URL(…).host` on 12 inputs: default ports dropped, lowercased, IPv6, credentials ignored, "" without host,
/// `None` where it throws.
#[test]
fn url_host_matches_new_url() {
    for v in golden()["hosts"].as_array().unwrap() {
        assert_eq!(url_host(v["url"].as_str().unwrap()).as_deref(), v["host"].as_str(), "{v}");
    }
}

/// A JSON body is parsed; anything else is a 500 like `await req.json()` throwing.
#[tokio::test]
async fn bodies_must_be_json() {
    let (_db, app) = app(Settings::development()).await;
    let req = |body: &'static str| {
        axum::http::Request::builder().method("POST").uri("/body").body(axum::body::Body::from(body)).unwrap()
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let res = app.clone().oneshot(req("{\"a\":1}")).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.into_body().collect().await.unwrap().to_bytes(), "{\"a\":1}");
    for bad in ["", "{nope", "undefined"] {
        let res = app.clone().oneshot(req(bad)).await.unwrap();
        assert_eq!(res.status(), StatusCode::INTERNAL_SERVER_ERROR, "{bad:?}");
    }
    assert!(json_body(&Bytes::from_static(b"null")).unwrap().is_null());
}

/// `z.int()` accepts 2 and 2.0, not 2.5, strings or numbers beyond 2^53.
#[test]
fn integers_are_recognised_like_zod() {
    assert_eq!(as_int(&json!(2)), Some(2));
    assert_eq!(as_int(&json!(2.0)), Some(2));
    assert_eq!(as_int(&json!(-3)), Some(-3));
    assert_eq!(as_int(&json!(2.5)), None);
    assert_eq!(as_int(&json!("2")), None);
    assert_eq!(as_int(&json!(9_007_199_254_740_993.0_f64 * 2.0)), None);
}

/// Headers are read like `Headers.get`: surrounding HTTP whitespace removed; several `Cookie` headers are joined with
/// "; " as Node does.
#[test]
fn headers_are_read_like_node() {
    let h = headers(&[("x-test", "  value \t"), ("cookie", " a=1 "), ("cookie", "b=2")]);
    assert_eq!(header(&h, "x-test").as_deref(), Some("value"));
    assert_eq!(header(&h, "missing"), None);
    assert_eq!(cookie_header(&h).as_deref(), Some("a=1 ; b=2"));
    assert_eq!(cookie_header(&headers(&[])), None);
}
