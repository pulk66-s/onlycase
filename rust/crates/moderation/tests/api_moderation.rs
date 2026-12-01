//! # Feature: the moderation routes, over HTTP
//!
//! Same paths, bodies and answers as the Next.js routes: the report queue (`?view=done` for the handled ones), the
//! decision on a photo, restoring a photo (optional body: anything that is not JSON counts as `{}`), actions on a
//! collection and on an account, the user search, the journal, the dashboard, the overview of the panel, the flags
//! admin, and a member's report of a photo. Bodies are validated like their zod schemas (400 INVALID_BODY; a body
//! that is not JSON is a 500, as in Node), domain refusals keep their code and message, translated with the
//! `oc_locale` cookie.
//!
//! ## What is tested
//! Every handler of src/http.rs except the broadcast ones (see `api_broadcasts.rs`).
//!
//! ## How
//! Requests through the whole router with the admin's (or a fan's) session; database state read back in SQL.

mod common;

use axum::http::StatusCode;
use common::{count, send, send_with, set, setup, setup_with};
use platform::Settings;
use serde_json::{json, Value};

fn code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or("")
}

/// The open queue, then after a decision the done view; any other `view` is the open queue.
#[tokio::test]
async fn the_report_queue_and_a_decision() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    let fan = ctx.session_for(&ctx.fans[0]).await;
    let (status, body, _) = send(&ctx.p, "POST", &format!("/api/photos/{}/report", ctx.photo), Some(&fan), Some(r#"{"reason":"COPYRIGHT"}"#)).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "hidden": false })));

    let (status, queue, _) = send(&ctx.p, "GET", "/api/admin/reports", Some(&admin), None).await;
    assert_eq!(status, StatusCode::OK);
    let item = &queue["items"][0];
    assert_eq!(item["photo"]["id"], json!(ctx.photo));
    for k in ["photo", "series", "creator", "urgent", "lastReportAt", "reports"] {
        assert!(item.get(k).is_some(), "{k}");
    }
    assert_eq!(item["reports"][0]["reporter"], "fan0");
    assert_eq!(item["creator"]["displayName"], "[Bot] Luna Rivera");
    assert_eq!(send(&ctx.p, "GET", "/api/admin/reports?view=whatever", Some(&admin), None).await.1, queue);

    let uri = format!("/api/admin/reports/{}", ctx.photo);
    let (status, body, _) = send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"decision":"remove","note":"stolen","facts":"Stolen picture."}"#)).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "ok": true })));
    assert!(ctx.is_hidden(&ctx.photo).await);
    assert_eq!(send(&ctx.p, "GET", "/api/admin/reports", Some(&admin), None).await.1, json!({ "items": [] }));
    let (_, done, _) = send(&ctx.p, "GET", "/api/admin/reports?view=done", Some(&admin), None).await;
    assert_eq!(done["items"][0]["reports"][0]["status"], "ACTIONED");

    // Already handled: 404 with the message, in French with the locale cookie.
    let (status, body, _) = send_with(&ctx.p, "POST", &uri, &format!("oc_session={admin}; oc_locale=fr"), Some(r#"{"decision":"dismiss"}"#)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["message"], "Ces signalements ont déjà été traités.");
}

/// The decision body: decision in the enum, note a string of at most 300 or null; a body that is not JSON is a 500.
#[tokio::test]
async fn the_decision_body_is_validated() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    let uri = format!("/api/admin/reports/{}", ctx.photo);
    for bad in [r#"{"decision":"burn"}"#, r#"{}"#, r#"{"decision":"remove","note":5}"#, &format!(r#"{{"decision":"remove","note":"{}"}}"#, "n".repeat(301)), "[]"] {
        let (status, body, _) = send(&ctx.p, "POST", &uri, Some(&admin), Some(bad)).await;
        assert_eq!((status, code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"), "{bad}");
    }
    let (status, body, _) = send(&ctx.p, "POST", &uri, Some(&admin), Some("not json")).await;
    assert_eq!((status, body), (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": { "code": "INTERNAL" } })));
    // A valid body without open reports: 404.
    let (status, _, _) = send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"decision":"remove","note":null}"#)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

/// DELETE /api/admin/photos/{id}: no body, an empty body or a non-JSON body all mean no note; a note too long is 400;
/// a photo that is not hidden is 404.
#[tokio::test]
async fn restoring_a_photo_takes_an_optional_body() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    let uri = format!("/api/admin/photos/{}", ctx.photo);
    assert_eq!(send(&ctx.p, "DELETE", &uri, Some(&admin), None).await.0, StatusCode::NOT_FOUND);
    for body in [None, Some("not json"), Some(r#"{"note":"ok"}"#)] {
        set(ctx.pool(), r#"UPDATE "Photo" SET "hiddenAt" = now()"#).await;
        let (status, b, _) = send(&ctx.p, "DELETE", &uri, Some(&admin), body).await;
        assert_eq!((status, b), (StatusCode::OK, json!({ "ok": true })), "{body:?}");
        assert!(!ctx.is_hidden(&ctx.photo).await);
    }
    set(ctx.pool(), r#"UPDATE "Photo" SET "hiddenAt" = now()"#).await;
    let (status, b, _) = send(&ctx.p, "DELETE", &uri, Some(&admin), Some(&format!(r#"{{"note":"{}"}}"#, "n".repeat(301)))).await;
    assert_eq!((status, code(&b)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    assert_eq!(send(&ctx.p, "DELETE", &uri, Some(&admin), Some("null")).await.0, StatusCode::BAD_REQUEST);
}

/// POST /api/admin/series/{id}: suspend, restore, approve (from review), reject (reason required); bad action 400.
#[tokio::test]
async fn actions_on_a_collection() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    let uri = format!("/api/admin/series/{}", ctx.demo.series_id);
    let post = |body: &'static str| {
        let (p, uri, admin) = (ctx.p.clone(), uri.clone(), admin.clone());
        async move { send(&p, "POST", &uri, Some(&admin), Some(body)).await }
    };
    assert_eq!(code(&post(r#"{"action":"delete"}"#).await.1), "INVALID_BODY");
    assert_eq!(post(r#"{"action":"suspend"}"#).await.1, json!({ "ok": true }));
    assert_eq!(ctx.series_status().await, "SUSPENDED");
    assert_eq!(post(r#"{"action":"restore","note":"fine"}"#).await.1, json!({ "ok": true }));
    assert_eq!(ctx.series_status().await, "LIVE");
    assert_eq!(post(r#"{"action":"approve"}"#).await.0, StatusCode::NOT_FOUND);
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'IN_REVIEW'"#).await;
    let (status, body, _) = post(r#"{"action":"reject"}"#).await;
    assert_eq!((status, body), (StatusCode::BAD_REQUEST, json!({ "error": { "code": "INVALID_INPUT", "message": "Give the creator a reason." } })));
    assert_eq!(post(r#"{"action":"reject","note":"blurry"}"#).await.1, json!({ "ok": true }));
    assert_eq!(ctx.series_status().await, "DRAFT");
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'IN_REVIEW'"#).await;
    assert_eq!(post(r#"{"action":"approve"}"#).await.1, json!({ "ok": true }));
    assert_eq!(ctx.series_status().await, "LIVE");
}

/// GET /api/admin/users (`?q=`, `?banned=1`, `?skip=n`: `{ users, total }`) and POST /api/admin/users/{id} (ban, unban; a
/// moderator cannot be banned: 403). Repeated parameters take their first value; a skip that is not a number counts as
/// 0, a fractional one is refused by Prisma (500).
#[tokio::test]
async fn listing_banning_and_unbanning_accounts() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    let (_, body, _) = send(&ctx.p, "GET", "/api/admin/users?q=fan1&q=fan2", Some(&admin), None).await;
    assert_eq!((body["users"].as_array().unwrap().len(), body["total"].clone()), (1, json!(1)));
    assert_eq!(body["users"][0]["username"], "fan1");
    let (_, all, _) = send(&ctx.p, "GET", "/api/admin/users?skip=abc", Some(&admin), None).await;
    assert!(all["total"].as_i64().unwrap() > 1);
    assert_eq!(send(&ctx.p, "GET", "/api/admin/users?skip=1.5", Some(&admin), None).await.0, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(send(&ctx.p, "GET", "/api/admin/users?banned=1", Some(&admin), None).await.1, json!({ "users": [], "total": 0 }));

    let uri = format!("/api/admin/users/{}", ctx.fans[1]);
    assert_eq!(send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"action":"ban","note":"spam"}"#)).await.1, json!({ "ok": true }));
    let (_, banned, _) = send(&ctx.p, "GET", "/api/admin/users?banned=1", Some(&admin), None).await;
    assert_eq!((banned["users"][0]["username"].clone(), banned["users"][0]["banReason"].clone(), banned["total"].clone()), (json!("fan1"), json!("spam"), json!(1)));
    assert_eq!(send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"action":"unban"}"#)).await.1, json!({ "ok": true }));
    assert_eq!(send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"action":"unban"}"#)).await.0, StatusCode::NOT_FOUND);
    assert_eq!(code(&send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"action":"kick"}"#)).await.1), "INVALID_BODY");
    let (status, body, _) = send(&ctx.p, "POST", &format!("/api/admin/users/{}", ctx.admin), Some(&admin), Some(r#"{"action":"ban"}"#)).await;
    assert_eq!((status, body["error"]["message"].clone()), (StatusCode::FORBIDDEN, json!("Moderators cannot be banned.")));
}

/// GET /api/admin/log and /api/admin/dashboard answer with their documents.
#[tokio::test]
async fn the_journal_and_the_dashboard() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    send(&ctx.p, "POST", &format!("/api/admin/series/{}", ctx.demo.series_id), Some(&admin), Some(r#"{"action":"suspend"}"#)).await;
    let (status, body, _) = send(&ctx.p, "GET", "/api/admin/log", Some(&admin), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((body["log"][0]["action"].clone(), body["log"][0]["by"].clone(), body["log"][0]["target"].clone()), (json!("SUSPEND_SERIES"), json!("admin"), json!("Golden Hour")));
    let (status, d, _) = send(&ctx.p, "GET", "/api/admin/dashboard", Some(&admin), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(d["moderation"]["suspendedSeries"], 1);
    assert_eq!(d["daily"]["openings"].as_array().unwrap().len(), 14);
}

/// GET /api/admin/overview: counters (moderation incl. photos waiting for review + beta access requests and open
/// feedback + pending access + open DSA notices and complaints, and the pending budget requests only for the super admin with TEST_BUDGET=1), takedowns,
/// the review queue (collections and photos added after publication), the two flags.
#[tokio::test]
async fn the_overview_of_the_panel() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    set(ctx.pool(), r#"INSERT INTO "AccessRequest" ("id", "email", "firstName", "lastName") VALUES ('a1', 'x@y.fr', 'X', 'X')"#).await;
    set(ctx.pool(), &format!(r#"INSERT INTO "Feedback" ("id", "userId", "kind", "message") VALUES ('f1', '{}', 'BUG', 'broken')"#, ctx.fans[0])).await;
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'IN_REVIEW'"#).await;
    set(ctx.pool(), &format!(r#"UPDATE "Photo" SET "pendingAt" = now() WHERE "id" = '{}'"#, ctx.other_photo)).await;
    let (status, o, _) = send(&ctx.p, "GET", "/api/admin/overview", Some(&admin), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(o["counts"], json!({
        "openPhotos": 0, "openSeries": 0, "hiddenPhotos": 0, "suspendedSeries": 0, "bannedUsers": 0, "openMessages": 0, "pendingSeries": 1, "pendingPhotos": 1, "openNotices": 0, "openComplaints": 0,
        "accessRequests": 1, "feedback": 1, "pendingAccess": 1, "pendingBudget": null,
    }));
    assert_eq!((o["budgets"].clone(), o["superAdmin"].clone()), (json!(false), json!(false)));
    assert_eq!(o["takedowns"], json!({ "series": [], "photos": [] }));
    assert_eq!(o["pendingSeries"][0]["title"], "Golden Hour");
    assert_eq!((o["pendingPhotos"][0]["title"].clone(), o["pendingPhotos"][0]["photos"][0]["id"].clone()), (json!("Golden Hour"), json!(ctx.other_photo)));

    // The super admin with TEST_BUDGET=1 sees the budget requests.
    let ctx2 = setup_with(Settings::development().with("SUPER_ADMIN_EMAIL", "admin@test.local").with("TEST_BUDGET", "1")).await;
    let boss = ctx2.session_for(&ctx2.admin).await;
    set(ctx2.pool(), &format!(r#"INSERT INTO "BudgetRequest" ("id", "userId", "amountCents", "justification") VALUES ('b1', '{}', 500, 'testing the cases')"#, ctx2.fans[0])).await;
    let (_, o, _) = send(&ctx2.p, "GET", "/api/admin/overview", Some(&boss), None).await;
    assert_eq!((o["budgets"].clone(), o["superAdmin"].clone(), o["counts"]["pendingBudget"].clone()), (json!(true), json!(true), json!(1)));
}

/// GET/PUT /api/admin/flags: the listing; a switch returns the new listing and is journaled; unknown key → 400
/// INVALID_INPUT "Unknown feature."; bad body → 400 INVALID_BODY.
#[tokio::test]
async fn the_flags_admin() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    let (_, list, _) = send(&ctx.p, "GET", "/api/admin/flags", Some(&admin), None).await;
    assert_eq!(list["flags"].as_array().unwrap().len(), 22);
    assert_eq!(list["flags"][0], json!({ "key": "signups", "label": "New sign-ups", "description": "Anyone can create an account.", "enabled": true, "default": true }));
    let (status, after, _) = send(&ctx.p, "PUT", "/api/admin/flags", Some(&admin), Some(r#"{"key":"trading","enabled":false}"#)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(after["flags"].as_array().unwrap().iter().find(|f| f["key"] == "trading").unwrap()["enabled"], false);
    assert_eq!(send(&ctx.p, "GET", "/api/flags", None, None).await.1["trading"], false);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog" WHERE "action" = 'TOGGLE_FLAG' AND "note" = 'off'"#).await, 1);
    let (status, body, _) = send(&ctx.p, "PUT", "/api/admin/flags", Some(&admin), Some(r#"{"key":"nope","enabled":true}"#)).await;
    assert_eq!((status, body), (StatusCode::BAD_REQUEST, json!({ "error": { "code": "INVALID_INPUT", "message": "Unknown feature." } })));
    for bad in [r#"{"key":"trading"}"#, r#"{"key":1,"enabled":true}"#, r#"{"key":"trading","enabled":"no"}"#] {
        assert_eq!(code(&send(&ctx.p, "PUT", "/api/admin/flags", Some(&admin), Some(bad)).await.1), "INVALID_BODY", "{bad}");
    }
}

/// POST /api/photos/{id}/report: reason enum, details ≤ 500 or null; a photo the member does not own is 404; a second
/// report is 409; a serious one answers hidden:true.
#[tokio::test]
async fn reporting_a_photo_over_http() {
    let ctx = setup().await;
    let fan = ctx.session_for(&ctx.fans[0]).await;
    let uri = format!("/api/photos/{}/report", ctx.photo);
    for bad in [r#"{"reason":"BORING"}"#, r#"{}"#, &format!(r#"{{"reason":"OTHER","details":"{}"}}"#, "d".repeat(501)), r#"{"reason":"OTHER","details":3}"#] {
        assert_eq!(code(&send(&ctx.p, "POST", &uri, Some(&fan), Some(bad)).await.1), "INVALID_BODY", "{bad}");
    }
    let (status, body, _) = send(&ctx.p, "POST", &uri, Some(&fan), Some(r#"{"reason":"OTHER","details":null}"#)).await;
    assert_eq!((status, body["error"]["message"].clone()), (StatusCode::BAD_REQUEST, json!("Tell us what is wrong with this photo.")));
    assert_eq!(send(&ctx.p, "POST", &uri, Some(&fan), Some(r#"{"reason":"MINOR","details":"child"}"#)).await.1, json!({ "hidden": true }));
    let (status, body, _) = send(&ctx.p, "POST", &uri, Some(&fan), Some(r#"{"reason":"MINOR"}"#)).await;
    assert_eq!((status, code(&body)), (StatusCode::CONFLICT, "ALREADY_REPORTED"));
    let stranger = ctx.session_for(&common::member(ctx.pool(), "stranger").await).await;
    assert_eq!(send(&ctx.p, "POST", &uri, Some(&stranger), Some(r#"{"reason":"MINOR"}"#)).await.0, StatusCode::NOT_FOUND);
}

/// A state-changing request from another site is refused before anything else (403 FORBIDDEN_ORIGIN).
#[tokio::test]
async fn a_foreign_origin_is_refused() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    let res = tower::ServiceExt::oneshot(
        common::app(&ctx.p),
        axum::http::Request::builder()
            .method("POST")
            .uri(format!("/api/admin/series/{}", ctx.demo.series_id))
            .header("host", "localhost:3000")
            .header("origin", "https://evil.example")
            .header("cookie", format!("oc_session={admin}"))
            .body(axum::body::Body::from(r#"{"action":"suspend"}"#))
            .unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
    assert_eq!(ctx.series_status().await, "LIVE");
}
