//! # Feature: the messaging routes (`src/app/api/messages/**`, `src/app/api/admin/message-reports/**`)
//!
//! Same paths, methods, check order and JSON as the Next.js routes:
//! - every route needs a session (401 `UNAUTHENTICATED`); the admin routes answer 404 to non-moderators;
//! - `POST /api/messages` and `POST /api/messages/{id}` check the `messaging` flag first (503 even signed out); reading,
//!   blocking and reporting stay available while it is off;
//! - bodies follow the zod schemas (400 `INVALID_BODY`), a body that is not JSON is a 500 as in Node;
//! - errors are translated with the `oc_locale` cookie.
//!
//! ## What is tested
//! `messaging::http::router()` through the whole axum stack (origin check and translated errors included).
//!
//! ## How
//! Requests with a session cookie created in SQL (`common::send`); JSON bodies compared with the shape the front end
//! reads.

mod common;

use axum::http::StatusCode;
use common::{send, session_cookie, setup, Ctx};
use serde_json::{json, Value};

async fn cookies(ctx: &Ctx) -> (String, String, String, String) {
    (
        session_cookie(&ctx.session_for(&ctx.fan).await),
        session_cookie(&ctx.session_for(&ctx.creator).await),
        session_cookie(&ctx.session_for(&ctx.other).await),
        session_cookie(&ctx.session_for(&ctx.admin).await),
    )
}

fn error(code: &str, message: &str) -> Value {
    json!({ "error": { "code": code, "message": message } })
}

fn code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or("")
}

/// The 11 handlers answer 401 "Sign in to continue." without a session.
#[tokio::test]
async fn every_route_needs_a_session() {
    let ctx = setup().await;
    let conv = &ctx.conv;
    let calls = [
        ("GET", "/api/messages".to_string(), None),
        ("POST", "/api/messages".to_string(), Some(r#"{"creator":"lea_x"}"#)),
        ("GET", "/api/messages/unread".to_string(), None),
        ("GET", format!("/api/messages/{conv}"), None),
        ("POST", format!("/api/messages/{conv}"), Some(r#"{"body":"hi"}"#)),
        ("PUT", format!("/api/messages/{conv}/block"), None),
        ("DELETE", format!("/api/messages/{conv}/block"), None),
        ("POST", format!("/api/messages/{conv}/report"), Some(r#"{"reason":"SPAM"}"#)),
        ("GET", "/api/admin/message-reports".to_string(), None),
        ("POST", "/api/admin/message-reports/x".to_string(), Some(r#"{"decision":"dismiss"}"#)),
        ("POST", "/api/admin/message-reports/x/context".to_string(), None),
    ];
    for (method, uri, body) in calls {
        assert_eq!(send(&ctx.p, method, &uri, "", body).await, (StatusCode::UNAUTHORIZED, error("UNAUTHENTICATED", "Sign in to continue.")), "{method} {uri}");
    }
}

/// The whole flow over HTTP: open a thread, send, inbox with unread, read the thread, unread count, JSON shapes.
#[tokio::test]
async fn the_conversation_flow_and_its_json() {
    let ctx = setup().await;
    let (fan, lea, _, _) = cookies(&ctx).await;
    let (status, body) = send(&ctx.p, "POST", "/api/messages", &fan, Some(r#"{"creator":"LEA_X"}"#)).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "id": ctx.conv })));

    let (status, sent) = send(&ctx.p, "POST", &format!("/api/messages/{}", ctx.conv), &fan, Some(r#"{"body":"  Hello!  "}"#)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(sent, json!({ "id": sent["id"], "mine": true, "body": "Hello!", "createdAt": "2026-10-18T12:00:00.000Z" }));

    assert_eq!(send(&ctx.p, "GET", "/api/messages/unread", &lea, None).await, (StatusCode::OK, json!({ "unread": 0 })), "same millisecond as the thread's read time");
    ctx.p.clock.advance(chrono::Duration::seconds(1));
    send(&ctx.p, "POST", &format!("/api/messages/{}", ctx.conv), &fan, Some(r#"{"body":"again"}"#)).await;
    assert_eq!(send(&ctx.p, "GET", "/api/messages/unread", &lea, None).await, (StatusCode::OK, json!({ "unread": 1 })));

    let (_, inbox) = send(&ctx.p, "GET", "/api/messages", &lea, None).await;
    assert_eq!(
        inbox,
        json!({ "conversations": [{
            "id": ctx.conv, "with": { "name": "fan", "handle": null },
            "last": { "body": "again", "mine": false, "createdAt": "2026-10-18T12:00:01.000Z" }, "unread": 1
        }]})
    );
    let (status, thread) = send(&ctx.p, "GET", &format!("/api/messages/{}", ctx.conv), &fan, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(thread["with"], json!({ "name": "Lea", "handle": "lea_x" }));
    assert_eq!(thread["blocked"], Value::Null);
    assert_eq!(thread["messages"][0], json!({ "id": sent["id"], "mine": true, "body": "Hello!", "createdAt": "2026-10-18T12:00:00.000Z", "reported": false }));
    assert_eq!(thread["messages"].as_array().unwrap().len(), 2);
}

/// With the `messaging` flag off, starting a thread and sending answer 503 (even signed out); reading, the unread count,
/// blocking and reporting still work.
#[tokio::test]
async fn the_messaging_flag_only_stops_writing() {
    let ctx = setup().await;
    let (fan, lea, _, _) = cookies(&ctx).await;
    ctx.send(&ctx.fan, &ctx.conv, "hello").await.unwrap();
    ctx.exec(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('messaging', false, now())"#).await;
    ctx.p.flags.reset();
    let off = (StatusCode::SERVICE_UNAVAILABLE, error("FEATURE_DISABLED", "This feature is temporarily unavailable."));
    assert_eq!(send(&ctx.p, "POST", "/api/messages", "", Some(r#"{"creator":"lea_x"}"#)).await, off);
    assert_eq!(send(&ctx.p, "POST", &format!("/api/messages/{}", ctx.conv), &fan, Some(r#"{"body":"hi"}"#)).await, off);
    assert_eq!(send(&ctx.p, "GET", &format!("/api/messages/{}", ctx.conv), &fan, None).await.0, StatusCode::OK);
    assert_eq!(send(&ctx.p, "GET", "/api/messages", &fan, None).await.0, StatusCode::OK);
    assert_eq!(send(&ctx.p, "GET", "/api/messages/unread", &fan, None).await.0, StatusCode::OK);
    assert_eq!(send(&ctx.p, "PUT", &format!("/api/messages/{}/block", ctx.conv), &lea, None).await.0, StatusCode::OK);
    assert_eq!(send(&ctx.p, "POST", &format!("/api/messages/{}/report", ctx.conv), &lea, Some(r#"{"reason":"SPAM"}"#)).await.0, StatusCode::OK);
}

/// Bodies follow the zod schemas: 400 INVALID_BODY on a wrong shape; a body that is not JSON is a 500 as in Node.
#[tokio::test]
async fn bodies_are_validated_like_the_zod_schemas() {
    let ctx = setup().await;
    let (fan, _, _, admin) = cookies(&ctx).await;
    let conv = &ctx.conv;
    let bad = [
        ("/api/messages".to_string(), r#"{}"#),
        ("/api/messages".to_string(), r#"{"creator":""}"#),
        ("/api/messages".to_string(), r#"{"creator":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#),
        ("/api/messages".to_string(), r#"{"creator":12}"#),
        ("/api/messages".to_string(), r#"["lea_x"]"#),
        (format!("/api/messages/{conv}"), r#"{"body":5}"#),
        (format!("/api/messages/{conv}"), r#"{}"#),
        (format!("/api/messages/{conv}/report"), r#"{"reason":"RUDE"}"#),
        (format!("/api/messages/{conv}/report"), r#"{}"#),
        (format!("/api/messages/{conv}/report"), r#"{"reason":"SPAM","messageId":""}"#),
        (format!("/api/messages/{conv}/report"), r#"{"reason":"SPAM","messageId":7}"#),
    ];
    for (uri, body) in bad {
        let (status, json) = send(&ctx.p, "POST", &uri, &fan, Some(body)).await;
        assert_eq!((status, code(&json)), (StatusCode::BAD_REQUEST, "INVALID_BODY"), "{uri} {body}");
    }
    let long_details = json!({ "reason": "OTHER", "details": "d".repeat(501) }).to_string();
    let (status, json) = send(&ctx.p, "POST", &format!("/api/messages/{conv}/report"), &fan, Some(&long_details)).await;
    assert_eq!((status, code(&json)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    for body in [r#"{"decision":"ban"}"#, r#"{}"#, &json!({ "decision": "dismiss", "note": "n".repeat(301) }).to_string()] {
        let (status, json) = send(&ctx.p, "POST", "/api/admin/message-reports/x", &admin, Some(body)).await;
        assert_eq!((status, code(&json)), (StatusCode::BAD_REQUEST, "INVALID_BODY"), "{body}");
    }
    let (status, json) = send(&ctx.p, "POST", "/api/messages", &fan, Some("{not json")).await;
    assert_eq!((status, json), (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": { "code": "INTERNAL" } })));
}

/// Domain errors keep their status and message, translated with `oc_locale=fr`.
#[tokio::test]
async fn domain_errors_are_translated() {
    let ctx = setup().await;
    let (fan, lea, other, _) = cookies(&ctx).await;
    let (status, body) = send(&ctx.p, "POST", &format!("/api/messages/{}", ctx.conv), &format!("{fan}; oc_locale=fr"), Some(r#"{"body":"  "}"#)).await;
    assert_eq!((status, body), (StatusCode::BAD_REQUEST, error("INVALID_INPUT", "Le message est vide.")));
    let long = json!({ "body": "x".repeat(2001) }).to_string();
    let (_, body) = send(&ctx.p, "POST", &format!("/api/messages/{}", ctx.conv), &format!("oc_locale=fr; {fan}"), Some(&long)).await;
    assert_eq!(body, error("INVALID_INPUT", "Le message est trop long (2000 caractères maximum)."));
    let (_, body) = send(&ctx.p, "POST", "/api/messages", &lea, Some(r#"{"creator":"lea_x"}"#)).await;
    assert_eq!(body, error("INVALID_INPUT", "You cannot message yourself."));
    let (status, body) = send(&ctx.p, "GET", &format!("/api/messages/{}", ctx.conv), &other, None).await;
    assert_eq!((status, body), (StatusCode::NOT_FOUND, error("NOT_FOUND", "NOT_FOUND")));
    let (status, _) = send(&ctx.p, "POST", "/api/messages", &fan, Some(r#"{"creator":"nobody"}"#)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

/// PUT blocks and DELETE unblocks: `{ blocked: "me" | "locked" | null }`.
#[tokio::test]
async fn block_and_unblock() {
    let ctx = setup().await;
    let (fan, lea, other, _) = cookies(&ctx).await;
    let uri = format!("/api/messages/{}/block", ctx.conv);
    assert_eq!(send(&ctx.p, "PUT", &uri, &lea, None).await, (StatusCode::OK, json!({ "blocked": "me" })));
    assert_eq!(send(&ctx.p, "DELETE", &uri, &fan, None).await, (StatusCode::OK, json!({ "blocked": "locked" })));
    assert_eq!(send(&ctx.p, "DELETE", &uri, &lea, None).await, (StatusCode::OK, json!({ "blocked": null })));
    assert_eq!(send(&ctx.p, "PUT", &uri, &other, None).await.0, StatusCode::NOT_FOUND);
}

/// Reporting returns `{ reported: true }`; reporting twice is a 400 with the TS message.
#[tokio::test]
async fn reporting_over_http() {
    let ctx = setup().await;
    let (fan, _, _, _) = cookies(&ctx).await;
    let m = ctx.send(&ctx.creator, &ctx.conv, "rude").await.unwrap().id;
    let uri = format!("/api/messages/{}/report", ctx.conv);
    let body = json!({ "reason": "HARASSMENT", "messageId": m, "details": null }).to_string();
    assert_eq!(send(&ctx.p, "POST", &uri, &fan, Some(&body)).await, (StatusCode::OK, json!({ "reported": true })));
    assert_eq!(send(&ctx.p, "POST", &uri, &fan, Some(&body)).await, (StatusCode::BAD_REQUEST, error("INVALID_INPUT", "You already reported this message.")));
    assert_eq!(send(&ctx.p, "POST", &uri, &fan, Some(r#"{"reason":"SPAM","messageId":null}"#)).await.0, StatusCode::OK, "null = whole conversation");
}

/// The admin routes answer 404 to members (the same answer as for a route that does not exist).
#[tokio::test]
async fn admin_routes_are_hidden_from_members() {
    let ctx = setup().await;
    let (fan, lea, _, _) = cookies(&ctx).await;
    for cookie in [&fan, &lea] {
        assert_eq!(send(&ctx.p, "GET", "/api/admin/message-reports", cookie, None).await, (StatusCode::NOT_FOUND, error("NOT_FOUND", "NOT_FOUND")));
        assert_eq!(send(&ctx.p, "POST", "/api/admin/message-reports/x", cookie, Some(r#"{"decision":"dismiss"}"#)).await.0, StatusCode::NOT_FOUND);
        assert_eq!(send(&ctx.p, "POST", "/api/admin/message-reports/x/context", cookie, None).await.0, StatusCode::NOT_FOUND);
    }
}

/// The moderator's flow: queue (`?view=done` for handled ones, anything else = open), context (POST, journaled), decision.
#[tokio::test]
async fn the_moderators_flow_over_http() {
    let ctx = setup().await;
    let (_, lea, _, admin) = cookies(&ctx).await;
    let m = ctx.send(&ctx.fan, &ctx.conv, "send pics").await.unwrap().id;
    send(&ctx.p, "POST", &format!("/api/messages/{}/report", ctx.conv), &lea, Some(&json!({ "reason": "THREAT", "messageId": m }).to_string())).await;

    let (status, queue) = send(&ctx.p, "GET", "/api/admin/message-reports?view=whatever", &admin, None).await;
    assert_eq!(status, StatusCode::OK);
    let item = &queue["items"][0];
    let id = item["id"].as_str().unwrap().to_string();
    assert_eq!(
        item,
        &json!({
            "id": id, "reason": "THREAT", "details": null, "status": "OPEN", "createdAt": item["createdAt"], "reporter": "lea",
            "reported": { "id": ctx.fan, "username": "fan", "banned": false }, "conversationId": ctx.conv, "messageId": m,
            "message": "send pics", "serious": true, "openAgainstUser": 1
        })
    );
    let (status, context) = send(&ctx.p, "POST", &format!("/api/admin/message-reports/{id}/context"), &admin, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        context,
        json!({ "reporter": "lea", "reported": "fan", "messages": [{ "id": m, "from": "reported", "body": "send pics", "createdAt": "2026-10-18T12:00:01.000Z", "flagged": true }] })
    );
    assert_eq!(send(&ctx.p, "GET", "/api/admin/message-reports/x/context", &admin, None).await.0, StatusCode::METHOD_NOT_ALLOWED, "a POST only");

    let decide = format!("/api/admin/message-reports/{id}");
    assert_eq!(send(&ctx.p, "POST", &decide, &admin, Some(r#"{"decision":"ban_user","note":"threats","facts":"Threats in messages."}"#)).await, (StatusCode::OK, json!({ "ok": true })));
    assert_eq!(send(&ctx.p, "POST", &decide, &admin, Some(r#"{"decision":"dismiss","note":null}"#)).await, (StatusCode::NOT_FOUND, error("NOT_FOUND", "This report was already handled.")));
    assert_eq!(send(&ctx.p, "GET", "/api/admin/message-reports", &admin, None).await.1, json!({ "items": [] }));
    let (_, done) = send(&ctx.p, "GET", "/api/admin/message-reports?view=done&view=open", &admin, None).await;
    assert_eq!((done["items"][0]["status"].as_str(), done["items"][0]["reported"]["banned"].as_bool()), (Some("ACTIONED"), Some(true)));
    assert_eq!(send(&ctx.p, "POST", "/api/admin/message-reports/nope/context", &admin, None).await.0, StatusCode::NOT_FOUND);
}

/// A state-changing request from another site is refused (403 FORBIDDEN_ORIGIN), before the session is even read.
#[tokio::test]
async fn foreign_origins_are_refused() {
    let ctx = setup().await;
    let (fan, _, _, _) = cookies(&ctx).await;
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/api/messages")
        .header("host", "localhost:3000")
        .header("origin", "https://evil.example")
        .header("cookie", &fan)
        .body(axum::body::Body::from(r#"{"creator":"lea_x"}"#))
        .unwrap();
    let res = tower::ServiceExt::oneshot(common::app(&ctx.p), req).await.unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN);
}
