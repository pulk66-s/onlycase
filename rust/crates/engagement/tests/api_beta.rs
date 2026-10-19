//! # Feature: the beta space routes
//!
//! `GET /api/beta/quests` and `POST /api/beta/quests/claim` (betaScore and quests flags, except for admins; 60 claims a
//! minute; the body is one of `{ period, key }`, `{ tree }`, `{ all: true }`, the first that matches), `GET /api/beta/score`
//! (betaScore flag except for admins), `POST /api/feedback` (feedback flag, 20 an hour, `{ kind, message, page? }`, the
//! browser recorded) and `GET /api/feedback`, and the admin routes `GET /api/admin/feedback?status=`,
//! `POST /api/admin/feedback/{id}` and `/points`, `GET /api/admin/beta-score` and `/{id}` (404 for anyone else).
//!
//! ## What is tested
//! The beta handlers of src/http.rs.
//!
//! ## How
//! Requests through the whole router; features switched off in SQL to check who still gets in.

mod common;

use axum::http::StatusCode;
use common::{err_code, setup};
use serde_json::json;

/// Quests and score: the flags apply to members, not to admins; the claim body variants and an invalid body.
#[tokio::test]
async fn quests_and_score_routes() {
    let ctx = setup().await;
    ctx.only_flags(&["betaScore", "quests"]).await;
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, board, _) = ctx.call("GET", "/api/beta/quests", Some(&fan), None, &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((board["points"].clone(), board["level"]["title"].clone(), board["daily"]["quests"][0]["key"].clone()), (json!(0), json!("Newcomer"), json!("visit")));
    let claim = |b: serde_json::Value| ctx.call("POST", "/api/beta/quests/claim", Some(&fan), Some(b), &[]);
    assert_eq!(claim(json!({ "period": "daily", "key": "visit" })).await.1, json!({ "points": 1 }));
    assert_eq!(claim(json!({ "period": "daily", "key": "bad key", "tree": "first_case" })).await.1["error"]["code"], json!("QUEST_NOT_DONE"));
    // The only other daily quest is the sweep, done now that "visit" is claimed.
    assert_eq!(claim(json!({ "all": true })).await.1, json!({ "points": 3 }));
    assert_eq!(claim(json!({ "all": true })).await.1, json!({ "points": 0 }));
    for bad in [json!({ "all": false }), json!({ "period": "monthly", "key": "visit" }), json!({}), json!({ "tree": "x".repeat(33) })] {
        let (status, body, _) = claim(bad).await;
        assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    }
    let (status, score, _) = ctx.call("GET", "/api/beta/score", Some(&fan), None, &[]).await;
    assert_eq!((status, score["me"].clone()), (StatusCode::OK, json!({ "points": 4, "rank": 1 })));

    ctx.set_flag("quests", false).await;
    assert_eq!(ctx.call("GET", "/api/beta/quests", Some(&fan), None, &[]).await.0, StatusCode::SERVICE_UNAVAILABLE);
    ctx.set_flag("betaScore", false).await;
    assert_eq!(ctx.call("GET", "/api/beta/score", Some(&fan), None, &[]).await.0, StatusCode::SERVICE_UNAVAILABLE);
    let admin = ctx.cookie(&ctx.admin("admin@test.local", "admin").await).await;
    assert_eq!(ctx.call("GET", "/api/beta/quests", Some(&admin), None, &[]).await.0, StatusCode::OK);
    assert_eq!(ctx.call("GET", "/api/beta/score", Some(&admin), None, &[]).await.0, StatusCode::OK);
    assert_eq!(ctx.call("GET", "/api/beta/quests", None, None, &[]).await.0, StatusCode::UNAUTHORIZED);
}

/// Feedback: sent with the browser, listed for the member, handled and rated by an admin; the admin list defaults to
/// OPEN and refuses an unknown status; members get 404 on admin routes.
#[tokio::test]
async fn feedback_routes() {
    let ctx = setup().await;
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, body, _) = ctx.call("POST", "/api/feedback", Some(&fan), Some(json!({ "kind": "BUG", "message": "It breaks", "page": "home" })), &[("user-agent", "Firefox")]).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "ok": true })));
    let (status, body, _) = ctx.call("POST", "/api/feedback", Some(&fan), Some(json!({ "kind": "PRAISE", "message": "Nice" })), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    let (_, mine, _) = ctx.call("GET", "/api/feedback", Some(&fan), None, &[]).await;
    assert_eq!((mine["feedback"][0]["message"].clone(), mine["feedback"][0]["points"].clone()), (json!("It breaks"), json!(0)));

    let admin = ctx.cookie(&ctx.admin("admin@test.local", "admin").await).await;
    let (_, list, _) = ctx.call("GET", "/api/admin/feedback", Some(&admin), None, &[]).await;
    let f = &list["feedback"][0];
    assert_eq!((f["userAgent"].clone(), f["page"].clone(), f["from"].clone()), (json!("Firefox"), json!("home"), json!("fan")));
    let id = f["id"].as_str().unwrap().to_string();
    let (status, body, _) = ctx.call("GET", "/api/admin/feedback?status=DONE", Some(&admin), None, &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    let (status, _, _) = ctx.call("GET", "/api/admin/feedback?status=", Some(&admin), None, &[]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, body, _) = ctx.call("POST", &format!("/api/admin/feedback/{id}/points"), Some(&admin), Some(json!({ "points": -1 })), &[]).await;
    assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    assert_eq!(ctx.call("POST", &format!("/api/admin/feedback/{id}/points"), Some(&admin), Some(json!({ "points": 15 })), &[]).await.1, json!({ "ok": true }));
    let (_, resolved, _) = ctx.call("GET", "/api/admin/feedback?status=RESOLVED", Some(&admin), None, &[]).await;
    assert_eq!(resolved["feedback"][0]["points"], json!(15));
    let (_, members, _) = ctx.call("GET", "/api/admin/beta-score", Some(&admin), None, &[]).await;
    assert_eq!(members["members"][0]["username"], json!("fan"));
    let (_, detail, _) = ctx.call("GET", &format!("/api/admin/beta-score/{}", ctx.fan), Some(&admin), None, &[]).await;
    assert_eq!(detail["entries"][0]["feedback"]["ratedBy"], json!("admin"));
    // Reopening forgets who handled it (the points stay).
    assert_eq!(ctx.call("POST", &format!("/api/admin/feedback/{id}"), Some(&admin), Some(json!({ "status": "OPEN" })), &[]).await.1, json!({ "ok": true }));
    let (_, detail, _) = ctx.call("GET", &format!("/api/admin/beta-score/{}", ctx.fan), Some(&admin), None, &[]).await;
    assert_eq!((detail["entries"][0]["points"].clone(), detail["entries"][0]["feedback"]["ratedBy"].clone()), (json!(15), serde_json::Value::Null));

    for (method, uri) in [("GET", "/api/admin/feedback"), ("GET", "/api/admin/beta-score"), ("POST", "/api/admin/feedback/x")] {
        let (status, body, _) = ctx.call(method, uri, Some(&fan), Some(json!({ "status": "OPEN" })), &[]).await;
        assert_eq!((status, err_code(&body)), (StatusCode::NOT_FOUND, "NOT_FOUND"), "{uri}");
    }
    ctx.set_flag("feedback", false).await;
    assert_eq!(ctx.call("POST", "/api/feedback", None, Some(json!({})), &[]).await.0, StatusCode::SERVICE_UNAVAILABLE);
}

/// Error messages are translated into the member's language (`oc_locale=fr`).
#[tokio::test]
async fn errors_are_translated() {
    let ctx = setup().await;
    let fan = format!("{}; oc_locale=fr", ctx.cookie(&ctx.fan).await);
    let (_, body, _) = ctx.call("POST", "/api/feedback", Some(&fan), Some(json!({ "kind": "BUG", "message": "  " })), &[]).await;
    assert_eq!(body["error"]["code"], json!("INVALID_INPUT"));
    assert_ne!(body["error"]["message"], json!("Describe the problem or the idea."));
}
