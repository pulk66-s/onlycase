//! HTTP routes of moderation, with the same contract as the Next.js routes (`src/app/api/admin/**`, `src/app/api/flags`,
//! `src/app/api/photos/[id]/report`, `src/app/api/series/[slug]/report`, `src/app/api/csp-report`, `src/app/api/client-errors`). Each handler checks in the order of its Next.js twin: session/role first, then
//! the body.

use std::collections::HashMap;

use axum::body::{Body, Bytes};
use axum::extract::{Path, Query, RawQuery, State};
use axum::http::{header, HeaderMap};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use platform::auth::{is_super_admin, require_admin, require_requisition_access, require_super_admin, require_user, requisition_access};
use platform::http::{json_body, optional_json_body};
use platform::request_body::{CappedBody, BROADCAST_BODY_MAX_BYTES};
use platform::text::js_len;
use platform::{AppState, Error, ErrorCode, Flag, Platform};
use serde_json::{json, Map, Value};

use crate::broadcasts::{self, parse_broadcast_body, Recipient};
use crate::moderation::{self as m, PhotoDecision, SeriesDecision, MAX_NOTE, MAX_REPORT_DETAILS, REPORT_REASONS};

type ApiResult = Result<Response, Error>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/reports", get(report_queue))
        .route("/api/admin/reports/{photoId}", post(decide_on_photo))
        .route("/api/admin/series-reports", get(series_report_queue))
        .route("/api/admin/series-reports/{seriesId}", post(decide_on_series))
        .route("/api/admin/photos/{id}", post(decide_on_pending_photo).delete(restore_photo))
        .route("/api/admin/series/{id}", post(series_action))
        .route("/api/admin/series/{id}/depicted", get(series_depicted))
        .route("/api/admin/releases/{id}", post(open_release))
        .route("/api/admin/users", get(search_users))
        .route("/api/admin/users/{id}", post(user_action))
        .route("/api/admin/log", get(moderation_log))
        .route("/api/admin/dashboard", get(dashboard))
        .route("/api/admin/overview", get(overview))
        .route("/api/admin/flags", get(list_flags).put(set_flag))
        .route("/api/flags", get(public_flags))
        .route("/api/csp-report", post(crate::csp_report::csp_report))
        .route("/api/client-errors", post(crate::client_errors::client_errors))
        .route("/api/photos/{id}/report", post(report_photo))
        .route("/api/series/{slug}/report", post(report_series))
        .route("/api/admin/broadcasts", get(list_broadcasts).post(create_broadcast))
        .route("/api/admin/broadcasts/recipients", get(search_recipients))
        .route("/api/admin/broadcasts/test", post(test_broadcast))
        .route("/api/admin/broadcasts/{id}/recipients", get(broadcast_recipients))
        .route("/api/dsa/notices", post(dsa_notice))
        .route("/api/dsa/complaints", post(dsa_complaint))
        .route("/api/admin/notices", get(notice_queue))
        .route("/api/admin/notices/{id}", post(decide_on_notice))
        .route("/api/admin/complaints", get(complaint_queue))
        .route("/api/admin/complaints/{id}", post(decide_on_complaint))
        .route("/api/admin/transparency", get(transparency))
        .route("/api/admin/legal", get(legal_overview))
        .route("/api/admin/legal/takedowns", post(create_takedown))
        .route("/api/admin/legal/takedowns/{id}", post(takedown_action))
        .route("/api/admin/legal/holds", get(hold_list).post(hold_place))
        .route("/api/admin/requisitions", get(requisition_list).post(requisition_create))
        .route("/api/admin/requisitions/{id}", get(requisition_get).put(requisition_update))
        .route("/api/admin/requisitions/{id}/files", post(requisition_file_upload))
        .route("/api/admin/requisitions/{id}/export", post(requisition_export))
        .route("/api/admin/requisition-files/{id}", get(requisition_file_download))
}

fn ok() -> Response {
    Json(json!({ "ok": true })).into_response()
}

fn object(v: &Value) -> Result<&Map<String, Value>, Error> {
    v.as_object().ok_or_else(|| Error::invalid(&[], "Invalid input: expected object"))
}

/// `z.string().max(n).nullish()`: absent or null → `None`.
fn nullish_string(obj: &Map<String, Value>, key: &str, max: usize) -> Result<Option<String>, Error> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if js_len(s) <= max => Ok(Some(s.clone())),
        Some(Value::String(_)) => Err(Error::invalid(&[key], format!("Too big: expected string to have <={max} characters"))),
        Some(_) => Err(Error::invalid(&[key], "Invalid input: expected string")),
    }
}

/// `z.enum([...])`.
fn one_of<'a>(obj: &'a Map<String, Value>, key: &str, options: &[&str]) -> Result<&'a str, Error> {
    obj.get(key)
        .and_then(Value::as_str)
        .filter(|s| options.contains(s))
        .ok_or_else(|| Error::invalid(&[key], format!("Invalid option: expected one of {}", options.iter().map(|o| format!("\"{o}\"")).collect::<Vec<_>>().join("|"))))
}

/// `{ items }`: the queue; `?view=done` for the handled reports, anything else is the open queue.
async fn report_queue(State(p): State<AppState>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> ApiResult {
    let user = require_admin(&p, &headers).await?;
    let open = q.get("view").map(String::as_str) != Some("done");
    Ok(Json(json!({ "items": m::list_report_queue(&p, open, &user.id).await? })).into_response())
}

/// Settles all the open reports of a photo.
async fn decide_on_photo(State(p): State<AppState>, Path(photo_id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let decision = one_of(obj, "decision", &["dismiss", "remove", "suspend_series", "ban_creator"])?;
    let note = nullish_string(obj, "note", MAX_NOTE)?;
    let facts = nullish_string(obj, "facts", crate::dsa::MAX_FACTS)?;
    m::decide_on_photo(&p, &admin.id, &photo_id, PhotoDecision::parse(decision).expect("validated"), note.as_deref(), facts.as_deref()).await?;
    Ok(ok())
}

/// `{ items }`: the collection reports; `?view=done` for the handled ones, anything else is the open queue.
async fn series_report_queue(State(p): State<AppState>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> ApiResult {
    require_admin(&p, &headers).await?;
    let open = q.get("view").map(String::as_str) != Some("done");
    Ok(Json(json!({ "items": m::list_series_report_queue(&p, open).await? })).into_response())
}

/// Settles all the open reports of a collection.
async fn decide_on_series(State(p): State<AppState>, Path(series_id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let decision = one_of(obj, "decision", &["dismiss", "suspend_series", "ban_creator"])?;
    let note = nullish_string(obj, "note", MAX_NOTE)?;
    let facts = nullish_string(obj, "facts", crate::dsa::MAX_FACTS)?;
    m::decide_on_series(&p, &admin.id, &series_id, SeriesDecision::parse(decision).expect("validated"), note.as_deref(), facts.as_deref()).await?;
    Ok(ok())
}

/// Decides on a photo added to a live collection: `{ action: "approve" | "reject", note? }`.
async fn decide_on_pending_photo(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let action = one_of(obj, "action", &["approve", "reject"])?;
    let note = nullish_string(obj, "note", MAX_NOTE)?;
    if action == "approve" {
        m::approve_photo(&p, &admin.id, &id, note.as_deref()).await?;
    } else {
        m::reject_photo(&p, &admin.id, &id, note.as_deref()).await?;
    }
    Ok(ok())
}

/// Shows a hidden photo again. The body is optional: anything that is not JSON counts as `{}`.
async fn restore_photo(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = optional_json_body(&body)?;
    let note = nullish_string(object(&v)?, "note", MAX_NOTE)?;
    m::restore_photo(&p, &admin.id, &id, note.as_deref()).await?;
    Ok(ok())
}

/// Moderators: the people depicted in a collection and their releases (metadata only, never the files).
async fn series_depicted(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    require_admin(&p, &headers).await?;
    let people = catalog::model_releases::list_depicted_for_moderation(&p, &id).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(json!({ "people": people }))).into_response())
}

/// Moderators: opens a model release with a reason (POST: the reason never lands in a URL). Journaled before the file is
/// decrypted in memory; answered as a download nothing may cache or sniff.
async fn open_release(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let reason = match object(&v)?.get("reason") {
        Some(Value::String(r)) if js_len(r) <= 1000 => r.clone(),
        Some(Value::String(_)) => return Err(Error::invalid(&["reason"], "Too big: expected string to have <=1000 characters")),
        Some(_) => return Err(Error::invalid(&["reason"], "Invalid input: expected string")),
        None => return Err(Error::invalid(&["reason"], "Invalid input: expected string, received undefined")),
    };
    let opened = catalog::model_releases::open_release(&p, &admin.id, &id, &reason).await?;
    let len = opened.body.len().to_string();
    Ok((
        [
            (header::CONTENT_TYPE, opened.mime_type),
            (header::CONTENT_LENGTH, len),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{}\"", opened.filename)),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        opened.body,
    )
        .into_response())
}

async fn series_action(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let action = one_of(obj, "action", &["suspend", "restore", "approve", "reject"])?;
    let note = nullish_string(obj, "note", MAX_NOTE)?;
    let note = note.as_deref();
    match action {
        "suspend" => m::suspend_series(&p, &admin.id, &id, note).await?,
        "restore" => m::restore_series(&p, &admin.id, &id, note).await?,
        "approve" => m::approve_series(&p, &admin.id, &id, note).await?,
        _ => m::reject_series(&p, &admin.id, &id, note).await?,
    }
    Ok(ok())
}

/// `searchParams.get(key)`: the first value of a query parameter.
fn first_param(raw: Option<&str>, key: &str) -> Option<String> {
    url::form_urlencoded::parse(raw.unwrap_or("").as_bytes()).find(|(k, _)| k == key).map(|(_, v)| v.into_owned())
}

/// Every account, newest first (`?q=` username or email, `?banned=1` for the banned ones only, `?skip=n` for the next
/// page).
async fn search_users(State(p): State<AppState>, headers: HeaderMap, RawQuery(raw): RawQuery) -> ApiResult {
    require_admin(&p, &headers).await?;
    let query = first_param(raw.as_deref(), "q").unwrap_or_default();
    let banned = first_param(raw.as_deref(), "banned").as_deref() == Some("1");
    // `Number(p.get("skip")) || 0`: NaN and 0 give 0; Prisma refuses a skip that is not an integer.
    let skip = match first_param(raw.as_deref(), "skip").map(|s| platform::http::js_number(&s)) {
        None | Some(None) => 0.0,
        Some(Some(n)) if n.is_nan() || n == 0.0 => 0.0,
        Some(Some(n)) => n.max(0.0),
    };
    if !skip.is_finite() || skip.fract() != 0.0 {
        return Err(Error::internal("Invalid value for argument `skip`: expected an integer."));
    }
    Ok(Json(m::search_users(&p, &query, banned, skip as i64).await?).into_response())
}

/// Who one broadcast was sent to, and whether each copy left. Super admin only.
async fn broadcast_recipients(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    require_super_admin(&p, &headers).await?;
    Ok(Json(json!({ "recipients": broadcasts::broadcast_recipients(&p, &id).await? })).into_response())
}

async fn user_action(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let action = one_of(obj, "action", &["ban", "unban"])?;
    let note = nullish_string(obj, "note", MAX_NOTE)?;
    if action == "ban" {
        m::ban_user(&p, &admin.id, &id, note.as_deref()).await?;
    } else {
        m::unban_user(&p, &admin.id, &id, note.as_deref()).await?;
    }
    Ok(ok())
}

async fn moderation_log(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_admin(&p, &headers).await?;
    Ok(Json(json!({ "log": m::list_moderation_log(&p).await? })).into_response())
}

async fn dashboard(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_admin(&p, &headers).await?;
    Ok(Json(crate::admin_dashboard::admin_dashboard(&p).await?).into_response())
}

/// `betaCounts` (src/server/beta.ts) and `pendingAccessCount` (src/server/access-requests.ts) are one-line counts:
/// reproduced here so the overview does not wait for the engagement and identity crates.
async fn beta_counts(p: &Platform) -> Result<(i64, i64), Error> {
    Ok(sqlx::query_as(
        r#"SELECT (SELECT count(*) FROM "AccessRequest" WHERE "status" = 'PENDING'), (SELECT count(*) FROM "Feedback" WHERE "status" = 'OPEN')"#,
    )
    .fetch_one(&p.pool)
    .await?)
}

/// Counters, takedowns and the review queue of the moderation panel. Budget requests (TEST_BUDGET=1) are decided by the
/// super admin only: other moderators don't see the tab.
async fn overview(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_admin(&p, &headers).await?;
    let super_admin = is_super_admin(&p, &user.email);
    let budgets = p.settings.test_budget_enabled() && super_admin;
    let counts = m::moderation_counts(&p).await?;
    let (access_requests, feedback) = beta_counts(&p).await?;
    let takedowns = m::list_takedowns(&p, &user.id).await?;
    let pending_series = m::list_pending_series(&p, &user.id).await?;
    let pending_photos = m::list_pending_photos(&p, &user.id).await?;
    let pending_access: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "AccessRequest" WHERE "status" = 'PENDING'"#).fetch_one(&p.pool).await?;
    let pending_budget = if budgets { Some(economy::test_budget::pending_budget_count(&p).await?) } else { None };
    let mut all = serde_json::to_value(&counts).expect("serializable");
    let map = all.as_object_mut().expect("object");
    map.insert("accessRequests".into(), json!(access_requests));
    map.insert("feedback".into(), json!(feedback));
    for (k, v) in crate::dsa::dsa_counts(&p).await? {
        map.insert(k.into(), json!(v));
    }
    map.insert("pendingAccess".into(), json!(pending_access));
    map.insert("pendingBudget".into(), json!(pending_budget));
    Ok(Json(json!({ "counts": all, "takedowns": takedowns, "pendingSeries": pending_series, "pendingPhotos": pending_photos, "budgets": budgets, "superAdmin": super_admin })).into_response())
}

async fn list_flags(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_admin(&p, &headers).await?;
    Ok(Json(json!({ "flags": p.flags.list().await? })).into_response())
}

async fn set_flag(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let key = obj.get("key").and_then(Value::as_str).ok_or_else(|| Error::invalid(&["key"], "Invalid input: expected string"))?;
    let enabled = obj.get("enabled").and_then(Value::as_bool).ok_or_else(|| Error::invalid(&["enabled"], "Invalid input: expected boolean"))?;
    let flag = Flag::from_key(key).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "Unknown feature."))?;
    p.flags.set(&admin.id, flag, enabled, p.now()).await?;
    Ok(Json(json!({ "flags": p.flags.list().await? })).into_response())
}

/// Public: the UI reads it to hide what is switched off. Never cached, so a switch shows up on the next poll.
async fn public_flags(State(p): State<AppState>) -> ApiResult {
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(p.flags.state_json().await?)).into_response())
}

/// A member reports a photo they own.
async fn report_photo(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let reason = one_of(obj, "reason", &REPORT_REASONS)?.to_string();
    let details = nullish_string(obj, "details", MAX_REPORT_DETAILS)?;
    Ok(Json(m::report_photo(&p, &user.id, &id, &reason, details.as_deref()).await?).into_response())
}

/// A member reports a whole collection, owned or not.
async fn report_series(State(p): State<AppState>, Path(slug): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let reason = one_of(obj, "reason", &REPORT_REASONS)?.to_string();
    let details = nullish_string(obj, "details", MAX_REPORT_DETAILS)?;
    Ok(Json(m::report_series(&p, &user.id, &slug, &reason, details.as_deref()).await?).into_response())
}

/// History of the emails sent to members, and how many members each audience reaches. Super admin only.
async fn list_broadcasts(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_super_admin(&p, &headers).await?;
    let list = broadcasts::list_broadcasts(&p).await?;
    let counts = broadcasts::audience_counts(&p).await?;
    Ok(Json(json!({ "broadcasts": list, "counts": counts })).into_response())
}

/// Records the broadcast, answers with the recipient count, then sends the messages in the background (`after()`).
async fn create_broadcast(State(p): State<AppState>, headers: HeaderMap, body: CappedBody<BROADCAST_BODY_MAX_BYTES>) -> ApiResult {
    let admin = require_super_admin(&p, &headers).await?;
    let input = parse_broadcast_body(&json_body(&body)?)?;
    let (broadcast, recipients) = broadcasts::create_broadcast(&p, &admin.id, &input).await?;
    let count = recipients.len();
    let id = broadcast.id.clone();
    let platform = p.clone();
    tokio::spawn(async move {
        if let Err(e) = broadcasts::deliver_broadcast(&platform, &broadcast.id, &platform::shutdown::is_stopping).await {
            eprintln!("[broadcast {}] {e:?}", broadcast.id);
        }
    });
    Ok(Json(json!({ "id": id, "recipients": count })).into_response())
}

/// Members that can be picked as recipients, by username or email (newest first without a query).
async fn search_recipients(State(p): State<AppState>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> ApiResult {
    require_super_admin(&p, &headers).await?;
    let query = q.get("q").map(String::as_str).unwrap_or("");
    Ok(Json(json!({ "users": broadcasts::search_recipients(&p, query).await? })).into_response())
}

/// Sends the draft to the super admin's own address, to check how it looks.
async fn test_broadcast(State(p): State<AppState>, headers: HeaderMap, body: CappedBody<BROADCAST_BODY_MAX_BYTES>) -> ApiResult {
    let admin = require_super_admin(&p, &headers).await?;
    let input = parse_broadcast_body(&json_body(&body)?)?;
    let me = Recipient { email: admin.email.clone(), username: admin.username.clone(), locale: admin.locale.clone() };
    broadcasts::send_broadcast_test(&p, &me, &input).await?;
    Ok(Json(json!({ "to": admin.email })).into_response())
}

/* ---------- Digital Services Act (src/app/api/dsa, src/app/api/admin/notices, src/app/api/admin/complaints) ---------- */

/// `z.string().max(n)` (required).
fn string_max<'a>(obj: &'a Map<String, Value>, key: &str, max: usize) -> Result<&'a str, Error> {
    match obj.get(key) {
        Some(Value::String(s)) if js_len(s) <= max => Ok(s),
        Some(Value::String(_)) => Err(Error::invalid(&[key], format!("Too big: expected string to have <={max} characters"))),
        _ => Err(Error::invalid(&[key], "Invalid input: expected string")),
    }
}

/// `z.string().min(1)` on top of [`string_max`].
fn non_empty<'a>(key: &str, s: &'a str) -> Result<&'a str, Error> {
    if s.is_empty() {
        return Err(Error::invalid(&[key], "Too small: expected string to have >=1 characters"));
    }
    Ok(s)
}

/// `isAppOrigin`: the DSA public forms need no session, so the Origin header is required and must be the site itself
/// (APP_URL; the Host header when APP_URL is unset).
fn require_origin(p: &Platform, headers: &HeaderMap) -> Result<(), Error> {
    let forbidden = || Error::msg(ErrorCode::FORBIDDEN_ORIGIN, "Origin not allowed");
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()).ok_or_else(forbidden)?;
    let got = url::Url::parse(origin).map_err(|_| forbidden())?;
    let ok = match p.settings.var("APP_URL") {
        Some(app) => url::Url::parse(app).map(|a| a.origin() == got.origin()).unwrap_or(false),
        None => {
            let host = got.host_str().map(|h| match got.port() { Some(port) => format!("{h}:{port}"), None => h.to_string() });
            host.is_some() && host.as_deref() == headers.get(header::HOST).and_then(|v| v.to_str().ok())
        }
    };
    if ok { Ok(()) } else { Err(forbidden()) }
}

/// DSA art. 16: anyone, with or without an account, reports illegal content. Same-origin required, rate limit per address.
async fn dsa_notice(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    // Flag dsa off: the endpoint does not exist.
    if !p.flags.is_enabled(platform::Flag::Dsa).await? {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    require_origin(&p, &headers)?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let target_type = one_of(obj, "targetType", &crate::dsa::NOTICE_TARGETS)?.to_string();
    // z.string().trim().min(1).max(200)
    let target_id = platform::text::js_trim(string_max(obj, "targetId", 200)?);
    non_empty("targetId", target_id)?;
    let location = nullish_string(obj, "location", crate::dsa::MAX_LOCATION)?;
    let reason = one_of(obj, "reason", &crate::dsa::NOTICE_REASONS)?.to_string();
    let explanation = string_max(obj, "explanation", crate::dsa::MAX_EXPLANATION)?.to_string();
    let name = nullish_string(obj, "name", crate::dsa::MAX_NAME)?;
    let email = nullish_string(obj, "email", 254)?;
    if obj.get("goodFaith") != Some(&Value::Bool(true)) {
        return Err(Error::invalid(&["goodFaith"], "Confirm that your report is accurate and made in good faith."));
    }
    let input = crate::dsa::NoticeInput { target_type, target_id: target_id.to_string(), location, reason, explanation, name, email, good_faith: true };
    let user = platform::auth::current_user(&p, &headers).await?;
    let ip = platform::ratelimit::limit_ip(&headers);
    let receipt = crate::dsa::submit_notice(&p, &input, &ip, user.as_ref().map(|u| u.id.as_str()), platform::i18n::locale_of(&headers)).await?;
    Ok(Json(receipt).into_response())
}

/// DSA art. 20: contests a decision with the link of its e-mail (`kind` s = statement, n = notice). No session needed.
async fn dsa_complaint(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    if !p.flags.is_enabled(platform::Flag::Dsa).await? {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    require_origin(&p, &headers)?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let kind = one_of(obj, "kind", &["s", "n"])?;
    let id = non_empty("id", string_max(obj, "id", 100)?)?;
    let token = non_empty("token", string_max(obj, "token", 200)?)?;
    let text = string_max(obj, "body", crate::dsa::MAX_COMPLAINT)?;
    let receipt = crate::dsa::submit_complaint(&p, kind, id, token, text, &platform::ratelimit::limit_ip(&headers)).await?;
    Ok(Json(receipt).into_response())
}

/// `{ items }`: notices; `?view=done` for the decided ones, anything else is the open queue.
async fn notice_queue(State(p): State<AppState>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> ApiResult {
    require_admin(&p, &headers).await?;
    let open = q.get("view").map(String::as_str) != Some("done");
    Ok(Json(json!({ "items": crate::dsa::list_notices(&p, open).await? })).into_response())
}

/// Decides on a notice: `{ decision, ground?, clause?, facts?, note? }`.
async fn decide_on_notice(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let decision = one_of(obj, "decision", &crate::dsa::DSA_DECISIONS)?.to_string();
    let ground = match obj.get("ground") {
        None | Some(Value::Null) => None,
        Some(_) => Some(one_of(obj, "ground", &crate::dsa::DECISION_GROUNDS)?.to_string()),
    };
    let input = crate::dsa::NoticeDecisionInput {
        decision,
        ground,
        clause: nullish_string(obj, "clause", crate::dsa::MAX_CLAUSE)?,
        facts: nullish_string(obj, "facts", crate::dsa::MAX_FACTS)?,
        note: nullish_string(obj, "note", MAX_NOTE)?,
    };
    crate::dsa::decide_on_notice(&p, &admin.id, &id, &input).await?;
    Ok(ok())
}

/// `{ items }`: internal complaints; `?view=done` for the decided ones.
/// DSA transparency report (art. 15 and 24): `?from=YYYY-MM-DD&to=YYYY-MM-DD` (both included, UTC), the previous calendar
/// year by default. Counts and durations only.
async fn transparency(State(p): State<AppState>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> ApiResult {
    require_admin(&p, &headers).await?;
    let period = crate::dsa_transparency::parse_period(q.get("from").map(String::as_str), q.get("to").map(String::as_str), p.now())?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(crate::dsa_transparency::transparency_report(&p, period).await?)).into_response())
}

async fn complaint_queue(State(p): State<AppState>, headers: HeaderMap, Query(q): Query<HashMap<String, String>>) -> ApiResult {
    require_admin(&p, &headers).await?;
    let open = q.get("view").map(String::as_str) != Some("done");
    Ok(Json(json!({ "items": crate::dsa::list_complaints(&p, open).await? })).into_response())
}

/// Upholds or reverses the contested decision: `{ outcome: "UPHELD" | "REVERSED", note }`.
async fn decide_on_complaint(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let outcome = one_of(obj, "outcome", &["UPHELD", "REVERSED"])?.to_string();
    let note = string_max(obj, "note", crate::dsa::MAX_FACTS)?.to_string();
    let restored = crate::dsa::decide_on_complaint(&p, &admin.id, &id, &outcome, &note).await?;
    Ok(Json(json!({ "ok": true, "restored": restored })).into_response())
}

/* ---------- Authorities (src/app/api/admin/legal, src/app/api/admin/requisitions, src/app/api/admin/requisition-files) ---------- */

/// `z.boolean().optional()`.
fn optional_bool(obj: &Map<String, Value>, key: &str) -> Result<bool, Error> {
    match obj.get(key) {
        None => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(Error::invalid(&[key], "Invalid input: expected boolean")),
    }
}

/// `z.array(z.string().max(max_len)).max(max_items)` with a default of `[]`.
fn string_array(obj: &Map<String, Value>, key: &str, max_len: usize, max_items: usize, allowed: Option<&[&str]>) -> Result<Vec<String>, Error> {
    match obj.get(key) {
        None => Ok(Vec::new()),
        Some(Value::Array(items)) => {
            if items.len() > max_items {
                return Err(Error::invalid(&[key], format!("Too big: expected array to have <={max_items} items")));
            }
            items
                .iter()
                .map(|v| match v.as_str() {
                    Some(s) if allowed.is_some_and(|a| !a.contains(&s)) => Err(Error::invalid(&[key], "Invalid option")),
                    Some(s) if js_len(s) <= max_len => Ok(s.to_string()),
                    Some(_) => Err(Error::invalid(&[key], format!("Too big: expected string to have <={max_len} characters"))),
                    None => Err(Error::invalid(&[key], "Invalid input: expected string")),
                })
                .collect()
        }
        Some(_) => Err(Error::invalid(&[key], "Invalid input: expected array, received object")),
    }
}

/// `GET /api/admin/legal`: takedowns (any moderator), and whether this moderator may open the register (`access`).
async fn legal_overview(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_admin(&p, &headers).await?;
    let (register, fallback, missing) = requisition_access(&p, &user);
    let counts = crate::legal::legal_counts(&p).await?;
    let takedowns = crate::legal::list_takedowns(&p).await?;
    Ok(Json(json!({ "access": { "register": register, "fallback": fallback, "missing": missing }, "counts": counts, "takedowns": takedowns, "pharosUrl": crate::legal::PHAROS_URL })).into_response())
}

/// Emergency takedown of a photo, a collection or an account.
async fn create_takedown(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let target_type = one_of(obj, "targetType", &crate::legal::TAKEDOWN_TARGETS)?.to_string();
    let reference = non_empty("ref", string_max(obj, "ref", 200)?)?.to_string();
    let ground = one_of(obj, "ground", &crate::legal::TAKEDOWN_GROUNDS)?.to_string();
    let input = crate::legal::TakedownInput {
        target_type,
        reference,
        ground,
        requisition_id: nullish_string(obj, "requisitionId", 40)?,
        facts: string_max(obj, "facts", 1000)?.to_string(),
        note: nullish_string(obj, "note", 300)?,
        confidential: optional_bool(obj, "confidential")?,
        confidential_reason: nullish_string(obj, "confidentialReason", crate::legal::MAX_REASON)?,
        notify_after: nullish_string(obj, "notifyAfter", 40)?,
        notify_condition: nullish_string(obj, "notifyCondition", crate::legal::MAX_REASON)?,
    };
    let (id, sent) = crate::legal::emergency_takedown(&p, &admin.id, &input).await?;
    Ok(Json(json!({ "id": id, "statementSent": sent })).into_response())
}

/// `{ action: "send_statement" }` (any moderator) or `{ action: "lift", note }` (super admin).
async fn takedown_action(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    match one_of(obj, "action", &["lift", "send_statement"])? {
        "send_statement" => crate::legal::send_deferred_statement(&p, &admin.id, &id).await?,
        _ => {
            let note = string_max(obj, "note", 300)?.to_string();
            let user = require_requisition_access(&p, &headers).await?;
            crate::legal::lift_takedown(&p, &user.id, &id, Some(&note)).await?;
        }
    }
    Ok(ok())
}

/// `{ items }`: legal holds, active ones first (super admin).
async fn hold_list(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_requisition_access(&p, &headers).await?;
    Ok(Json(json!({ "items": crate::legal::list_holds(&p).await? })).into_response())
}

/// Places a legal hold: `{ entityType, ref, reason, requisitionId? }`.
async fn hold_place(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_requisition_access(&p, &headers).await?;
    let v = json_body(&body)?;
    let obj = object(&v)?;
    let input = crate::legal::HoldInput {
        entity_type: one_of(obj, "entityType", &crate::legal::HOLD_ENTITIES)?.to_string(),
        reference: non_empty("ref", string_max(obj, "ref", 200)?)?.to_string(),
        reason: string_max(obj, "reason", crate::legal::MAX_REASON)?.to_string(),
        requisition_id: nullish_string(obj, "requisitionId", 40)?,
        takedown_id: None,
    };
    Ok(Json(json!({ "id": crate::legal::place_hold(&p, &admin.id, &input).await? })).into_response())
}

/// The body of `POST /api/admin/requisitions` and `PUT /api/admin/requisitions/{id}` (`requisitionBody`).
fn requisition_body(body: &CappedBody) -> Result<crate::legal::RequisitionInput, Error> {
    use crate::legal::{MAX_ACCOUNTS, MAX_SHORT, MAX_TEXT, REQUESTED_DATA, REQUISITION_STATUSES};
    let v = json_body(body)?;
    let obj = object(&v)?;
    let status = match obj.get("status") {
        None => None,
        Some(_) => Some(one_of(obj, "status", &REQUISITION_STATUSES)?.to_string()),
    };
    Ok(crate::legal::RequisitionInput {
        authority: string_max(obj, "authority", MAX_SHORT)?.to_string(),
        reference: string_max(obj, "reference", MAX_SHORT)?.to_string(),
        received_at: string_max(obj, "receivedAt", 40)?.to_string(),
        subject: string_max(obj, "subject", MAX_TEXT)?.to_string(),
        data_concerned: match obj.get("dataConcerned") {
            None => String::new(),
            Some(_) => string_max(obj, "dataConcerned", MAX_TEXT)?.to_string(),
        },
        accounts: string_array(obj, "accounts", 200, MAX_ACCOUNTS, None)?,
        conversations: string_array(obj, "conversations", 40, crate::legal::MAX_CONVERSATIONS, None)?,
        requested: string_array(obj, "requested", 100, REQUESTED_DATA.len(), Some(&REQUESTED_DATA))?,
        deadline: nullish_string(obj, "deadline", 40)?,
        confidential: optional_bool(obj, "confidential")?,
        response_text: nullish_string(obj, "responseText", MAX_TEXT)?,
        responded_at: nullish_string(obj, "respondedAt", 40)?,
        status,
    })
}

/// `{ items }`: the register (super admin).
async fn requisition_list(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let admin = require_requisition_access(&p, &headers).await?;
    Ok(Json(json!({ "items": crate::legal::list_requisitions(&p, &admin.id).await? })).into_response())
}

/// Records a requisition; the accounts it names are put under a legal hold.
async fn requisition_create(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_requisition_access(&p, &headers).await?;
    let input = requisition_body(&body)?;
    Ok(Json(json!({ "id": crate::legal::create_requisition(&p, &admin.id, &input).await? })).into_response())
}

/// One requisition (every view journaled).
async fn requisition_get(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let admin = require_requisition_access(&p, &headers).await?;
    Ok(Json(crate::legal::get_requisition(&p, &admin.id, &id).await?).into_response())
}

/// Updates a requisition.
async fn requisition_update(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_requisition_access(&p, &headers).await?;
    let input = requisition_body(&body)?;
    crate::legal::update_requisition(&p, &admin.id, &id, &input).await?;
    Ok(ok())
}

/// Attaches a file (multipart `file`: PDF, JPEG or PNG, 20 MB at most).
async fn requisition_file_upload(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: Body) -> ApiResult {
    let admin = require_requisition_access(&p, &headers).await?;
    let choose = || Error::msg(ErrorCode::INVALID_INPUT, "Choose a file.");
    // Read capped (the file plus the multipart envelope); past it, the same refusal as a too large file.
    let too_large = || Error::msg(ErrorCode::INVALID_INPUT, "File is empty or too large (20 MB maximum).");
    let max = catalog::storage::MAX_LEGAL_FILE_BYTES + catalog::upload_body::MULTIPART_ENVELOPE_BYTES;
    let body = catalog::upload_body::read_upload(&headers, body, max, too_large).await?;
    let content_type = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let boundary = multer::parse_boundary(content_type).map_err(|_| choose())?;
    let stream = futures_util::stream::once(async move { Ok::<Bytes, std::io::Error>(body) });
    let mut multipart = multer::Multipart::new(stream, boundary);
    let mut file: Option<(String, Bytes)> = None;
    while let Some(field) = multipart.next_field().await.map_err(|_| choose())? {
        if field.name() == Some("file") && file.is_none() {
            let Some(name) = field.file_name().map(str::to_string) else { continue };
            file = Some((name, field.bytes().await.map_err(|_| choose())?));
        }
    }
    let (name, data) = file.filter(|(_, d)| !d.is_empty()).ok_or_else(choose)?;
    if data.len() > catalog::storage::MAX_LEGAL_FILE_BYTES {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "File is empty or too large (20 MB maximum)."));
    }
    Ok(Json(json!({ "id": crate::legal::add_requisition_file(&p, &admin.id, &id, &name, data.to_vec()).await? })).into_response())
}

/// Builds and downloads the package for the authority (its SHA-256 also in `X-Content-SHA256`).
async fn requisition_export(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let admin = require_requisition_access(&p, &headers).await?;
    let out = crate::legal::export_requisition(&p, &admin.id, &id).await?;
    let mut res = out.bytes.into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, "application/json; charset=utf-8".parse().expect("header"));
    h.insert(header::CONTENT_DISPOSITION, format!("attachment; filename=\"{}\"", out.file_name).parse().map_err(|_| Error::internal("file name"))?);
    h.insert("x-content-sha256", out.sha256.parse().expect("hex"));
    h.insert(header::CACHE_CONTROL, "no-store".parse().expect("header"));
    h.insert("x-content-type-options", "nosniff".parse().expect("header"));
    Ok(res)
}

/// A file of the register: always downloaded, never rendered; every download is journaled.
async fn requisition_file_download(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let admin = require_requisition_access(&p, &headers).await?;
    let (name, key, data) = crate::legal::requisition_file(&p, &admin.id, &id).await?;
    let ascii: String = name.chars().map(|c| if (' '..='~').contains(&c) && c != '"' && c != '\\' { c } else { '_' }).collect();
    let encoded = url::form_urlencoded::byte_serialize(name.as_bytes()).collect::<String>().replace('+', "%20");
    let mut res = data.into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, catalog::storage::legal_content_type(&key).parse().expect("header"));
    h.insert(header::CONTENT_DISPOSITION, format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}").parse().map_err(|_| Error::internal("file name"))?);
    h.insert(header::CACHE_CONTROL, "no-store".parse().expect("header"));
    h.insert("x-content-type-options", "nosniff".parse().expect("header"));
    Ok(res)
}
