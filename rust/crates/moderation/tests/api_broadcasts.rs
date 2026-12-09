//! # Feature: the broadcast routes of the super admin, over HTTP
//!
//! `GET /api/admin/broadcasts`: history and audience counts. `POST`: records the broadcast, answers at once with its
//! id and recipient count, then sends the messages in the background (Next's `after()`). `GET …/recipients?q=`: the
//! members that can be picked. `POST …/test`: the draft to the super admin's own address, answering `{ to }`. Bodies
//! follow `broadcastBody`; refusals keep their code (INVALID_INPUT, 409 BROADCAST_IN_PROGRESS).
//!
//! ## What is tested
//! The four broadcast handlers of src/http.rs.
//!
//! ## How
//! SUPER_ADMIN_EMAIL is the fixtures' admin; the background delivery is awaited by polling the broadcast row until it
//! is SENT; emails captured in memory.

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use common::{scalar, send, setup_with, Ctx};
use platform::Settings;
use serde_json::json;

async fn boss() -> (Ctx, String) {
    let ctx = setup_with(Settings::development().with("SUPER_ADMIN_EMAIL", "admin@test.local")).await;
    let token = ctx.session_for(&ctx.admin).await;
    (ctx, token)
}

async fn wait_sent(ctx: &Ctx, id: &str) {
    for _ in 0..200 {
        let status: String = scalar(ctx.pool(), &format!(r#"SELECT "status"::text FROM "Broadcast" WHERE "id" = '{id}'"#)).await;
        if status == "SENT" {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("broadcast {id} never finished");
}

/// POST answers {id, recipients} at once; the messages then leave in the background and the history shows the
/// broadcast SENT with its counters. Reachable members of the fixtures: admin, fan0-2 (the creator is @onlycase.local).
#[tokio::test]
async fn records_answers_then_delivers_in_the_background() {
    let (ctx, token) = boss().await;
    let (status, body, _) = send(&ctx.p, "POST", "/api/admin/broadcasts", Some(&token), Some(r#"{"subject":"Hi {username}","body":"News","audience":"ALL"}"#)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["recipients"], 4);
    let id = body["id"].as_str().unwrap().to_string();
    wait_sent(&ctx, &id).await;
    let mut to: Vec<String> = ctx.p.mailer.sent().into_iter().map(|m| m.to).collect();
    to.sort();
    assert_eq!(to, vec!["admin@test.local", "fan0@test.local", "fan1@test.local", "fan2@test.local"]);
    let (_, history, _) = send(&ctx.p, "GET", "/api/admin/broadcasts", Some(&token), None).await;
    assert_eq!((history["broadcasts"][0]["status"].clone(), history["broadcasts"][0]["sentCount"].clone(), history["broadcasts"][0]["by"].clone()), (json!("SENT"), json!(4), json!("admin")));
    assert_eq!(history["counts"], json!({ "all": 4, "creators": 0 }));
}

/// Body validation (400 INVALID_BODY), domain refusals (400 INVALID_INPUT), and 409 while one is still sending.
#[tokio::test]
async fn refusals_over_http() {
    let (ctx, token) = boss().await;
    let post = |b: &'static str| {
        let (p, t) = (ctx.p.clone(), token.clone());
        async move { send(&p, "POST", "/api/admin/broadcasts", Some(&t), Some(b)).await }
    };
    let (status, body, _) = post(r#"{"subject":"S","body":"B","audience":"EVERYONE"}"#).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")));
    let (status, body, _) = post(r#"{"subject":"  ","body":"B","audience":"ALL"}"#).await;
    assert_eq!((status, body), (StatusCode::BAD_REQUEST, json!({ "error": { "code": "INVALID_INPUT", "message": "Write a subject." } })));
    sqlx::query(r#"INSERT INTO "Broadcast" ("id", "subject", "body", "audience", "recipientCount") VALUES ('busy', 'S', 'B', 'ALL', 3)"#).execute(ctx.pool()).await.unwrap();
    let (status, body, _) = post(r#"{"subject":"S","body":"B","audience":"ALL"}"#).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::CONFLICT, json!("BROADCAST_IN_PROGRESS")));
}

/// The recipient search and the test send.
#[tokio::test]
async fn recipients_and_test_send() {
    let (ctx, token) = boss().await;
    let (_, body, _) = send(&ctx.p, "GET", "/api/admin/broadcasts/recipients?q=fan2", Some(&token), None).await;
    assert_eq!(body, json!({ "users": [{ "id": ctx.fans[2], "username": "fan2", "email": "fan2@test.local", "role": "USER" }] }));
    let (status, body, _) = send(&ctx.p, "POST", "/api/admin/broadcasts/test", Some(&token), Some(r#"{"subject":"Hi {username}","body":"B","audience":"SELECTED"}"#)).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "to": "admin@test.local" })));
    assert_eq!(ctx.p.mailer.sent().iter().map(|m| m.subject.clone()).collect::<Vec<_>>(), vec!["Hi admin"]);
    let (status, _, _) = send(&ctx.p, "POST", "/api/admin/broadcasts/test", Some(&token), Some(r#"{"subject":"S","body":"B"}"#)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

/// The broadcast bodies have their own cap (`BROADCAST_BODY_MAX_BYTES`, 256 KiB): the longest draft (subject 200 and body
/// 20,000 characters of 3 bytes each) to the most selected members (1,000) is over the default 64 KiB and goes through;
/// a body over 256 KiB is 413 `PAYLOAD_TOO_LARGE`.
#[tokio::test]
async fn the_largest_honest_draft_fits_the_broadcast_cap() {
    use platform::request_body::{BROADCAST_BODY_MAX_BYTES, JSON_BODY_MAX_BYTES};
    let (ctx, token) = boss().await;
    let ids: Vec<String> = (0..1000).map(|i| format!("u{i:024}")).collect();
    let draft = json!({ "subject": "€".repeat(200), "body": "€".repeat(20_000), "audience": "SELECTED", "userIds": ids }).to_string();
    assert!(draft.len() > JSON_BODY_MAX_BYTES, "{}", draft.len());
    let (status, body, _) = send(&ctx.p, "POST", "/api/admin/broadcasts/test", Some(&token), Some(&draft)).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "to": "admin@test.local" })));
    let mut big = json!({ "subject": "S", "body": "B", "audience": "ALL" }).to_string();
    big.push_str(&" ".repeat(BROADCAST_BODY_MAX_BYTES + 1 - big.len()));
    let (status, body, _) = send(&ctx.p, "POST", "/api/admin/broadcasts", Some(&token), Some(&big)).await;
    assert_eq!((status, body["error"]["code"].clone()), (StatusCode::PAYLOAD_TOO_LARGE, json!("PAYLOAD_TOO_LARGE")));
}

/// `GET /api/admin/broadcasts/{id}/recipients`: super admin only (404 for another moderator), `{ recipients }` read
/// from the email log, 404 for an unknown broadcast.
#[tokio::test]
async fn lists_the_recipients_of_a_sent_broadcast() {
    let (ctx, token) = boss().await;
    let (_, body, _) = send(&ctx.p, "POST", "/api/admin/broadcasts", Some(&token), Some(r#"{"subject":"Hi","body":"News","audience":"ALL"}"#)).await;
    let id = body["id"].as_str().unwrap().to_string();
    wait_sent(&ctx, &id).await;
    let uri = format!("/api/admin/broadcasts/{id}/recipients");
    let (status, body, _) = send(&ctx.p, "GET", &uri, Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    let mut users: Vec<String> = body["recipients"].as_array().unwrap().iter().map(|r| r["username"].as_str().unwrap().to_string()).collect();
    users.sort();
    assert_eq!(users, vec!["admin", "fan0", "fan1", "fan2"]);
    assert!(body["recipients"].as_array().unwrap().iter().all(|r| r["status"] == "SENT"));
    assert_eq!(send(&ctx.p, "GET", "/api/admin/broadcasts/nope/recipients", Some(&token), None).await.0, StatusCode::NOT_FOUND);

    let other = setup_with(Settings::development().with("SUPER_ADMIN_EMAIL", "someone@test.local")).await;
    let moderator = other.session_for(&other.admin).await;
    assert_eq!(send(&other.p, "GET", &uri, Some(&moderator), None).await.0, StatusCode::NOT_FOUND);
}
