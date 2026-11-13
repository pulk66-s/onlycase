//! # Feature: the vote, follow and comment routes of the feature board
//!
//! `POST /api/feature-requests/{id}/vote` (`{ value: -1 | 0 | 1 }`, 300 an hour), `POST /api/feature-requests/{id}/follow`
//! (`{ following: boolean }`), `GET|POST /api/feature-requests/{id}/comments` (`{ body: ≤ 2000, parentId?: ≤ 64 |
//! null }`, 30 comments an hour) and `DELETE /api/feature-requests/comments/{id}`. Each one: session first, then the
//! featureRequests flag unless the member moderates, then the rate limit where there is one, then the body.
//!
//! ## What is tested
//! The new feature board handlers of src/http.rs: order of the checks, body validation, exact JSON answers, business
//! errors.
//!
//! ## How
//! JSON requests through the whole router; rate limit hits written in SQL beforehand.

mod common;

use axum::http::StatusCode;
use common::{err_code, setup, Ctx};
use serde_json::{json, Value};

struct T {
    ctx: Ctx,
    /// The author of the request.
    author: String,
    /// Another member.
    fan: String,
    admin: String,
    admin_id: String,
    other_id: String,
    id: String,
}

async fn board() -> T {
    let ctx = setup().await;
    let author_id = ctx.member("jeanne@test.local", "jeanne", false).await;
    let admin_id = ctx.admin("admin@test.local", "admin").await;
    let id = engagement::feature_requests::create_feature_request(&ctx.p, &author_id, "Dark mode", "Please.", vec![]).await.unwrap().id;
    let (author, fan, admin) = (ctx.cookie(&author_id).await, ctx.cookie(&ctx.fan).await, ctx.cookie(&admin_id).await);
    let other_id = ctx.fan.clone();
    T { ctx, author, fan, admin, admin_id, other_id, id }
}

impl T {
    async fn call(&self, method: &str, uri: &str, cookie: Option<&str>, body: Option<Value>) -> (StatusCode, Value) {
        let (status, body, _) = self.ctx.call(method, uri, cookie, body, &[]).await;
        (status, body)
    }

    fn uri(&self, tail: &str) -> String {
        format!("/api/feature-requests/{}/{tail}", self.id)
    }

    /// `n` rate limit hits under `key`, now.
    async fn hits(&self, key: &str, n: i32) {
        sqlx::query(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT $1, $2 FROM generate_series(1, $3)"#)
            .bind(key)
            .bind(self.ctx.p.now())
            .bind(n)
            .execute(self.ctx.pool())
            .await
            .unwrap();
    }
}

/// Without a session every route answers 401, before the flag and the body.
#[tokio::test]
async fn every_route_needs_a_session() {
    let t = board().await;
    t.ctx.set_flag("featureRequests", false).await;
    for (method, uri) in [("POST", t.uri("vote")), ("POST", t.uri("follow")), ("GET", t.uri("comments")), ("POST", t.uri("comments")), ("DELETE", "/api/feature-requests/comments/x".into())] {
        let (status, body) = t.call(method, &uri, None, Some(json!({}))).await;
        assert_eq!((status, err_code(&body)), (StatusCode::UNAUTHORIZED, "UNAUTHENTICATED"), "{method} {uri}");
    }
}

/// With the flag off, a member gets 503 (before the body) on every route; an admin goes through.
#[tokio::test]
async fn the_flag_stops_members_but_not_admins() {
    let t = board().await;
    t.ctx.set_flag("featureRequests", false).await;
    for (method, uri) in [("POST", t.uri("vote")), ("POST", t.uri("follow")), ("GET", t.uri("comments")), ("POST", t.uri("comments")), ("DELETE", "/api/feature-requests/comments/x".into())] {
        let (status, body) = t.call(method, &uri, Some(&t.fan), Some(json!({}))).await;
        assert_eq!((status, err_code(&body)), (StatusCode::SERVICE_UNAVAILABLE, "FEATURE_DISABLED"), "{method} {uri}");
    }
    assert_eq!(t.call("POST", &t.uri("vote"), Some(&t.admin), Some(json!({ "value": 1 }))).await, (StatusCode::OK, json!({ "score": 1, "myVote": 1 })));
    assert_eq!(t.call("POST", &t.uri("follow"), Some(&t.admin), Some(json!({ "following": false }))).await, (StatusCode::OK, json!({ "following": false })));
    assert_eq!(t.call("GET", &t.uri("comments"), Some(&t.admin), None).await, (StatusCode::OK, json!({ "comments": [] })));
    let (status, c) = t.call("POST", &t.uri("comments"), Some(&t.admin), Some(json!({ "body": "Noted" }))).await;
    assert_eq!((status, c["team"].clone()), (StatusCode::OK, json!(true)));
    let uri = format!("/api/feature-requests/comments/{}", c["id"].as_str().unwrap());
    assert_eq!(t.call("DELETE", &uri, Some(&t.admin), None).await, (StatusCode::OK, json!({ "ok": true })));
}

/// Votes: -1, 0 and 1 only (a number, not a string), the answer is the new score and the viewer's vote; one's own
/// request is 403 with its message, an unknown one 404; a body that isn't JSON is 500.
#[tokio::test]
async fn vote_route() {
    let t = board().await;
    let uri = t.uri("vote");
    for bad in [json!({ "value": 2 }), json!({ "value": "1" }), json!({ "value": 0.5 }), json!({}), json!([1])] {
        let (status, body) = t.call("POST", &uri, Some(&t.fan), Some(bad.clone())).await;
        assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"), "{bad}");
    }
    assert_eq!(t.call("POST", &uri, Some(&t.fan), Some(json!({ "value": 1 }))).await, (StatusCode::OK, json!({ "score": 1, "myVote": 1 })));
    assert_eq!(t.call("POST", &uri, Some(&t.admin), Some(json!({ "value": -1 }))).await, (StatusCode::OK, json!({ "score": 0, "myVote": -1 })));
    assert_eq!(t.call("POST", &uri, Some(&t.fan), Some(json!({ "value": 0 }))).await, (StatusCode::OK, json!({ "score": -1, "myVote": 0 })));
    let (status, body) = t.call("POST", &uri, Some(&t.author), Some(json!({ "value": 1 }))).await;
    assert_eq!((status, body["error"]["code"].clone(), body["error"]["message"].clone()), (StatusCode::FORBIDDEN, json!("FORBIDDEN"), json!("You can't vote on your own request.")));
    let (status, body) = t.call("POST", "/api/feature-requests/nope/vote", Some(&t.fan), Some(json!({ "value": 1 }))).await;
    assert_eq!((status, err_code(&body)), (StatusCode::NOT_FOUND, "NOT_FOUND"));
    let req = axum::http::Request::builder().method("POST").uri(&uri).header("host", "localhost:4001").header("cookie", &t.fan).body(axum::body::Body::from("nope")).unwrap();
    assert_eq!(t.ctx.send(req).await.0, StatusCode::INTERNAL_SERVER_ERROR);
}

/// 300 votes an hour: the 301st is 429, before the body is read.
#[tokio::test]
async fn votes_are_rate_limited() {
    let t = board().await;
    t.hits(&format!("feature-vote:{}", t.other_id), 300).await;
    let (status, body) = t.call("POST", &t.uri("vote"), Some(&t.fan), Some(json!({ "value": 9 }))).await;
    assert_eq!((status, err_code(&body)), (StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED"));
}

/// Follow: a boolean, answered back; an unknown request is 404; the board shows it.
#[tokio::test]
async fn follow_route() {
    let t = board().await;
    let uri = t.uri("follow");
    for bad in [json!({ "following": "yes" }), json!({}), json!({ "following": null })] {
        let (status, body) = t.call("POST", &uri, Some(&t.fan), Some(bad.clone())).await;
        assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"), "{bad}");
    }
    assert_eq!(t.call("POST", &uri, Some(&t.fan), Some(json!({ "following": true }))).await, (StatusCode::OK, json!({ "following": true })));
    let (_, board) = t.call("GET", "/api/feature-requests", Some(&t.fan), None).await;
    let r = &board["requests"][0];
    assert_eq!((r["score"].clone(), r["myVote"].clone(), r["comments"].clone(), r["following"].clone()), (json!(0), json!(0), json!(0), json!(true)));
    let (status, body) = t.call("POST", "/api/feature-requests/nope/follow", Some(&t.fan), Some(json!({ "following": true }))).await;
    assert_eq!((status, err_code(&body)), (StatusCode::NOT_FOUND, "NOT_FOUND"));
}

/// Comments: the exact JSON of a comment and of the thread; the body is checked by the schema (string, ≤ 2000) then by
/// the service (blank → "Write a comment."); `parentId` is a string of at most 64 characters or null; unknown request
/// or parent: 404.
#[tokio::test]
async fn comment_routes() {
    let t = board().await;
    let uri = t.uri("comments");
    for bad in [json!({}), json!({ "body": 3 }), json!({ "body": "x".repeat(2001) }), json!({ "body": "hi", "parentId": "p".repeat(65) }), json!({ "body": "hi", "parentId": 1 })] {
        let (status, body) = t.call("POST", &uri, Some(&t.fan), Some(bad)).await;
        assert_eq!((status, err_code(&body)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    }
    let (status, body) = t.call("POST", &uri, Some(&t.fan), Some(json!({ "body": "   " }))).await;
    assert_eq!((status, body["error"]["code"].clone(), body["error"]["message"].clone()), (StatusCode::BAD_REQUEST, json!("INVALID_INPUT"), json!("Write a comment.")));

    let (status, top) = t.call("POST", &uri, Some(&t.fan), Some(json!({ "body": " Yes please ", "parentId": null }))).await;
    assert_eq!(status, StatusCode::OK);
    let top_id = top["id"].as_str().unwrap().to_string();
    let created_at = top["createdAt"].as_str().unwrap().to_string();
    assert!(created_at.ends_with('Z') && created_at.len() == 24, "{created_at}");
    assert_eq!(
        top,
        json!({ "id": top_id, "parentId": null, "body": "Yes please", "deleted": false, "author": "fan", "team": false, "mine": true, "createdAt": created_at })
    );
    let (status, reply) = t.call("POST", &uri, Some(&t.author), Some(json!({ "body": "Thanks", "parentId": top_id }))).await;
    assert_eq!((status, reply["parentId"].clone(), reply["author"].clone()), (StatusCode::OK, json!(top_id), json!("jeanne")));

    let (status, thread) = t.call("GET", &uri, Some(&t.author), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(thread["comments"].as_array().unwrap().len(), 2);
    assert_eq!(thread["comments"][0], json!({ "id": top_id, "parentId": null, "body": "Yes please", "deleted": false, "author": "fan", "team": false, "mine": false, "createdAt": created_at }));
    assert_eq!(thread["comments"][1]["mine"], json!(true));

    let (status, body) = t.call("POST", "/api/feature-requests/nope/comments", Some(&t.fan), Some(json!({ "body": "hi" }))).await;
    assert_eq!((status, err_code(&body)), (StatusCode::NOT_FOUND, "NOT_FOUND"));
    assert_eq!(t.call("GET", "/api/feature-requests/nope/comments", Some(&t.fan), None).await.0, StatusCode::NOT_FOUND);
    let (status, body) = t.call("POST", &uri, Some(&t.fan), Some(json!({ "body": "hi", "parentId": "nope" }))).await;
    assert_eq!((status, err_code(&body)), (StatusCode::NOT_FOUND, "NOT_FOUND"));
}

/// 30 comments an hour: the 31st is 429, before the body is read.
#[tokio::test]
async fn comments_are_rate_limited() {
    let t = board().await;
    t.hits(&format!("feature-comment:{}", t.other_id), 30).await;
    let (status, body) = t.call("POST", &t.uri("comments"), Some(&t.fan), Some(json!({}))).await;
    assert_eq!((status, err_code(&body)), (StatusCode::TOO_MANY_REQUESTS, "RATE_LIMITED"));
}

/// Removing: someone else's comment is 403, its author's is `{ ok: true }` and leaves a placeholder; removing it again
/// or an unknown one is 404; a moderator removes anyone's.
#[tokio::test]
async fn delete_comment_route() {
    let t = board().await;
    let (_, c) = t.call("POST", &t.uri("comments"), Some(&t.fan), Some(json!({ "body": "spam" }))).await;
    let uri = format!("/api/feature-requests/comments/{}", c["id"].as_str().unwrap());
    let (status, body) = t.call("DELETE", &uri, Some(&t.author), None).await;
    assert_eq!((status, err_code(&body)), (StatusCode::FORBIDDEN, "FORBIDDEN"));
    assert_eq!(t.call("DELETE", &uri, Some(&t.fan), None).await, (StatusCode::OK, json!({ "ok": true })));
    let (_, thread) = t.call("GET", &t.uri("comments"), Some(&t.author), None).await;
    assert_eq!((thread["comments"][0]["body"].clone(), thread["comments"][0]["deleted"].clone(), thread["comments"][0]["author"].clone()), (json!(""), json!(true), Value::Null));
    assert_eq!(t.call("DELETE", &uri, Some(&t.fan), None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(t.call("DELETE", "/api/feature-requests/comments/nope", Some(&t.admin), None).await.0, StatusCode::NOT_FOUND);

    let (_, c) = t.call("POST", &t.uri("comments"), Some(&t.author), Some(json!({ "body": "mine" }))).await;
    let uri = format!("/api/feature-requests/comments/{}", c["id"].as_str().unwrap());
    assert_eq!(t.call("DELETE", &uri, Some(&t.admin), None).await, (StatusCode::OK, json!({ "ok": true })));
    let gone: i64 = t.ctx.scalar(&format!(r#"SELECT count(*) FROM "FeatureComment" WHERE "deletedAt" IS NOT NULL AND "userId" <> '{}'"#, t.admin_id)).await;
    assert_eq!(gone, 2);
}
