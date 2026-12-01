//! # Feature: the trading routes (`/api/trades*`)
//!
//! `GET /api/trades` (my trading page), `POST /api/trades` (send an offer: `{ to, give, take }`, at most 5 ids of
//! 1–40 characters per side), `POST /api/trades/{id}` (`{ action: accept | decline | cancel }`),
//! `GET /api/trades/partners?series=slug`, `GET /api/trades/pending` (navigation badge, 0 while trading is switched
//! off) and `PUT /api/trades/settings` (`{ optIn }`; turning trading off is allowed even while the feature is off).
//! Every route needs a session; all but `pending` and turning off need the `trading` flag, checked first.
//!
//! ## What is tested
//! The trading handlers of src/http.rs: check order, body validation, JSON answers, and a full exchange over HTTP.
//!
//! ## How
//! The real router (`common::api`), the fan of the harness as Alice and a second member, Bob, with his own session
//! cookie. Copies are given in SQL.

mod common;

use axum::http::StatusCode;
use chrono::Duration;
use common::api::{api_setup as setup, call, error, Api, Call};
use serde_json::{json, Value};
use test_support::{create_fan, create_session, now};

struct Two {
    api: Api,
    bob: String,
    bob_cookie: String,
    p: Vec<String>,
}

impl Two {
    async fn as_bob(&self, c: Call) -> (StatusCode, Value) {
        self.api.send(c.header("cookie", self.bob_cookie.clone()), false).await
    }
}

async fn two() -> Two {
    let api = setup().await;
    let bob = create_fan(&api.db.pool, "bob@test.local", "bob").await;
    let token = create_session(&api.db.pool, &bob, now() + Duration::days(1)).await;
    let p: Vec<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Photo" WHERE "isBonus" = false ORDER BY "number""#).fetch_all(&api.db.pool).await.unwrap();
    let t = Two { api, bob, bob_cookie: format!("oc_session={token}"), p };
    for (user, photo, qty) in [(&t.api.user, &t.p[0], 3), (&t.bob, &t.p[1], 2)] {
        t.api.exec(&format!(r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") VALUES ('{user}', '{photo}', {qty}, 'DRAW')"#)).await;
    }
    for c in [t.api.as_user(settings(true)).await, t.as_bob(settings(true)).await] {
        assert_eq!(c, (StatusCode::OK, json!({ "optedIn": true })));
    }
    t
}

fn settings(on: bool) -> Call {
    call("PUT", "/api/trades/settings").json(json!({ "optIn": on }))
}

/// Every trading route answers 401 without a session.
#[tokio::test]
async fn every_trading_route_needs_a_session() {
    let api = setup().await;
    for c in [
        call("GET", "/api/trades"),
        call("POST", "/api/trades").json(json!({ "to": "bob", "give": [], "take": [] })),
        call("POST", "/api/trades/x").json(json!({ "action": "accept" })),
        call("GET", "/api/trades/partners?series=x"),
        call("GET", "/api/trades/pending"),
        settings(true),
    ] {
        let uri = c.uri.clone();
        assert_eq!(api.send(c, false).await.0, StatusCode::UNAUTHORIZED, "{uri}");
    }
}

/// A whole exchange over HTTP: offer (200 `{ id }`), Bob's badge at 1, Bob's page lists it as received, accept
/// (`{ ok: true, completedSeries: 0 }`), then the badge is back to 0 and Alice's history says ACCEPTED.
#[tokio::test]
async fn a_whole_exchange_over_http() {
    let t = two().await;
    let (status, created) = t.api.as_user(call("POST", "/api/trades").json(json!({ "to": "bob", "give": [t.p[0]], "take": [t.p[1]] }))).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    let id = created["id"].as_str().unwrap().to_string();
    assert_eq!(created, json!({ "id": id }));
    assert_eq!(t.as_bob(call("GET", "/api/trades/pending")).await, (StatusCode::OK, json!({ "pending": 1 })));
    let (_, page) = t.as_bob(call("GET", "/api/trades")).await;
    assert_eq!((page["optedIn"].clone(), page["canTrade"].clone()), (json!(true), json!(true)));
    assert_eq!((page["received"][0]["id"].clone(), page["received"][0]["with"].clone()), (json!(id), json!("fan")));
    let (status, accepted) = t.as_bob(call("POST", format!("/api/trades/{id}")).json(json!({ "action": "accept" }))).await;
    assert_eq!((status, accepted), (StatusCode::OK, json!({ "ok": true, "completedSeries": 0 })));
    assert_eq!(t.as_bob(call("GET", "/api/trades/pending")).await.1, json!({ "pending": 0 }));
    assert_eq!(t.api.as_user(call("GET", "/api/trades")).await.1["history"][0]["status"], json!("ACCEPTED"));
}

/// Declining and cancelling answer `{ ok: true }`; answering a closed offer is 404 "This offer is no longer open.";
/// an unknown action is 400 INVALID_BODY.
#[tokio::test]
async fn declining_and_cancelling_answer_ok() {
    let t = two().await;
    let offer = || call("POST", "/api/trades").json(json!({ "to": "bob", "give": [t.p[0]], "take": [t.p[1]] }));
    let id = t.api.as_user(offer()).await.1["id"].as_str().unwrap().to_string();
    assert_eq!(t.as_bob(call("POST", format!("/api/trades/{id}")).json(json!({ "action": "decline" }))).await, (StatusCode::OK, json!({ "ok": true })));
    assert_eq!(
        t.as_bob(call("POST", format!("/api/trades/{id}")).json(json!({ "action": "decline" }))).await,
        (StatusCode::NOT_FOUND, error("NOT_FOUND", "This offer is no longer open."))
    );
    let id = t.api.as_user(offer()).await.1["id"].as_str().unwrap().to_string();
    assert_eq!(t.api.as_user(call("POST", format!("/api/trades/{id}")).json(json!({ "action": "cancel" }))).await.1, json!({ "ok": true }));
    let (status, body) = t.api.as_user(call("POST", format!("/api/trades/{id}")).json(json!({ "action": "steal" }))).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")));
}

/// The offer body: `to` 1–40 characters, `give`/`take` arrays of at most 5 ids of 1–40 characters, else 400
/// INVALID_BODY; an empty side passes the schema and is refused by the service (400 INVALID_INPUT).
#[tokio::test]
async fn the_offer_body_is_validated() {
    let t = two().await;
    let id = t.p[0].clone();
    for bad in [
        json!({ "to": "", "give": [id], "take": [id] }),
        json!({ "to": "x".repeat(41), "give": [id], "take": [id] }),
        json!({ "give": [id], "take": [id] }),
        json!({ "to": "bob", "give": [id, id, id, id, id, id], "take": [id] }),
        json!({ "to": "bob", "give": [""], "take": [id] }),
        json!({ "to": "bob", "give": "x", "take": [id] }),
    ] {
        let (status, body) = t.api.as_user(call("POST", "/api/trades").json(bad.clone())).await;
        assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")), "{bad}");
    }
    assert_eq!(
        t.api.as_user(call("POST", "/api/trades").json(json!({ "to": "bob", "give": [id], "take": [] }))).await,
        (StatusCode::BAD_REQUEST, error("INVALID_INPUT", "A trade needs at least one photo on each side."))
    );
}

/// With the `trading` flag off: the page, offers, answers and partners are 503, the badge is 0, turning trading off
/// still works but turning it on is 503.
#[tokio::test]
async fn the_trading_flag_switches_the_feature_off() {
    let t = two().await;
    t.api.set_flag("trading", false).await;
    let off = (StatusCode::SERVICE_UNAVAILABLE, error("FEATURE_DISABLED", "This feature is temporarily unavailable."));
    assert_eq!(t.api.as_user(call("GET", "/api/trades")).await, off);
    assert_eq!(t.api.as_user(call("POST", "/api/trades").json(json!({}))).await, off);
    assert_eq!(t.api.as_user(call("POST", "/api/trades/x").json(json!({}))).await, off);
    assert_eq!(t.api.as_user(call("GET", "/api/trades/partners?series=x")).await, off);
    assert_eq!(t.api.send(call("GET", "/api/trades"), false).await, off, "the flag is checked before the session");
    assert_eq!(t.as_bob(call("GET", "/api/trades/pending")).await, (StatusCode::OK, json!({ "pending": 0 })));
    assert_eq!(t.api.as_user(settings(false)).await, (StatusCode::OK, json!({ "optedIn": false })));
    assert_eq!(t.api.as_user(settings(true)).await, off);
}

/// Settings body: `optIn` must be a boolean (400 INVALID_BODY).
#[tokio::test]
async fn the_settings_body_is_validated() {
    let api = setup().await;
    let (status, body) = api.as_user(call("PUT", "/api/trades/settings").json(json!({ "optIn": "yes" }))).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")));
}

/// Partners: no `series` (or an empty one) is 400 "Choose a collection."; an unknown one is 404; otherwise
/// `{ mySpareCount, partners }` with Bob listed.
#[tokio::test]
async fn partners_need_a_collection() {
    let t = two().await;
    for uri in ["/api/trades/partners", "/api/trades/partners?series="] {
        assert_eq!(t.api.as_user(call("GET", uri)).await, (StatusCode::BAD_REQUEST, error("INVALID_INPUT", "Choose a collection.")), "{uri}");
    }
    assert_eq!(t.api.as_user(call("GET", "/api/trades/partners?series=nope")).await.0, StatusCode::NOT_FOUND);
    let (status, body) = t.api.as_user(call("GET", format!("/api/trades/partners?series={}", t.api.demo.series_slug))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((body["mySpareCount"].clone(), body["partners"][0]["username"].clone()), (json!(1), json!("bob")));
    assert_eq!(body["partners"][0]["theirSpares"][0]["missingForMe"], json!(true));
    assert_eq!(body["partners"][0]["mySpares"][0]["missingForThem"], json!(true));
}

/// Not opted in: the page still loads (optedIn false) but sending an offer is 403 TRADING_OPT_IN_REQUIRED, in French
/// with the French cookie.
#[tokio::test]
async fn a_member_who_doesnt_trade_gets_a_translated_refusal() {
    let api = setup().await;
    assert_eq!(api.as_user(call("GET", "/api/trades")).await.1["optedIn"], json!(false));
    let (status, body) = api.as_user(call("POST", "/api/trades").json(json!({ "to": "bob", "give": ["a"], "take": ["b"] }))).await;
    assert_eq!((status, body), (StatusCode::FORBIDDEN, error("TRADING_OPT_IN_REQUIRED", "Turn trading on first.")));
    let (_, body) = api
        .send(call("POST", "/api/trades").json(json!({ "to": "bob", "give": ["a"], "take": ["b"] })).header("cookie", format!("{}; oc_locale=fr", api.cookie)), false)
        .await;
    assert_ne!(body["error"]["message"], json!("Turn trading on first."));
    assert_eq!(body["error"]["message"], json!(platform::i18n::t(platform::Locale::FR, "Turn trading on first.")));
}
