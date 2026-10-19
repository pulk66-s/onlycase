//! # Feature: `POST /api/decraft`, decrafting over HTTP
//!
//! Body `{ "items": [{ "photoId": string (1-40), "count": integer (1-200) }] }` with 1 to 200 entries (the zod schema
//! of the Next route). The answer gives the shards gained, the new balance per collection and the copies left per
//! photo.
//!
//! ## What is tested
//! The `decraft` handler and its body validation (src/routes.rs).
//!
//! ## How
//! 3 copies of a Rare photo (10 shards each) are written in SQL, then invalid bodies, a valid decraft and a decraft of
//! the last copy are sent.

mod common;

use axum::http::StatusCode;
use common::api::{api_setup as setup, call, error};
use serde_json::json;

/// Invalid bodies are 400 INVALID_BODY; decrafting 2 of 3 Rare copies gives exactly
/// `{ gained: 20, balances: { series: 20 }, quantities: { photo: 1 } }`; the last copy is then refused (409).
#[tokio::test]
async fn decrafting_validates_its_body_and_returns_balances_and_quantities() {
    let api = setup().await;
    let photo: String = sqlx::query_scalar(r#"SELECT "id" FROM "Photo" WHERE "rarity" = 'RARE' ORDER BY "number" LIMIT 1"#).fetch_one(&api.db.pool).await.unwrap();
    api.exec(&format!(r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") VALUES ('{}', '{photo}', 3, 'DRAW')"#, api.user)).await;
    for bad in [json!({ "items": [] }), json!({ "items": [{ "photoId": photo, "count": 0 }] }), json!({ "items": [{ "photoId": "", "count": 1 }] }), json!({})] {
        let (status, body) = api.as_user(call("POST", "/api/decraft").json(bad)).await;
        assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")));
    }
    let (status, body) = api.as_user(call("POST", "/api/decraft").json(json!({ "items": [{ "photoId": photo, "count": 2 }] }))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, json!({ "gained": 20, "balances": { api.demo.series_id.clone(): 20 }, "quantities": { photo.clone(): 1 } }));
    let (status, body) = api.as_user(call("POST", "/api/decraft").json(json!({ "items": [{ "photoId": photo, "count": 1 }] }))).await;
    assert_eq!((status, body), (StatusCode::CONFLICT, error("NOT_DECRAFTABLE", "You can only decraft your spare copies.")));
}
