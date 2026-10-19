//! # Feature: `PUT /api/me/alerts`, turning spending alert emails on or off
//!
//! Body `{ enabled: boolean }`; answers `{ enabled }`. A session is required.
//!
//! ## What is tested
//! The `set_spend_alerts` handler of src/http.rs.
//!
//! ## How
//! The real router; the member's setting read back in SQL.

mod common;

use axum::http::StatusCode;
use common::api::{api_setup as setup, call};
use serde_json::json;

/// Without a session: 401; a non-boolean: 400 INVALID_BODY; `false` then `true`: answered and stored.
#[tokio::test]
async fn spending_alerts_can_be_turned_off_and_on() {
    let api = setup().await;
    let put = |v| call("PUT", "/api/me/alerts").json(json!({ "enabled": v }));
    assert_eq!(api.send(put(json!(false)), false).await.0, StatusCode::UNAUTHORIZED);
    let (status, body) = api.as_user(put(json!("no"))).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")));
    for on in [false, true] {
        assert_eq!(api.as_user(put(json!(on))).await, (StatusCode::OK, json!({ "enabled": on })));
        let stored: bool = sqlx::query_scalar(r#"SELECT "spendAlertEmails" FROM "User" WHERE "id" = $1"#).bind(&api.user).fetch_one(&api.db.pool).await.unwrap();
        assert_eq!(stored, on);
    }
}
