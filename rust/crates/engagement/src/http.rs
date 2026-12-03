//! HTTP routes of the engagement service, with the same contract as the Next.js routes they replace. Each handler keeps
//! the order of checks of its twin (flag, session, rate limit, headers, body): which error wins is part of the contract.

use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::{Path, RawQuery, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use catalog::upload_body::{read_upload, MULTIPART_ENVELOPE_BYTES};
use platform::auth::{current_user, may_moderate, require_admin, require_user};
use platform::http::{as_int, json_body};
use platform::request_body::CappedBody;
use platform::ratelimit::{limit_ip, limit_openings, rate_limit};
use platform::{vars, AppState, Error, ErrorCode, Flag, Result};
use serde_json::{json, Value};

use crate::body::{is_word_1_32, object};
use crate::feature_requests::{UploadedFile, FEATURE_STATUSES, MAX_ATTACHMENTS, MAX_COMMENT, MAX_DESCRIPTION, MAX_RESPONSE, MAX_TITLE, MAX_TOTAL_BYTES};
use crate::rules::quests::QuestPeriod;
use crate::util::to_json;
use crate::{beta, beta_score, case_page, combat, feature_requests, quests, referrals, streaks, subscriptions};

type ApiResult = Result<Response>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/cases/{slug}", get(case))
        .route("/api/creator", get(studio))
        .route("/api/creators/{handle}", get(creator_page))
        .route("/api/creators/{handle}/streak", post(check_in))
        .route("/api/creator/plans", post(create_plan))
        .route("/api/creator/plans/{id}", patch(update_plan).delete(delete_plan))
        .route("/api/creator/streak-goals", post(create_goal))
        .route("/api/creator/streak-goals/{id}", patch(update_goal).delete(delete_goal))
        .route("/api/subscriptions", post(subscribe))
        .route("/api/subscriptions/{id}/cancel", post(cancel_subscription))
        .route("/api/subscriptions/{id}/resume", post(resume_subscription))
        .route("/api/subscriptions/{id}/open", post(open_subscription))
        .route("/api/me/subscriptions", get(my_subscriptions))
        .route("/api/me/streaks", get(my_streaks))
        .route("/api/streak-rewards/{id}/open", post(open_streak_reward))
        .route("/api/referrals/open", post(open_with_referral_credits))
        .route("/api/referrals/visit", post(referral_visit))
        .route("/api/me/referrals", get(my_referrals))
        .route("/api/beta/quests", get(quest_board))
        .route("/api/beta/quests/claim", post(claim_quest))
        .route("/api/beta/score", get(beta_score))
        .route("/api/feature-requests", get(list_feature_requests).post(create_feature_request))
        .route("/api/feature-requests/attachments/{id}", get(attachment))
        .route("/api/feature-requests/{id}/vote", post(vote_feature_request))
        .route("/api/feature-requests/{id}/follow", post(follow_feature_request))
        .route("/api/feature-requests/{id}/comments", get(list_feature_comments).post(add_feature_comment))
        .route("/api/feature-requests/comments/{id}", axum::routing::delete(delete_feature_comment))
        .route("/api/feedback", get(my_feedback).post(send_feedback))
        .route("/api/admin/beta-score", get(admin_beta_score))
        .route("/api/admin/beta-score/{id}", get(admin_beta_points))
        .route("/api/admin/feedback", get(admin_feedback))
        .route("/api/admin/feedback/{id}", post(admin_feedback_status))
        .route("/api/admin/feedback/{id}/points", post(admin_feedback_points))
        .route("/api/admin/feature-requests/{id}", post(admin_update_feature_request).delete(admin_delete_feature_request))
        .route("/api/combat", get(combat_screen))
        .route("/api/combat/games", post(combat_start))
        .route("/api/combat/games/{id}", post(combat_move))
}

/* ---------- card combat ---------- */

/// The combat screen: may I play, my progress and badges, the trainers, my cards usable in combat, my game in progress.
async fn combat_screen(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    p.flags.require(Flag::Combat).await?;
    let user = require_user(&p, &headers).await?;
    Ok(Json(combat::get_combat(&p, &user.id).await?).into_response())
}

/// `{ trainer: int 1..3, deck: string(3..60)[5] }`.
async fn combat_start(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Combat).await?;
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let trainer = b.int_range("trainer", 1, Some(3))?;
    let deck = b.raw("deck").and_then(Value::as_array).ok_or_else(|| Error::invalid(&["deck"], "Invalid input: expected array"))?;
    if deck.len() != 5 {
        return Err(Error::invalid(&["deck"], "Invalid input: expected array of 5 items"));
    }
    let mut refs = Vec::new();
    for (i, item) in deck.iter().enumerate() {
        let i = i.to_string();
        let s = item.as_str().ok_or_else(|| Error::invalid(&["deck", &i], "Invalid input: expected string"))?;
        let n = platform::text::js_len(s);
        if !(3..=60).contains(&n) {
            return Err(Error::invalid(&["deck", &i], "Invalid input: expected string of 3 to 60 characters"));
        }
        refs.push(s.to_string());
    }
    Ok(Json(combat::start_game(&p, &user.id, trainer, &refs).await?).into_response())
}

/// `z.union([{ forfeit: true }, { ply: int 0..24, attacker: int 0..4, target: int 0..4 }])`: the first that matches wins.
async fn combat_move(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Combat).await?;
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let input = if b.raw("forfeit") == Some(&Value::Bool(true)) {
        combat::PlayInput::Forfeit
    } else {
        let read = |k: &str, max: i64| b.int_range(k, 0, Some(max)).map_err(|_| Error::invalid(&[], "Invalid input"));
        combat::PlayInput::Move { ply: read("ply", 24)?, attacker: read("attacker", 4)?, target: read("target", 4)? }
    };
    Ok(Json(combat::play_move(&p, &user.id, &id, input).await?).into_response())
}

fn ok() -> Response {
    Json(json!({ "ok": true })).into_response()
}

fn json_of<T: serde::Serialize>(value: &T) -> ApiResult {
    Ok(Json(to_json(value)?).into_response())
}

fn idempotency_key(headers: &HeaderMap) -> Result<String> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .ok_or_else(|| Error::msg(ErrorCode::IDEMPOTENCY_CONFLICT, "Missing Idempotency-Key header"))
}

/// Adds keys to a serialized object (`{ ...a, b, c }`).
fn with_keys(base: Value, extra: Vec<(&str, Value)>) -> Value {
    let mut base = base;
    if let Some(obj) = base.as_object_mut() {
        for (k, v) in extra {
            obj.insert(k.to_string(), v);
        }
    }
    base
}

/* ---------- case page, studio, creator page ---------- */

async fn case(State(p): State<AppState>, Path(slug): Path<String>, headers: HeaderMap) -> ApiResult {
    let viewer = current_user(&p, &headers).await?;
    Ok(Json(case_page::case_page(&p, &slug, viewer.as_ref()).await?).into_response())
}

/// Creator studio: profile, collections, photos, draws, subscription plans, streak goals (creator = null if creator mode
/// was never enabled).
async fn studio(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let studio = to_json(&catalog::creator::get_studio(&p, &user.id).await?)?;
    let creator: Option<(String, i32)> =
        sqlx::query_as(r#"SELECT "id", "revenueShareBps" FROM "Creator" WHERE "userId" = $1"#).bind(&user.id).fetch_optional(&p.pool).await?;
    let (plans, streaks) = match creator {
        Some((id, share)) => (to_json(&subscriptions::list_creator_plans(&p, &id, share).await?)?, to_json(&streaks::list_creator_streak_goals(&p, &id).await?)?),
        None => (json!([]), json!({ "onStreak": 0, "goals": [] })),
    };
    Ok(Json(with_keys(studio, vec![("plans", plans), ("streaks", streaks)])).into_response())
}

async fn creator_page(State(p): State<AppState>, Path(handle): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let shop = catalog::creator::get_creator_public(&p, &handle).await?;
    let plans = to_json(&subscriptions::list_public_plans(&p, Some(&shop.creator_id), None).await?)?;
    let streak = if p.flags.is_enabled(Flag::Streaks).await? { to_json(&streaks::get_creator_streak(&p, &shop.creator_id, Some(&user.id)).await?)? } else { Value::Null };
    Ok(Json(with_keys(to_json(&shop)?, vec![("plans", plans), ("streak", streak)])).into_response())
}

/* ---------- streaks ---------- */

/// Today's check-in on the creator's page. Idempotent within a day.
async fn check_in(State(p): State<AppState>, Path(handle): Path<String>, headers: HeaderMap) -> ApiResult {
    p.flags.require(Flag::Streaks).await?;
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("streak-checkin:{}", user.id), 60, Duration::from_secs(60)).await?;
    json_of(&streaks::check_in_streak(&p, &user.id, &handle, None).await?)
}

async fn create_goal(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let input = streaks::GoalInput { case_id: b.str("caseId", 64)?, days: b.int("days")?, reward_cases: b.int("rewardCases")?, repeat: b.bool("repeat")? };
    let goal = streaks::create_streak_goal(&p, &user.id, input).await?;
    Ok(Json(json!({ "id": goal.id })).into_response())
}

async fn update_goal(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let input = streaks::GoalUpdate { days: b.opt_int("days")?, reward_cases: b.opt_int("rewardCases")?, repeat: b.opt_bool("repeat")?, active: b.opt_bool("active")? };
    streaks::update_streak_goal(&p, &user.id, &id, input).await?;
    Ok(ok())
}

async fn delete_goal(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    streaks::delete_streak_goal(&p, &user.id, &id).await?;
    Ok(ok())
}

async fn my_streaks(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    json_of(&streaks::list_my_streaks(&p, &user.id).await?)
}

async fn open_streak_reward(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Purchases).await?;
    let user = require_user(&p, &headers).await?;
    limit_openings(&p, &user.id).await?;
    let key = idempotency_key(&headers)?;
    let v = json_body(&body)?;
    let quantity = object(&v)?.int_range("quantity", 1, Some(10))?;
    json_of(&streaks::open_from_streak_reward(&p, &user.id, &id, quantity, &key).await?)
}

/* ---------- subscriptions ---------- */

async fn create_plan(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let input = subscriptions::PlanInput {
        case_id: b.str("caseId", 64)?,
        name: b.str("name", 120)?,
        description: b.nullish_str("description", 1000)?.flatten(),
        price_cents: b.int("priceCents")?,
        interval_days: b.int("intervalDays")?,
        cases_per_interval: b.int("casesPerInterval")?,
    };
    let plan = subscriptions::create_plan(&p, &user.id, input).await?;
    Ok(Json(json!({ "id": plan.id })).into_response())
}

/// Edits a plan (current subscribers keep their terms) or withdraws / reopens it with `active`.
async fn update_plan(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let input = subscriptions::PlanUpdate {
        name: b.opt_str("name", 120)?,
        description: b.nullish_str("description", 1000)?,
        price_cents: b.opt_int("priceCents")?,
        interval_days: b.opt_int("intervalDays")?,
        cases_per_interval: b.opt_int("casesPerInterval")?,
        active: b.opt_bool("active")?,
    };
    subscriptions::update_plan(&p, &user.id, &id, input).await?;
    Ok(ok())
}

async fn delete_plan(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    subscriptions::delete_plan(&p, &user.id, &id).await?;
    Ok(ok())
}

/// Subscribes to a creator's plan and pays its first period. The Idempotency-Key header is required.
async fn subscribe(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Purchases).await?;
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("subscribe:{}", user.id), 20, Duration::from_secs(3600)).await?;
    let key = idempotency_key(&headers)?;
    let v = json_body(&body)?;
    let plan_id = object(&v)?.str("planId", 64)?;
    let provider = economy::payments::payment_provider_name(&p.settings)?;
    let period = subscriptions::subscribe(&p, subscriptions::SubscribeInput { user_id: &user.id, plan_id: &plan_id, idempotency_key: &key, provider }).await?;
    if period.status == "FULFILLED" {
        return Ok(Json(json!({ "subscriptionId": period.subscription_id })).into_response());
    }
    match economy::Economy::new(p.clone()).checkout_subscription(&period.purchase()).await? {
        economy::payments::SubscriptionCheckout::Paid => Ok(Json(json!({ "subscriptionId": period.subscription_id })).into_response()),
        economy::payments::SubscriptionCheckout::Redirect { url } => Ok((StatusCode::ACCEPTED, Json(json!({ "redirectUrl": url }))).into_response()),
    }
}

async fn cancel_subscription(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    subscriptions::cancel_subscription(&p, &user.id, &id).await?;
    Ok(ok())
}

async fn resume_subscription(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    subscriptions::resume_subscription(&p, &user.id, &id).await?;
    Ok(ok())
}

async fn open_subscription(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Purchases).await?;
    let user = require_user(&p, &headers).await?;
    limit_openings(&p, &user.id).await?;
    let key = idempotency_key(&headers)?;
    let v = json_body(&body)?;
    let quantity = object(&v)?.int_range("quantity", 1, Some(10))?;
    json_of(&subscriptions::open_from_subscription(&p, &user.id, &id, quantity, &key).await?)
}

async fn my_subscriptions(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(json!({ "subscriptions": to_json(&subscriptions::list_my_subscriptions(&p, &user.id).await?)? })).into_response())
}

/* ---------- referrals ---------- */

async fn open_with_referral_credits(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Purchases).await?;
    let user = require_user(&p, &headers).await?;
    limit_openings(&p, &user.id).await?;
    let key = idempotency_key(&headers)?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let slug = b.str("caseSlug", 200)?;
    let quantity = b.int_range("quantity", 1, Some(10))?;
    json_of(&referrals::open_with_referral_credits(&p, &user.id, &slug, quantity, &key).await?)
}

/// A visitor opened a referral link: the code is kept in a cookie until they create their account. Returns who invited them.
async fn referral_visit(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    rate_limit(&p, &format!("referral-visit:{}", limit_ip(&headers)), 30, Duration::from_secs(3600)).await?;
    let v = json_body(&body)?;
    let code = object(&v)?.str("code", 32)?;
    let referrer = referrals::referrer_by_code(&p, Some(&code)).await?.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let max_age = referrals::REFERRAL_COOKIE_DAYS * 86_400;
    let expires = (p.now() + chrono::Duration::seconds(max_age)).and_utc().format("%a, %d %b %Y %H:%M:%S GMT");
    let secure = if p.production() { "; Secure" } else { "" };
    let cookie = format!(
        "{}={}; Path=/api; Expires={expires}; Max-Age={max_age}{secure}; HttpOnly; SameSite=lax",
        referrals::REFERRAL_COOKIE,
        platform::text::js_trim(&code).to_uppercase()
    );
    let mut res = Json(json!({ "username": referrer.username })).into_response();
    res.headers_mut().append(header::SET_COOKIE, HeaderValue::from_str(&cookie).map_err(|e| Error::internal(e.to_string()))?);
    Ok(res)
}

async fn my_referrals(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    p.flags.require(Flag::Referrals).await?;
    let user = require_user(&p, &headers).await?;
    json_of(&referrals::get_my_referrals(&p, &user.id).await?)
}

/* ---------- beta: quests and score ---------- */

/// Admins still see it while the features are off.
async fn require_quests(p: &AppState, user: &platform::users::User) -> Result<()> {
    if !may_moderate(p, user) {
        p.flags.require(Flag::BetaScore).await?;
        p.flags.require(Flag::Quests).await?;
    }
    Ok(())
}

async fn quest_board(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    require_quests(&p, &user).await?;
    json_of(&quests::quest_board(&p, &user.id).await?)
}

/// `z.union([{ period, key }, { tree }, { all: true }])`: the first schema that matches wins.
async fn claim_quest(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    require_quests(&p, &user).await?;
    rate_limit(&p, &format!("quest-claim:{}", user.id), 60, Duration::from_secs(60)).await?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let word = |key: &str| b.raw(key).and_then(Value::as_str).filter(|s| is_word_1_32(s)).map(str::to_string);
    let period = b.raw("period").and_then(Value::as_str).and_then(QuestPeriod::parse);
    if let (Some(period), Some(key)) = (period, word("key")) {
        return json_of(&quests::claim_quest(&p, &user.id, period, &key).await?);
    }
    if let Some(tree) = word("tree") {
        return json_of(&quests::claim_tree_quest(&p, &user.id, &tree).await?);
    }
    if b.raw("all") == Some(&Value::Bool(true)) {
        return json_of(&quests::claim_all_quests(&p, &user.id).await?);
    }
    Err(Error::invalid(&[], "Invalid input"))
}

async fn beta_score(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    if !may_moderate(&p, &user) {
        p.flags.require(Flag::BetaScore).await?;
    }
    json_of(&beta_score::beta_scoreboard(&p, &user.id).await?)
}

/* ---------- feedback ---------- */

async fn send_feedback(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Feedback).await?;
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("feedback:{}", user.id), 20, Duration::from_secs(3600)).await?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let kind = b.one_of("kind", &beta::FEEDBACK_KINDS)?;
    let message = b.str("message", beta::MAX_FEEDBACK)?;
    let page = b.nullish_str("page", 200)?.flatten();
    let user_agent = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok());
    beta::send_feedback(&p, &user.id, beta::FeedbackInput { kind: &kind, message: &message, page: page.as_deref(), user_agent }).await?;
    Ok(ok())
}

async fn my_feedback(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    Ok(Json(json!({ "feedback": to_json(&beta::list_my_feedback(&p, &user.id).await?)? })).into_response())
}

/// `new URL(req.url).searchParams.get(name)`: the first value, empty strings included.
fn search_param(query: Option<&str>, name: &str) -> Option<String> {
    url::form_urlencoded::parse(query.unwrap_or("").as_bytes()).find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
}

async fn admin_feedback(State(p): State<AppState>, RawQuery(query): RawQuery, headers: HeaderMap) -> ApiResult {
    require_admin(&p, &headers).await?;
    let status = search_param(query.as_deref(), "status").unwrap_or_else(|| "OPEN".into());
    if !beta::FEEDBACK_STATUSES.contains(&status.as_str()) {
        return Err(Error::invalid(&[], "Invalid option"));
    }
    Ok(Json(json!({ "feedback": to_json(&beta::list_feedback(&p, &status).await?)? })).into_response())
}

async fn admin_feedback_status(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let status = object(&v)?.one_of("status", &beta::FEEDBACK_STATUSES)?;
    beta::set_feedback_status(&p, &admin.id, &id, &status).await?;
    Ok(ok())
}

async fn admin_feedback_points(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let points = object(&v)?.int_range("points", 0, None)?;
    beta_score::rate_feedback(&p, &admin.id, &id, points).await?;
    Ok(ok())
}

async fn admin_beta_score(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_admin(&p, &headers).await?;
    Ok(Json(json!({ "members": to_json(&beta_score::admin_beta_leaderboard(&p).await?)? })).into_response())
}

async fn admin_beta_points(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    require_admin(&p, &headers).await?;
    json_of(&beta_score::admin_beta_points(&p, &id).await?)
}

/* ---------- feature requests ---------- */

/// The board. Admins still see it while the feature is off.
async fn list_feature_requests(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    if !may_moderate(&p, &user) {
        p.flags.require(Flag::FeatureRequests).await?;
    }
    Ok(Json(json!({ "requests": to_json(&feature_requests::list_feature_requests(&p, &user).await?)? })).into_response())
}

struct FormField {
    name: String,
    file_name: Option<String>,
    data: Bytes,
}

/// `await req.formData()`: a body that is not multipart throws in Node (500).
async fn form_data(headers: &HeaderMap, body: Bytes) -> Result<Vec<FormField>> {
    let content_type = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let boundary = multer::parse_boundary(content_type).map_err(|e| Error::internal(format!("formData: {e}")))?;
    let stream = futures_util::stream::once(async move { Ok::<Bytes, std::io::Error>(body) });
    let mut multipart = multer::Multipart::new(stream, boundary);
    let mut fields = Vec::new();
    while let Some(field) = multipart.next_field().await.map_err(|e| Error::internal(format!("formData: {e}")))? {
        let name = field.name().unwrap_or("").to_string();
        let file_name = field.file_name().map(str::to_string);
        let data = field.bytes().await.map_err(|e| Error::internal(format!("formData: {e}")))?;
        fields.push(FormField { name, file_name, data });
    }
    Ok(fields)
}

/// `z.string().max(n)` of `form.get(name)`: missing (null) or a file fails.
fn form_text(fields: &[FormField], name: &str, max: usize) -> Result<String> {
    match fields.iter().find(|f| f.name == name) {
        Some(f) if f.file_name.is_none() => {
            let s = String::from_utf8_lossy(&f.data).into_owned();
            if platform::text::js_len(&s) > max {
                Err(Error::invalid(&[name], format!("Too big: expected string to have <={max} characters")))
            } else {
                Ok(s)
            }
        }
        _ => Err(Error::invalid(&[name], "Invalid input: expected string")),
    }
}

/// A member suggests a feature (multipart: `title`, `description`, up to 8 `files`). The admin is emailed.
/// A body larger than every file together may weigh (50 MB) is refused before it is buffered.
async fn create_feature_request(State(p): State<AppState>, headers: HeaderMap, body: Body) -> ApiResult {
    p.flags.require(Flag::FeatureRequests).await?;
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("feature-request:{}", user.id), 10, Duration::from_secs(3600)).await?;
    let too_big = || Error::msg(ErrorCode::INVALID_INPUT, "Attachments are too large (50 MB in total).");
    let body = read_upload(&headers, body, MAX_TOTAL_BYTES + MULTIPART_ENVELOPE_BYTES, too_big).await?;
    let fields = form_data(&headers, body).await?;
    let title = form_text(&fields, "title", MAX_TITLE)?;
    let description = form_text(&fields, "description", MAX_DESCRIPTION)?;
    let uploads: Vec<&FormField> = fields.iter().filter(|f| f.name == "files" && f.file_name.is_some() && !f.data.is_empty()).collect();
    if uploads.len() > MAX_ATTACHMENTS {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} files.", vars! { "max" => MAX_ATTACHMENTS }));
    }
    let files = uploads.iter().map(|f| UploadedFile { name: f.file_name.clone().unwrap_or_default(), data: f.data.to_vec() }).collect();
    json_of(&feature_requests::create_feature_request(&p, &user.id, &title, &description, files).await?)
}

/// `encodeURIComponent`.
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `name.replace(/[^\x20-\x7e]|["\\]/g, "_")`: one `_` per UTF-16 code unit.
pub fn ascii_file_name(name: &str) -> String {
    name.encode_utf16().map(|u| if (0x20..=0x7e).contains(&u) && u != u16::from(b'"') && u != u16::from(b'\\') { char::from(u as u8) } else { '_' }).collect()
}

/// A file sent with a feature request. Images are shown inline; a zip is always downloaded, never rendered.
async fn attachment(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    if !may_moderate(&p, &user) {
        p.flags.require(Flag::FeatureRequests).await?;
    }
    let a = feature_requests::attachment_for(&p, &user, &id).await?;
    let data = catalog::storage::read_attachment(&p, &a.storage_key).await?;
    let disposition =
        if a.image { "inline".to_string() } else { format!("attachment; filename=\"{}\"; filename*=UTF-8''{}", ascii_file_name(&a.name), encode_uri_component(&a.name)) };
    let mut res = Response::new(Body::from(data));
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(if a.image { "image/webp" } else { "application/zip" }));
    h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&disposition).map_err(|e| Error::internal(e.to_string()))?);
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=3600"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    h.insert(header::VARY, HeaderValue::from_static("Cookie"));
    Ok(res)
}

/// Accepts, turns down, or moves a request to another step; the answer is shown on the board.
async fn admin_update_feature_request(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let status = b.one_of("status", &FEATURE_STATUSES)?;
    let response = b.nullish_str("response", MAX_RESPONSE)?.flatten();
    feature_requests::update_feature_request(&p, &admin.id, &id, &status, response.as_deref()).await?;
    Ok(ok())
}

async fn admin_delete_feature_request(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    require_admin(&p, &headers).await?;
    feature_requests::delete_feature_request(&p, &id).await?;
    Ok(ok())
}

/// The member, and the featureRequests flag unless they moderate (`requireUser` then `requireFlag`).
async fn board_member(p: &AppState, headers: &HeaderMap) -> Result<platform::users::User> {
    let user = require_user(p, headers).await?;
    if !may_moderate(p, &user) {
        p.flags.require(Flag::FeatureRequests).await?;
    }
    Ok(user)
}

/// Votes a request up (1) or down (-1), or takes the vote back (0). Returns the new score.
async fn vote_feature_request(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = board_member(&p, &headers).await?;
    rate_limit(&p, &format!("feature-vote:{}", user.id), 300, Duration::from_secs(3600)).await?;
    let v = json_body(&body)?;
    let value = match object(&v)?.raw("value").and_then(as_int) {
        Some(n @ -1..=1) => n as i32,
        _ => return Err(Error::invalid(&["value"], "Invalid input")),
    };
    json_of(&feature_requests::vote_feature_request(&p, &user.id, &id, value).await?)
}

/// Follows a request (an email for each new comment or status) or stops following it.
async fn follow_feature_request(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = board_member(&p, &headers).await?;
    let v = json_body(&body)?;
    let following = object(&v)?.bool("following")?;
    json_of(&feature_requests::follow_feature_request(&p, &user.id, &id, following).await?)
}

/// The request's discussion, oldest first; replies carry their parent's id.
async fn list_feature_comments(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = board_member(&p, &headers).await?;
    Ok(Json(json!({ "comments": to_json(&feature_requests::list_feature_comments(&p, &user, &id).await?)? })).into_response())
}

/// Comments on the request (or replies to `parentId`). Its followers are emailed.
async fn add_feature_comment(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = board_member(&p, &headers).await?;
    rate_limit(&p, &format!("feature-comment:{}", user.id), 30, Duration::from_secs(3600)).await?;
    let v = json_body(&body)?;
    let b = object(&v)?;
    let text = b.str("body", MAX_COMMENT)?;
    let parent_id = b.nullish_str("parentId", 64)?.flatten();
    json_of(&feature_requests::add_feature_comment(&p, &user.id, &id, &text, parent_id.as_deref()).await?)
}

/// Removes a comment: its author, or a moderator. The replies stay, under a "[deleted]" placeholder.
async fn delete_feature_comment(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> ApiResult {
    let user = board_member(&p, &headers).await?;
    feature_requests::delete_feature_comment(&p, &user, &id).await?;
    Ok(ok())
}
