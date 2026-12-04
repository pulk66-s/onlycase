//! HTTP routes of the economy, with the same contract as the Next.js routes they replace. The order of checks of each
//! handler is the one of its Next.js twin (flag, then session, then rate limit, then headers and body): which error wins
//! when several apply is part of the contract.

use std::time::Duration;

use axum::extract::{Path, RawQuery, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use platform::auth::require_user;
use platform::http::{as_int, json_body};
use platform::request_body::CappedBody;
use platform::{AppState, Error, ErrorCode, Flag};
use serde_json::{json, Value};

use crate::decraft::{DecraftItem, MAX_DECRAFT_ITEMS};
use crate::payments::CheckoutResult;
use crate::purchases::CreatePurchase;
use crate::Economy;

type ApiResult = Result<Response, Error>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/cases/{slug}/open", post(open_cases))
        .route("/api/cases/{slug}/craft", post(craft_case))
        .route("/api/decraft", post(decraft))
        .route("/api/series/{slug}/collection", get(collection))
        .route("/api/fairness", get(fairness))
        .route("/api/fairness/client-seed", put(set_client_seed))
        .route("/api/fairness/rotate", post(rotate_seed))
        .route("/api/fairness/seeds/{id}/verify", get(verify_seed))
        .route("/api/trades", get(list_trades).post(create_offer))
        .route("/api/trades/{id}", post(answer_offer))
        .route("/api/trades/partners", get(trade_partners))
        .route("/api/trades/pending", get(pending_trades))
        .route("/api/trades/settings", put(trade_settings))
        .route("/api/cases/{slug}/stats", get(case_stats))
        .route("/api/me/invoices", get(my_invoices))
        .route("/api/me/invoices/{id}", get(my_invoice))
        .route("/api/me/test-budget", get(my_test_budget).post(request_test_budget))
        .route("/api/admin/budget-requests", get(budget_requests))
        .route("/api/admin/budget-requests/{id}", post(decide_budget_request))
        .route("/api/me/alerts", put(set_spend_alerts))
}

/// `new URL(req.url).searchParams.get(name)`: the first value of a query parameter, decoded.
fn search_param(query: &Option<String>, name: &str) -> Option<String> {
    url::form_urlencoded::parse(query.as_deref().unwrap_or("").as_bytes()).find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
}

/// `z.string().min(min).max(max)` (lengths in UTF-16 code units, like JavaScript).
fn string_in(v: Option<&Value>, path: &str, min: usize, max: usize) -> Result<String, Error> {
    let s = v.and_then(Value::as_str).ok_or_else(|| Error::invalid(&[path], "Invalid input: expected string"))?;
    let len = platform::text::js_len(s);
    if len < min || len > max {
        return Err(Error::invalid(&[path], "Invalid string length"));
    }
    Ok(s.to_string())
}

fn idempotency_key(headers: &HeaderMap) -> Result<String, Error> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .ok_or_else(|| Error::msg(ErrorCode::IDEMPOTENCY_CONFLICT, "Missing Idempotency-Key header"))
}

/// Buys and opens 1 or 10 cases. The Idempotency-Key header is required: replaying the same request returns the same
/// result without paying or drawing again.
async fn open_cases(State(p): State<AppState>, Path(slug): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let eco = Economy::new(p.clone());
    p.flags.require(Flag::Purchases).await?;
    let user = require_user(&p, &headers).await?;
    eco.limit_openings(&user.id).await?;
    let key = idempotency_key(&headers)?;
    let quantity = match as_int(&json_body(&body)?["quantity"]) {
        Some(q @ (1 | 10)) => q as i32,
        _ => return Err(Error::invalid(&["quantity"], "Invalid input")),
    };
    let provider = eco.payment_provider_name()?;
    let purchase = eco.create_purchase(CreatePurchase { user_id: &user.id, case_slug: &slug, quantity, idempotency_key: &key, provider }).await?;
    Ok(match eco.checkout(&purchase).await? {
        CheckoutResult::Fulfilled(result) => Json(result).into_response(),
        CheckoutResult::Redirect { url } => (StatusCode::ACCEPTED, Json(json!({ "redirectUrl": url }))).into_response(),
    })
}

/// Crafts a case: spends the collection's shards to open it once for free. Idempotent like a purchase.
async fn craft_case(State(p): State<AppState>, Path(slug): Path<String>, headers: HeaderMap) -> ApiResult {
    let eco = Economy::new(p.clone());
    p.flags.require(Flag::Craft).await?;
    let user = require_user(&p, &headers).await?;
    eco.limit_openings(&user.id).await?;
    let key = idempotency_key(&headers)?;
    Ok(Json(eco.craft_case(&user.id, &slug, &key).await?).into_response())
}

/// `z.object({ items: z.array(z.object({ photoId: z.string().min(1).max(40), count: z.int().min(1).max(200) })).min(1).max(200) })`
fn decraft_items(body: &Value) -> Option<Vec<DecraftItem>> {
    let items = body.get("items")?.as_array()?;
    if items.is_empty() || items.len() > MAX_DECRAFT_ITEMS as usize {
        return None;
    }
    items
        .iter()
        .map(|item| {
            let photo_id = item.get("photoId")?.as_str()?;
            let count = as_int(item.get("count")?)?;
            ((1..=40).contains(&platform::text::js_len(photo_id)) && (1..=MAX_DECRAFT_ITEMS).contains(&count))
                .then(|| DecraftItem { photo_id: photo_id.to_string(), count })
        })
        .collect()
}

/// Decrafts spare copies: `items` lists, per photo, how many copies to turn into shards (the last copy always stays).
async fn decraft(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let eco = Economy::new(p.clone());
    p.flags.require(Flag::Decraft).await?;
    let user = require_user(&p, &headers).await?;
    eco.rate_limit(&format!("decraft:{}", user.id), 30, Duration::from_secs(60)).await?;
    let items = decraft_items(&json_body(&body)?).ok_or_else(|| Error::invalid(&["items"], "Invalid input"))?;
    Ok(Json(eco.decraft(&user.id, &items).await?).into_response())
}

async fn collection(State(p): State<AppState>, Path(slug): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(Economy::new(p).get_collection(&user.id, &slug).await?).into_response())
}

async fn fairness(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(Economy::new(p).fairness_state(&user.id).await?).into_response())
}

async fn set_client_seed(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let body = json_body(&body)?;
    let client_seed = body.get("clientSeed").and_then(Value::as_str).ok_or_else(|| Error::invalid(&["clientSeed"], "Invalid input: expected string"))?;
    Economy::new(p).set_client_seed(&user.id, client_seed).await?;
    Ok(Json(json!({ "clientSeed": client_seed })).into_response())
}

/// Reveals the current server seed (with verification of its draws) and creates a new one.
async fn rotate_seed(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(Economy::new(p).rotate_seed(&user.id).await?).into_response())
}

async fn verify_seed(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(Economy::new(p).verify_seed(&user.id, &id).await?).into_response())
}

/* ---------- Trading ---------- */

/// My trading page: opt-in state, offers received and sent, history.
async fn list_trades(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    p.flags.require(Flag::Trading).await?;
    let user = require_user(&p, &headers).await?;
    Ok(Json(crate::trades::list_trades(&p, &user.id).await?).into_response())
}

/// `z.array(z.string().min(1).max(40)).max(MAX_PER_SIDE)`
fn trade_ids(body: &Value, key: &str) -> Result<Vec<String>, Error> {
    let arr = body.get(key).and_then(Value::as_array).ok_or_else(|| Error::invalid(&[key], "Invalid input: expected array"))?;
    if arr.len() > crate::trades::MAX_PER_SIDE {
        return Err(Error::invalid(&[key], "Too big: expected array to have <=5 items"));
    }
    arr.iter().map(|v| string_in(Some(v), key, 1, 40)).collect()
}

/// Sends an offer: my spare copies `give` for the other member's spare copies `take`.
async fn create_offer(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Trading).await?;
    let user = require_user(&p, &headers).await?;
    let body = json_body(&body)?;
    let to = string_in(body.get("to"), "to", 1, 40)?;
    let input = crate::trades::OfferInput { to, give: trade_ids(&body, "give")?, take: trade_ids(&body, "take")? };
    Ok(Json(crate::trades::create_offer(&p, &user.id, &input).await?).into_response())
}

/// Answers an offer: accept or decline (recipient), cancel (sender).
async fn answer_offer(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Trading).await?;
    let user = require_user(&p, &headers).await?;
    let body = json_body(&body)?;
    let action = body.get("action").and_then(Value::as_str).filter(|a| ["accept", "decline", "cancel"].contains(a));
    match action {
        Some("accept") => Ok(Json(crate::trades::accept_offer(&p, &user.id, &id).await?).into_response()),
        Some(action) => {
            crate::trades::close_offer(&p, &user.id, &id, action).await?;
            Ok(Json(json!({ "ok": true })).into_response())
        }
        None => Err(Error::invalid(&["action"], "Invalid option: expected one of \"accept\"|\"decline\"|\"cancel\"")),
    }
}

/// Members I can trade with in a collection (`?series=slug`), best matches first.
async fn trade_partners(State(p): State<AppState>, headers: HeaderMap, RawQuery(query): RawQuery) -> ApiResult {
    p.flags.require(Flag::Trading).await?;
    let user = require_user(&p, &headers).await?;
    let series = search_param(&query, "series").filter(|s| !s.is_empty()).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "Choose a collection."))?;
    Ok(Json(crate::trades::find_partners(&p, &user.id, &series).await?).into_response())
}

/// Offers waiting for my answer (navigation badge). Zero while trading is switched off.
async fn pending_trades(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let pending = if p.flags.is_enabled(Flag::Trading).await? { crate::trades::pending_trade_count(&p, &user.id).await? } else { 0 };
    Ok(Json(json!({ "pending": pending })).into_response())
}

/// Turns trading on or off for my account. Turning it off is always allowed, even while the feature is switched off.
async fn trade_settings(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let opt_in = json_body(&body)?.get("optIn").and_then(Value::as_bool).ok_or_else(|| Error::invalid(&["optIn"], "Invalid input: expected boolean"))?;
    if opt_in {
        p.flags.require(Flag::Trading).await?;
    }
    crate::trades::set_trading_opt_in(&p, &user.id, opt_in).await?;
    Ok(Json(json!({ "optedIn": opt_in })).into_response())
}

/* ---------- Stats ---------- */

/// Public stats of a case (no session needed); a case in review only for its creator and the moderators.
async fn case_stats(State(p): State<AppState>, Path(slug): Path<String>, headers: HeaderMap) -> ApiResult {
    let viewer = platform::auth::current_user(&p, &headers).await?;
    Ok(Json(crate::stats::get_case_stats(&p, &slug, viewer.as_ref()).await?).into_response())
}

/* ---------- Invoices ---------- */

/// `z.coerce.number().min(0).optional()`
fn coerce_min_zero(query: &std::collections::HashMap<String, String>, key: &str) -> Result<Option<f64>, Error> {
    let Some(raw) = query.get(key) else { return Ok(None) };
    let n = platform::http::js_number(raw).filter(|n| n.is_finite()).ok_or_else(|| Error::invalid(&[key], "Invalid input: expected number, received NaN"))?;
    if n < 0.0 {
        return Err(Error::invalid(&[key], "Too small: expected number to be >=0"));
    }
    Ok(Some(n))
}

/// My invoices, paginated and searchable (`q`, `from`, `to`, `min`, `max` in euros, `order`, `page`, `pageSize`).
async fn my_invoices(State(p): State<AppState>, headers: HeaderMap, RawQuery(query): RawQuery) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let q = platform::list_query::query_of(query.as_deref());
    let params = platform::list_query::list_params(&q)?;
    let min = coerce_min_zero(&q, "min")?;
    let max = coerce_min_zero(&q, "max")?;
    let query = crate::invoices::InvoiceQuery {
        q: params.q,
        from: params.from,
        to: platform::list_query::end_of_day(params.to),
        min_cents: min.map(|m| crate::vat::js_round(m * 100.0) as i64),
        max_cents: max.map(|m| crate::vat::js_round(m * 100.0) as i64),
        order: params.order,
        page: params.page.map(|n| n as f64),
        page_size: params.page_size.map(|n| n as f64),
    };
    Ok(Json(crate::invoices::search_invoices(&p, &user.id, &query).await?).into_response())
}

/// The invoice as a printable page, to its customer only. `?download=1` saves it as a file instead of showing it.
async fn my_invoice(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, RawQuery(query): RawQuery) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let inv = crate::invoices::get_invoice(&p, &user.id, &id).await?.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let download = search_param(&query, "download").as_deref() == Some("1");
    let html = crate::invoice_html::invoice_html(&inv, platform::i18n::request_locale(&p.flags, &headers).await?);
    let disposition = format!("{}; filename=\"invoice-{}.html\"", if download { "attachment" } else { "inline" }, inv.number);
    Ok((
        [
            (axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8".to_string()),
            (axum::http::header::CONTENT_DISPOSITION, disposition),
            (axum::http::header::CACHE_CONTROL, "private, no-store".to_string()),
            (axum::http::header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        html,
    )
        .into_response())
}

/* ---------- Test budget ---------- */

async fn my_test_budget(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(crate::test_budget::get_test_budget(&p, &user.id).await?).into_response())
}

/// Asks the super admin for play money (TEST_BUDGET=1 only).
async fn request_test_budget(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let body = json_body(&body)?;
    let amount = body.get("amountCents").and_then(as_int).ok_or_else(|| Error::invalid(&["amountCents"], "Invalid input: expected int"))?;
    let justification = body.get("justification").and_then(Value::as_str).ok_or_else(|| Error::invalid(&["justification"], "Invalid input: expected string"))?;
    crate::test_budget::request_test_budget(&p, &user.id, amount as f64, justification).await?;
    Ok((StatusCode::CREATED, Json(crate::test_budget::get_test_budget(&p, &user.id).await?)).into_response())
}

/// The budget requests of one status (`?status=`, PENDING when missing or unknown). Super admin only.
async fn budget_requests(State(p): State<AppState>, headers: HeaderMap, RawQuery(query): RawQuery) -> ApiResult {
    platform::auth::require_super_admin(&p, &headers).await?;
    let status = search_param(&query, "status").filter(|s| ["PENDING", "APPROVED", "REJECTED"].contains(&s.as_str())).unwrap_or_else(|| "PENDING".into());
    Ok(Json(json!({ "requests": crate::test_budget::list_budget_requests(&p, &status).await? })).into_response())
}

/// Only the super admin approves or refuses a budget request.
async fn decide_budget_request(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    platform::auth::require_super_admin(&p, &headers).await?;
    let body = json_body(&body)?;
    let approve = match body.get("action").and_then(Value::as_str) {
        Some("approve") => true,
        Some("reject") => false,
        _ => return Err(Error::invalid(&["action"], "Invalid option: expected one of \"approve\"|\"reject\"")),
    };
    let note = match body.get("note") {
        None | Some(Value::Null) => None,
        Some(Value::String(n)) if platform::text::js_len(n) <= crate::test_budget::MAX_REVIEW_NOTE => Some(n.as_str()),
        Some(_) => return Err(Error::invalid(&["note"], "Invalid input")),
    };
    Ok(Json(crate::test_budget::decide_budget_request(&p, &id, approve, note).await?).into_response())
}

/* ---------- Spending alerts ---------- */

/// Turns the spending alert emails on or off: `{ enabled }`.
async fn set_spend_alerts(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let enabled = json_body(&body)?.get("enabled").and_then(Value::as_bool).ok_or_else(|| Error::invalid(&["enabled"], "Invalid input: expected boolean"))?;
    crate::spend_alerts::set_spend_alert_emails(&p, &user.id, enabled).await?;
    Ok(Json(json!({ "enabled": enabled })).into_response())
}
