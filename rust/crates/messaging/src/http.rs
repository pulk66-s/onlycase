//! HTTP routes of the messaging, with the same paths, checks order and JSON as the Next.js routes:
//! `src/app/api/messages/**` and `src/app/api/admin/message-reports/**`.

use axum::extract::{Path, RawQuery, State};
use axum::http::HeaderMap;
use axum::response::Response;
use axum::routing::{get, post};
use axum::Router;
use platform::auth::{require_admin, require_user};
use platform::http::{json, json_body};
use platform::request_body::CappedBody;
use platform::text::js_len;
use platform::{AppState, Error, Flag};
use serde_json::{json, Value};

use crate::message_safety::{
    decide_on_message_report, get_report_context, list_message_reports, MessageDecision, ReportInput, ReportView, MAX_REPORT_DETAILS,
    MESSAGE_REPORT_REASONS,
};
use crate::messages::{get_conversation, list_conversations, open_conversation, report_in_conversation, send_message, set_blocked, unread_count};

type ApiResult = Result<Response, Error>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/messages", get(list).post(open))
        .route("/api/messages/unread", get(unread))
        .route("/api/messages/{id}", get(thread).post(send))
        .route("/api/messages/{id}/block", axum::routing::put(block).delete(unblock))
        .route("/api/messages/{id}/report", post(report))
        .route("/api/admin/message-reports", get(admin_list))
        .route("/api/admin/message-reports/{id}", post(admin_decide))
        .route("/api/admin/message-reports/{id}/context", post(admin_context))
}

fn object(body: &Value) -> Result<&serde_json::Map<String, Value>, Error> {
    body.as_object().ok_or_else(|| Error::invalid(&[], "Invalid input: expected object"))
}

/// `z.string()` field, required.
fn string<'a>(o: &'a serde_json::Map<String, Value>, key: &str) -> Result<&'a str, Error> {
    o.get(key).and_then(Value::as_str).ok_or_else(|| Error::invalid(&[key], "Invalid input: expected string"))
}

/// `z.string().nullish()`: absent or null → None.
fn nullish_string(o: &serde_json::Map<String, Value>, key: &str) -> Result<Option<String>, Error> {
    match o.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(Error::invalid(&[key], "Invalid input: expected string")),
    }
}

async fn list(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(json(&json!({ "conversations": list_conversations(&p, &user.id).await? })))
}

/// Starts (or finds) the conversation with a creator: `{ creator: z.string().min(1).max(40) }`.
async fn open(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Messaging).await?;
    let user = require_user(&p, &headers).await?;
    let body = json_body(&body)?;
    let creator = string(object(&body)?, "creator")?;
    if !(1..=40).contains(&js_len(creator)) {
        return Err(Error::invalid(&["creator"], "creator must be 1 to 40 characters"));
    }
    Ok(json(&open_conversation(&p, &user.id, creator).await?))
}

async fn unread(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(json(&json!({ "unread": unread_count(&p, &user.id).await? })))
}

async fn thread(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(json(&get_conversation(&p, &user.id, &id).await?))
}

/// `{ body: z.string() }`.
async fn send(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Messaging).await?;
    let user = require_user(&p, &headers).await?;
    let body = json_body(&body)?;
    let text = string(object(&body)?, "body")?;
    Ok(json(&send_message(&p, &user.id, &id, text).await?))
}

async fn block(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(json(&set_blocked(&p, &user.id, &id, true).await?))
}

async fn unblock(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(json(&set_blocked(&p, &user.id, &id, false).await?))
}

/// `{ reason: enum, messageId: z.string().min(1).max(40).nullish(), details: z.string().max(500).nullish() }`.
async fn report(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let body = json_body(&body)?;
    let o = object(&body)?;
    let reason = o.get("reason").and_then(Value::as_str).filter(|r| MESSAGE_REPORT_REASONS.contains(r));
    let reason = reason.ok_or_else(|| Error::invalid(&["reason"], "Invalid option"))?;
    let message_id = nullish_string(o, "messageId")?;
    if message_id.as_deref().is_some_and(|m| !(1..=40).contains(&js_len(m))) {
        return Err(Error::invalid(&["messageId"], "messageId must be 1 to 40 characters"));
    }
    let details = nullish_string(o, "details")?;
    if details.as_deref().is_some_and(|d| js_len(d) > MAX_REPORT_DETAILS) {
        return Err(Error::invalid(&["details"], "Too big: expected string to have <=500 characters"));
    }
    let input = ReportInput { message_id, reason: reason.to_string(), details };
    Ok(json(&report_in_conversation(&p, &user.id, &id, &input).await?))
}

/// `?view=done` lists the handled reports, anything else the open ones (`searchParams.get` takes the first value).
async fn admin_list(State(p): State<AppState>, headers: HeaderMap, RawQuery(query): RawQuery) -> ApiResult {
    require_admin(&p, &headers).await?;
    let view = url::form_urlencoded::parse(query.unwrap_or_default().as_bytes()).find(|(k, _)| k == "view").map(|(_, v)| v.into_owned());
    let view = if view.as_deref() == Some("done") { ReportView::Done } else { ReportView::Open };
    Ok(json(&json!({ "items": list_message_reports(&p, view).await? })))
}

/// `{ decision: enum, note: z.string().max(300).nullish(), facts: z.string().max(1000).nullish() }`.
async fn admin_decide(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let body = json_body(&body)?;
    let o = object(&body)?;
    let decision = o.get("decision").and_then(Value::as_str).and_then(MessageDecision::parse);
    let decision = decision.ok_or_else(|| Error::invalid(&["decision"], "Invalid option"))?;
    let note = nullish_string(o, "note")?;
    if note.as_deref().is_some_and(|n| js_len(n) > moderation::moderation::MAX_NOTE) {
        return Err(Error::invalid(&["note"], "Too big: expected string to have <=300 characters"));
    }
    let facts = nullish_string(o, "facts")?;
    if facts.as_deref().is_some_and(|n| js_len(n) > moderation::dsa::MAX_FACTS) {
        return Err(Error::invalid(&["facts"], "Too big: expected string to have <=1000 characters"));
    }
    decide_on_message_report(&p, &admin.id, &id, decision, note.as_deref(), facts.as_deref()).await?;
    Ok(json(&json!({ "ok": true })))
}

/// A POST because it has a side effect: the access to private messages is journaled.
async fn admin_context(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    Ok(json(&get_report_context(&p, &admin.id, &id).await?))
}
