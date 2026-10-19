//! # Feature: invoice and test-budget routes
//!
//! `GET /api/me/invoices` (my invoices, with `q`, `from`, `to` — a day includes the whole day —, `min`/`max` in euros,
//! `order`, `page`, `pageSize`), `GET /api/me/invoices/{id}` (the printable page, `?download=1` to save it as a file;
//! private, never cached), `GET`/`POST /api/me/test-budget` (my play-money budget; asking answers 201 with the new
//! state), `GET /api/admin/budget-requests?status=` and `POST /api/admin/budget-requests/{id}` (super admin only:
//! anyone else gets 404, as for a route that doesn't exist).
//!
//! ## What is tested
//! The invoice and budget handlers of src/http.rs: sessions, the super admin requirement, query and body validation,
//! headers of the invoice page, JSON answers.
//!
//! ## How
//! The real router; purchases paid through `POST /open`, invoices issued with `issue_invoice` (as `afterPayment`
//! will); `TEST_BUDGET=1` and `SUPER_ADMIN_EMAIL` set on a second platform built on the same database.

mod common;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::api::{api_setup as setup, call, error, Api};
use economy::invoices::issue_invoice;
use economy::{Platform, Settings};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

async fn invoiced(api: &Api, quantity: i32) -> economy::invoices::Invoice {
    let (_, body) = api.as_user(api.open().key().json(json!({ "quantity": quantity }))).await;
    issue_invoice(api.eco.platform(), body["purchaseId"].as_str().unwrap()).await.unwrap().unwrap()
}

/// The same database behind a router with other settings (`TEST_BUDGET`, `SUPER_ADMIN_EMAIL`).
fn router_with(api: &Api, settings: Settings) -> axum::Router {
    let platform = Arc::new(Platform::for_tests(api.db.pool.clone(), settings.with("APP_URL", "https://onlycase.fr")));
    platform::http::with_common_layers(economy::http::router(), platform)
}

async fn send(app: &axum::Router, method: &str, uri: &str, cookie: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri).header("host", "localhost:4001").header("cookie", cookie);
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let res = app.clone().oneshot(req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

/// Every route answers 401 without a session.
#[tokio::test]
async fn every_billing_route_needs_a_session() {
    let api = setup().await;
    for c in [
        call("GET", "/api/me/invoices"),
        call("GET", "/api/me/invoices/x"),
        call("GET", "/api/me/test-budget"),
        call("POST", "/api/me/test-budget").json(json!({ "amountCents": 100, "justification": "x" })),
        call("GET", "/api/admin/budget-requests"),
        call("POST", "/api/admin/budget-requests/x").json(json!({ "action": "approve" })),
    ] {
        let uri = c.uri.clone();
        assert_eq!(api.send(c, false).await.0, StatusCode::UNAUTHORIZED, "{uri}");
    }
}

/// The list answers `{ invoices: [{ id, number, issuedAt, totalCents, currency, description }], total, page, pageSize }`
/// and filters by text, amount in euros (rounded to the cent), order and pages.
#[tokio::test]
async fn my_invoices_can_be_listed_and_searched() {
    let api = setup().await;
    let a = invoiced(&api, 1).await;
    let b = invoiced(&api, 10).await;
    let (status, page) = api.as_user(call("GET", "/api/me/invoices")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((page["total"].clone(), page["page"].clone(), page["pageSize"].clone()), (json!(2), json!(1), json!(10)));
    let first = &page["invoices"][0];
    assert_eq!(first["number"], json!(b.number));
    assert_eq!(first.as_object().unwrap().keys().cloned().collect::<Vec<_>>(), vec!["currency", "description", "id", "issuedAt", "number", "totalCents"]);
    let numbers = |v: &Value| v["invoices"].as_array().unwrap().iter().map(|i| i["number"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(numbers(&api.as_user(call("GET", "/api/me/invoices?order=asc&pageSize=5")).await.1), vec![a.number.clone(), b.number.clone()]);
    assert_eq!(numbers(&api.as_user(call("GET", "/api/me/invoices?min=26.9")).await.1), vec![b.number.clone()]);
    assert_eq!(numbers(&api.as_user(call("GET", "/api/me/invoices?max=2.994")).await.1), vec![a.number.clone()]);
    assert_eq!(numbers(&api.as_user(call("GET", format!("/api/me/invoices?q={}", a.number.to_lowercase()))).await.1), vec![a.number.clone()]);
    let today = a.issued_at.date().format("%Y-%m-%d").to_string();
    assert_eq!(api.as_user(call("GET", format!("/api/me/invoices?to={today}"))).await.1["total"], json!(2), "a day includes the whole day");
    assert_eq!(api.as_user(call("GET", "/api/me/invoices?q=&min=&page=")).await.1["total"], json!(2), "empty parameters are ignored");
}

/// Query validation: negative or non-numeric amounts, pageSize outside 5–100, a bad order or date: 400 INVALID_BODY.
#[tokio::test]
async fn the_invoice_query_is_validated() {
    let api = setup().await;
    for q in ["min=-1", "max=abc", "pageSize=4", "pageSize=101", "page=0", "order=up", "from=yesterday", "page=1.5"] {
        let (status, body) = api.as_user(call("GET", format!("/api/me/invoices?{q}"))).await;
        assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")), "{q}");
    }
}

/// The invoice page: HTML, private and never cached, `inline` or `attachment` (with `?download=1`) named after its
/// number, in the reader's language; another member's invoice or an unknown one is 404.
#[tokio::test]
async fn the_invoice_page_is_served_privately_in_the_readers_language() {
    let api = setup().await;
    let inv = invoiced(&api, 1).await;
    let get = |uri: String, cookie: String| {
        let app = api.app.clone();
        async move {
            let req = Request::builder().uri(uri).header("host", "localhost:4001").header("cookie", cookie).body(Body::empty()).unwrap();
            let res = app.oneshot(req).await.unwrap();
            let headers = res.headers().clone();
            let status = res.status();
            let body = String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
            (status, headers, body)
        }
    };
    let (status, headers, body) = get(format!("/api/me/invoices/{}", inv.id), api.cookie.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers["content-type"], "text/html; charset=utf-8");
    assert_eq!(headers["content-disposition"], format!("inline; filename=\"invoice-{}.html\"", inv.number).as_str());
    assert_eq!((headers["cache-control"].to_str().unwrap(), headers["x-content-type-options"].to_str().unwrap()), ("private, no-store", "nosniff"));
    assert!(body.contains("Total incl. VAT") && body.contains(&inv.number));
    let (_, headers, body) = get(format!("/api/me/invoices/{}?download=1", inv.id), format!("{}; oc_locale=fr", api.cookie)).await;
    assert!(headers["content-disposition"].to_str().unwrap().starts_with("attachment;"));
    assert!(body.contains("Total TTC") && body.contains("<html lang=\"fr\">"));

    let other = test_support::create_fan(&api.db.pool, "o@test.local", "o").await;
    let token = test_support::create_session(&api.db.pool, &other, test_support::now() + chrono::Duration::days(1)).await;
    assert_eq!(get(format!("/api/me/invoices/{}", inv.id), format!("oc_session={token}")).await.0, StatusCode::NOT_FOUND);
    assert_eq!(get("/api/me/invoices/nope".into(), api.cookie.clone()).await.0, StatusCode::NOT_FOUND);
}

/// Without TEST_BUDGET: `{ enabled: false }` and asking is 404. With it: asking answers 201 with the new state, a
/// second request is 409 BUDGET_REQUEST_PENDING, and the body is validated (`amountCents` integer, `justification`
/// string).
#[tokio::test]
async fn my_test_budget_can_be_read_and_requested() {
    let api = setup().await;
    assert_eq!(api.as_user(call("GET", "/api/me/test-budget")).await, (StatusCode::OK, json!({ "enabled": false })));
    let ask = json!({ "amountCents": 5000, "justification": "Testing the pity on golden hour" });
    assert_eq!(api.as_user(call("POST", "/api/me/test-budget").json(ask.clone())).await, (StatusCode::NOT_FOUND, error("NOT_FOUND", "NOT_FOUND")));

    let app = router_with(&api, Settings::development().with("TEST_BUDGET", "1"));
    let (status, state) = send(&app, "POST", "/api/me/test-budget", &api.cookie, Some(ask.clone())).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!((state["enabled"].clone(), state["balanceCents"].clone(), state["requests"][0]["status"].clone()), (json!(true), json!(0), json!("PENDING")));
    assert_eq!(state["requests"][0]["amountCents"], json!(5000));
    let (status, body) = send(&app, "POST", "/api/me/test-budget", &api.cookie, Some(ask)).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::CONFLICT, json!("BUDGET_REQUEST_PENDING")));
    for bad in [json!({ "amountCents": 10.5, "justification": "long enough text" }), json!({ "amountCents": 1000 }), json!({ "amountCents": "1000", "justification": "long enough text" })] {
        let (status, body) = send(&app, "POST", "/api/me/test-budget", &api.cookie, Some(bad.clone())).await;
        assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")), "{bad}");
    }
    assert_eq!(send(&app, "GET", "/api/me/test-budget", &api.cookie, None).await.1["requests"].as_array().unwrap().len(), 1);
}

/// The admin routes are the super admin's only: an ADMIN without being SUPER_ADMIN_EMAIL gets 404. The super admin
/// lists by status (PENDING when missing or unknown), approves (`{ balanceCents }`), and the note is validated
/// (string of at most 300 characters, or null).
#[tokio::test]
async fn budget_requests_are_decided_by_the_super_admin_only() {
    let api = setup().await;
    let settings = Settings::development().with("TEST_BUDGET", "1").with("SUPER_ADMIN_EMAIL", "boss@test.local");
    let app = router_with(&api, settings);
    send(&app, "POST", "/api/me/test-budget", &api.cookie, Some(json!({ "amountCents": 5000, "justification": "Testing the pity on golden hour" }))).await;
    let id: String = sqlx::query_scalar(r#"SELECT "id" FROM "BudgetRequest""#).fetch_one(&api.db.pool).await.unwrap();

    api.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, api.user)).await;
    assert_eq!(send(&app, "GET", "/api/admin/budget-requests", &api.cookie, None).await.0, StatusCode::NOT_FOUND);

    let boss = test_support::create_fan(&api.db.pool, "boss@test.local", "boss").await;
    let token = test_support::create_session(&api.db.pool, &boss, test_support::now() + chrono::Duration::days(1)).await;
    let boss_cookie = format!("oc_session={token}");
    for uri in ["/api/admin/budget-requests", "/api/admin/budget-requests?status=nonsense", "/api/admin/budget-requests?status=PENDING"] {
        let (status, body) = send(&app, "GET", uri, &boss_cookie, None).await;
        assert_eq!((status, body["requests"][0]["id"].clone()), (StatusCode::OK, json!(id)), "{uri}");
        assert_eq!(body["requests"][0]["user"]["username"], json!("fan"));
    }
    assert_eq!(send(&app, "GET", "/api/admin/budget-requests?status=APPROVED", &boss_cookie, None).await.1, json!({ "requests": [] }));

    let decide_uri = format!("/api/admin/budget-requests/{id}");
    let decide = |body: Value| send(&app, "POST", &decide_uri, &boss_cookie, Some(body));
    for bad in [json!({ "action": "maybe" }), json!({ "action": "approve", "note": 3 }), json!({ "action": "approve", "note": "n".repeat(301) })] {
        let (status, body) = decide(bad.clone()).await;
        assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")), "{bad}");
    }
    assert_eq!(decide(json!({ "action": "approve", "note": null })).await, (StatusCode::OK, json!({ "balanceCents": 5000 })));
    assert_eq!(decide(json!({ "action": "reject" })).await, (StatusCode::CONFLICT, error("BUDGET_REQUEST_DECIDED", "This request has already been decided.")));
}
