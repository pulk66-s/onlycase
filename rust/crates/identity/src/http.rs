//! HTTP routes of identity, with the contract of their Next.js twins: same paths and methods, same order of checks,
//! same status codes, `Set-Cookie` headers and redirects. Routes that Next does not wrap in `handle()` (the decision
//! page, Google sign-in, email verification, auth config) keep their own error handling.

use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path, RawQuery, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use engagement::referrals::REFERRAL_COOKIE;
use mail::access_email::{decision_page_html, verify_access_action, AccessAction, DecisionForm, DecisionPage, RequestInfo};
use mail::{app_url, dev_links_enabled};
use platform::auth::{cookie, current_session, current_user, current_user_or_stale, end_session, require_admin, require_super_admin, require_user, start_session_with};
use platform::i18n::{enabled_locales, member_locale, offered_cookie_locale, request_locale};
use platform::connection_log::{self, client_of, failure_reason};
use platform::http::{assert_same_origin, json_body, optional_json_body};
use platform::request_body::{BodyBytes, CappedBody};
use platform::i18n::{locale_of, t, translate, Locale, LOCALE_COOKIE};
use platform::list_query::{end_of_day, list_params, query_of};
use platform::ratelimit::{limit_ip, rate_limit};
use platform::{vars, AppState, Error, ErrorCode, Flag, Result};
use serde_json::{json, Value};

use crate::access_requests::{decide_access_request, invitation, invite_only, list_access_requests, request_access, AccessInput, MAX_ACCESS_MESSAGE};
use crate::accounts::{create_dev_account, login, login_with_google, normalize_email, register, request_password_reset, resend_verification, reset_password, verify_email, SignUp};
use crate::cookies::{next_cookie, CookieOptions};
use crate::google::{fetch_google_profile, google_configured, start_google_flow};
use crate::login_alerts::alert_if_new_device;
use crate::profile::{
    accept_current_terms, change_password, change_username, export_user_data, get_profile, search_history, self_exclude, set_weekly_limit, waive_withdrawal, HistoryQuery,
};
use crate::tips::{update_tips, TipsAction, TIP_IDS};
use crate::two_factor::{
    assert_first_password_allowed, assert_reauthenticated, check_second_factor, confirm_enrolment, consume_challenge, create_challenge, disable_two_factor, find_challenge,
    limit_account_code_attempts, limit_code_attempts, needs_second_factor, reset_two_factor, start_enrolment, two_factor_status, CODE_ATTEMPTS_PER_IP,
    WINDOW as TWO_FACTOR_WINDOW,
};
use crate::validate::{boolean, email, int, len_between, nullish_string, object, optional_string, string};

type ApiResult = Result<Response>;

const HOUR: Duration = Duration::from_secs(3600);
const QUARTER: Duration = Duration::from_secs(900);
const OAUTH_COOKIE: &str = "oc_oauth";
const OAUTH_PATH: &str = "/api/auth/google";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/access-requests/decide", get(decide_get).post(decide_post))
        .route("/api/admin/access-requests", get(admin_list))
        .route("/api/admin/access-requests/{id}", post(admin_decide))
        .route("/api/admin/legal/holds/{id}", post(lift_legal_hold))
        .route("/api/admin/users/{id}/two-factor", delete(admin_reset_two_factor))
        .route("/api/auth/config", get(auth_config))
        .route("/api/auth/dev-bypass", post(dev_bypass))
        .route("/api/auth/forgot-password", post(forgot_password))
        .route("/api/auth/google", get(google_start))
        .route("/api/auth/google/callback", get(google_callback))
        .route("/api/auth/login", post(login_route))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/register", post(register_route))
        .route("/api/auth/request-access", post(request_access_route))
        .route("/api/auth/resend-verification", post(resend_route))
        .route("/api/auth/reset-password", post(reset_route))
        .route("/api/auth/two-factor", post(two_factor_route))
        .route("/api/auth/verify-email", get(verify_email_route))
        .route("/api/beta/invite", get(beta_invite))
        .route("/api/dev/accounts", get(dev_accounts))
        .route("/api/dev/switch", post(dev_switch))
        .route("/api/locale", put(set_locale))
        .route("/api/me", get(me))
        .route("/api/me/delete", post(me_delete))
        .route("/api/me/export", get(me_export))
        .route("/api/me/history", get(me_history))
        .route("/api/me/limit", put(me_limit))
        .route("/api/me/password", put(me_password))
        .route("/api/me/self-exclusion", post(me_self_exclusion))
        .route("/api/me/terms", post(me_terms))
        .route("/api/me/tips", put(me_tips))
        .route("/api/me/two-factor", get(me_two_factor))
        .route("/api/me/two-factor/disable", post(me_two_factor_disable))
        .route("/api/me/two-factor/enable", post(me_two_factor_enable))
        .route("/api/me/two-factor/setup", post(me_two_factor_setup))
        .route("/api/me/username", put(me_username))
        .route("/api/me/withdrawal-waiver", post(me_withdrawal_waiver))
}

/* ---------- helpers ---------- */

/// `searchParams.get(name)`: the first value.
fn param(query: &Option<String>, name: &str) -> Option<String> {
    url::form_urlencoded::parse(query.as_deref().unwrap_or("").as_bytes()).find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
}

fn with_cookies(mut res: Response, cookies: impl IntoIterator<Item = HeaderValue>) -> Response {
    for c in cookies {
        res.headers_mut().append(header::SET_COOKIE, c);
    }
    res
}

/// `startSession`: the session cookie, then, when this browser has no language cookie yet, the account's language, so a
/// member signing in on a new device finds the interface in their language.
async fn session_cookies(p: &AppState, headers: &HeaderMap, user_id: &str) -> Result<Vec<HeaderValue>> {
    session_cookies_with(p, headers, user_id, false).await
}

/// [`session_cookies`]; `two_factor`: the session passed the two-factor code step.
async fn session_cookies_with(p: &AppState, headers: &HeaderMap, user_id: &str, two_factor: bool) -> Result<Vec<HeaderValue>> {
    let mut cookies = vec![start_session_with(p, user_id, two_factor).await?];
    cookies.extend(settle_member_locale(p, headers, user_id, None).await?);
    Ok(cookies)
}

/// `settleMemberLocale`: when the browser has no usable `oc_locale` (none, unknown, or a language whose flag is now
/// off), the member's language (browser if offered, else account) goes into both the cookie and `User.locale`; the
/// returned `Set-Cookie`. A valid cookie is the member's choice and is left alone.
async fn settle_member_locale(p: &AppState, headers: &HeaderMap, user_id: &str, stored: Option<&str>) -> Result<Option<HeaderValue>> {
    let enabled = enabled_locales(&p.flags).await?;
    if offered_cookie_locale(headers, &enabled).is_some() {
        return Ok(None);
    }
    let current: Option<String> = match stored {
        Some(s) => Some(s.to_string()),
        None => sqlx::query_scalar(r#"SELECT "locale" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?,
    };
    let accept = headers.get(header::ACCEPT_LANGUAGE).and_then(|v| v.to_str().ok());
    let locale = member_locale(accept, current.as_deref(), &enabled);
    if current.as_deref() != Some(locale.as_str()) {
        sqlx::query(r#"UPDATE "User" SET "locale" = $2 WHERE "id" = $1"#).bind(user_id).bind(locale.as_str()).execute(&p.pool).await?;
    }
    Ok(Some(locale_cookie(p, locale)))
}

/// The one-year `oc_locale` cookie.
fn locale_cookie(p: &AppState, locale: Locale) -> HeaderValue {
    next_cookie(LOCALE_COOKIE, locale.as_str(), &CookieOptions { path: Some("/"), max_age: Some(365 * 86_400), same_site: Some("lax"), ..Default::default() }, p.now())
}

fn ok() -> Response {
    Json(json!({ "ok": true })).into_response()
}

/// `new Response(null, { status: 303, headers: { Location } })`.
fn see_other(location: &str) -> Response {
    let mut res = StatusCode::SEE_OTHER.into_response();
    res.headers_mut().insert(header::LOCATION, HeaderValue::from_str(location).expect("valid location"));
    res
}

/// `new Response(null, { status: 404 })`.
fn not_found_empty() -> Response {
    StatusCode::NOT_FOUND.into_response()
}

fn referral_code(headers: &HeaderMap) -> Option<String> {
    cookie(headers, REFERRAL_COOKIE)
}

/// `body.parse(await req.json())` of an object schema.
fn parse_object(body: &impl BodyBytes) -> Result<serde_json::Map<String, Value>> {
    Ok(object(&json_body(body)?)?.clone())
}

/* ---------- access requests ---------- */

/// The decision page (`page(html, status)`).
fn page(html: String, status: StatusCode) -> Response {
    let mut res = (status, html).into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"));
    res
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct DecideRow {
    email: String,
    first_name: String,
    last_name: String,
    username: Option<String>,
    creator: bool,
    message: Option<String>,
    status: String,
    created_at: chrono::NaiveDateTime,
    referrer: Option<String>,
}

/// Accept / decline buttons of the "new access request" email. GET only shows a confirmation page (mail scanners
/// open links by themselves); the POST of its button decides.
async fn decide_respond(p: &AppState, method: &Method, headers: &HeaderMap, token: Option<String>, confirm: bool) -> Response {
    let locale = request_locale(&p.flags, headers).await.unwrap_or_else(|_| locale_of(headers));
    let home = app_url(p);
    let outcome = async {
        if confirm {
            assert_same_origin(method, headers, p.settings.var("APP_URL"))?;
        }
        let (id, action) = verify_access_action(&p.settings, token.as_deref().unwrap_or(""), p.clock.now_millis())?;
        let r: Option<DecideRow> = sqlx::query_as(r#"SELECT r."email", r."firstName", r."lastName", r."username", r."creator", r."message", r."status"::text AS "status", r."createdAt", u."username" AS "referrer"
               FROM "AccessRequest" r LEFT JOIN "User" u ON u."id" = r."referrerId" WHERE r."id" = $1"#)
            .bind(&id)
            .fetch_optional(&p.pool)
            .await?;
        let Some(r) = r else {
            return Ok(page(decision_page_html(locale, &DecisionPage { title: t(locale, "This request no longer exists"), info: None, note: None, form: None, home: home.clone() }), StatusCode::NOT_FOUND));
        };
        let info = RequestInfo { email: r.email.clone(), first_name: r.first_name.clone(), last_name: r.last_name.clone(), username: r.username.clone(), creator: r.creator, message: r.message.clone(), created_at: Some(r.created_at), referrer: r.referrer.clone() };
        let approve = action == AccessAction::Approve;
        let target = if approve { "APPROVED" } else { "REJECTED" };
        let decision = |title: String, note: Option<String>, form: Option<DecisionForm>| DecisionPage { title, info: Some(info.clone()), note, form, home: home.clone() };
        if r.status == target {
            let title = if approve { t(locale, "Already accepted") } else { t(locale, "Already declined") };
            return Ok(page(decision_page_html(locale, &decision(title, None, None)), StatusCode::OK));
        }
        if !confirm {
            let title = if approve { t(locale, "Accept this request?") } else { t(locale, "Decline this request?") };
            let note = (r.status != "PENDING").then(|| {
                let status = if r.status == "APPROVED" { t(locale, "accepted") } else { t(locale, "declined") };
                translate(locale, "This request was already {status}: confirming changes the decision.", &vars! { "status" => status })
            });
            let form = DecisionForm { token: token.clone().unwrap_or_default(), action };
            return Ok(page(decision_page_html(locale, &decision(title, note, Some(form))), StatusCode::OK));
        }
        let mailed = decide_access_request(p, &id, approve, None).await?.mailed;
        if !approve {
            return Ok(page(decision_page_html(locale, &decision(t(locale, "Request declined"), None, None)), StatusCode::OK));
        }
        let note = if mailed {
            translate(locale, "An email with the sign-up link was sent to {email}.", &vars! { "email" => &r.email })
        } else {
            translate(locale, "The email couldn't be sent: tell {email} they can sign up.", &vars! { "email" => &r.email })
        };
        Ok::<_, Error>(page(decision_page_html(locale, &decision(t(locale, "Access granted"), Some(note), None)), StatusCode::OK))
    }
    .await;
    match outcome {
        Ok(res) => res,
        Err(e @ Error::App { .. }) => {
            let status = StatusCode::from_u16(e.code().expect("app error").status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
            page(decision_page_html(locale, &DecisionPage { title: t(locale, &e.message()), info: None, note: None, form: None, home }), status)
        }
        Err(e) => {
            eprintln!("{e:?}");
            let title = t(locale, "Something went wrong. Use the moderation panel instead.");
            page(decision_page_html(locale, &DecisionPage { title, info: None, note: None, form: None, home }), StatusCode::INTERNAL_SERVER_ERROR)
        }
    }
}

async fn decide_get(State(p): State<AppState>, method: Method, headers: HeaderMap, RawQuery(query): RawQuery) -> Response {
    decide_respond(&p, &method, &headers, param(&query, "t"), false).await
}

/// `req.formData()` then `form.get("t")`: URL-encoded or multipart bodies; anything else reads as no form.
async fn form_token(headers: &HeaderMap, body: Bytes) -> Option<String> {
    let content_type = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok())?.to_string();
    let essence = content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    if essence == "application/x-www-form-urlencoded" {
        return url::form_urlencoded::parse(&body).find(|(k, _)| k == "t").map(|(_, v)| v.into_owned());
    }
    if essence == "multipart/form-data" {
        let boundary = multer::parse_boundary(&content_type).ok()?;
        let stream = futures_util::stream::once(async move { Ok::<Bytes, std::io::Error>(body) });
        let mut multipart = multer::Multipart::new(stream, boundary);
        while let Some(field) = multipart.next_field().await.ok()? {
            if field.name() == Some("t") {
                // A file field is not a string: `typeof token === "string"` fails.
                if field.file_name().is_some() {
                    return None;
                }
                return field.text().await.ok();
            }
        }
    }
    None
}

async fn decide_post(State(p): State<AppState>, method: Method, headers: HeaderMap, body: CappedBody) -> Response {
    // `readForm(req).catch(() => null)`: a body over the cap reads as no form.
    let token = match body.bytes() {
        Ok(b) => form_token(&headers, b.clone()).await,
        Err(_) => None,
    };
    decide_respond(&p, &method, &headers, token, true).await
}

/// `z.enum(["PENDING", "APPROVED", "REJECTED"]).catch("PENDING")`.
async fn admin_list(State(p): State<AppState>, headers: HeaderMap, RawQuery(query): RawQuery) -> ApiResult {
    require_admin(&p, &headers).await?;
    let status = match param(&query, "status").as_deref() {
        Some(s @ ("PENDING" | "APPROVED" | "REJECTED")) => s.to_string(),
        _ => "PENDING".into(),
    };
    Ok(Json(json!({ "requests": list_access_requests(&p, &status).await? })).into_response())
}

async fn admin_decide(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = require_admin(&p, &headers).await?;
    let b = parse_object(&body)?;
    let approve = match b.get("action").and_then(Value::as_str) {
        Some("approve") => true,
        Some("reject") => false,
        _ => return Err(Error::invalid(&["action"], "Invalid option: expected one of \"approve\"|\"reject\"")),
    };
    Ok(Json(decide_access_request(&p, &id, approve, Some(&admin.id)).await?).into_response())
}

/* ---------- auth ---------- */

async fn auth_config(State(p): State<AppState>) -> ApiResult {
    Ok(Json(json!({ "google": google_configured(&p), "devMail": dev_links_enabled(&p), "inviteOnly": invite_only(&p).await? })).into_response())
}

/// Development only (MAIL_DEV_LINKS=1): an already-verified test account, signed in at once.
async fn dev_bypass(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    if !dev_links_enabled(&p) {
        return Ok(not_found_empty());
    }
    let user = create_dev_account(&p).await?;
    let session = session_cookies(&p, &headers, &user.id).await?;
    Ok(with_cookies(Json(json!({ "ok": true, "email": user.email })).into_response(), session))
}

async fn forgot_password(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let b = parse_object(&body)?;
    let address = email(&b, "email")?;
    rate_limit(&p, &format!("forgot-ip:{}", limit_ip(&headers)), 10, HOUR).await?;
    rate_limit(&p, &format!("forgot:{}", normalize_email(address)), 3, HOUR).await?;
    request_password_reset(&p, address).await?;
    Ok(ok())
}

#[derive(serde::Serialize)]
struct OAuthCookie<'a> {
    state: &'a str,
    verifier: &'a str,
    consent: bool,
}

fn oauth_cookie(p: &AppState, value: &str, max_age: i64, full: bool) -> HeaderValue {
    let options = if full {
        CookieOptions { path: Some(OAUTH_PATH), max_age: Some(max_age), secure: p.production(), http_only: true, same_site: Some("lax") }
    } else {
        CookieOptions { path: Some(OAUTH_PATH), max_age: Some(max_age), ..Default::default() }
    };
    next_cookie(OAUTH_COOKIE, value, &options, p.now())
}

/// Starts the Google sign-in. `?consent=1`: the "18 years old + terms" box was ticked (required to create an account).
async fn google_start(State(p): State<AppState>, RawQuery(query): RawQuery) -> Response {
    if !google_configured(&p) {
        return see_other(&format!("{}/?error=google_unavailable", app_url(&p)));
    }
    let consent = param(&query, "consent").as_deref() == Some("1");
    let flow = start_google_flow(&p);
    let value = serde_json::to_string(&OAuthCookie { state: &flow.state, verifier: &flow.verifier, consent }).expect("json");
    with_cookies(see_other(&flow.url), [oauth_cookie(&p, &value, 600, true)])
}

/// JavaScript `String(v)` of a parsed JSON value (`undefined` when absent).
fn js_string(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) => "null".into(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => platform::text::js_number_string(n.as_f64().unwrap_or(0.0)),
        Some(Value::Array(a)) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(Some(x)) }).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
    }
}

/// JavaScript truthiness of a parsed JSON value.
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

async fn google_callback(State(p): State<AppState>, headers: HeaderMap, RawQuery(query): RawQuery) -> ApiResult {
    let back = |error: Option<&str>| see_other(&format!("{}/{}", app_url(&p), error.map(|e| format!("?error={e}")).unwrap_or_default()));
    if !google_configured(&p) {
        return Ok(back(Some("google_unavailable")));
    }
    let raw = cookie(&headers, OAUTH_COOKIE);
    let clear = oauth_cookie(&p, "", 0, false);
    let respond = |res: Response| with_cookies(res, [clear.clone()]);
    if param(&query, "error").is_some_and(|e| !e.is_empty()) {
        return Ok(respond(back(Some("google_denied"))));
    }
    let Ok(saved) = serde_json::from_str::<Value>(raw.as_deref().unwrap_or("")) else {
        return Ok(respond(back(Some("google_failed"))));
    };
    let code = param(&query, "code").filter(|c| !c.is_empty());
    let Some(code) = code else { return Ok(respond(back(Some("google_failed")))) };
    // `saved.state` on a parsed `null` is a TypeError: an uncaught exception in Node.
    if saved.is_null() {
        return Err(Error::internal("Cannot read properties of null (reading 'state')"));
    }
    let state = saved.get("state");
    let state_ok = truthy(state) && matches!((state, param(&query, "state")), (Some(Value::String(s)), Some(q)) if platform::session::same_secret(s, &q));
    if !state_ok {
        return Ok(respond(back(Some("google_failed"))));
    }
    let client = client_of(&headers);
    let mut profile = None;
    let outcome = async {
        rate_limit(&p, &format!("google-ip:{}", limit_ip(&headers)), 30, QUARTER).await?;
        let g = profile.insert(fetch_google_profile(&p, &code, &js_string(saved.get("verifier"))).await?);
        let user = login_with_google(&p, g, truthy(saved.get("consent")), referral_code(&headers).as_deref()).await?;
        // Two-factor authentication (flag twoFactor): back to the sign-in screen, on its code step; no session yet.
        if needs_second_factor(&p, &user.id).await? {
            return Ok::<_, Error>(GoogleOutcome::SecondFactor(two_factor_cookie(&p, &create_challenge(&p, &user.id, "google").await?, TWO_FACTOR_TTL_S)));
        }
        Ok(GoogleOutcome::Session(session_cookies(&p, &headers, &user.id).await?, user.id))
    }
    .await;
    Ok(match outcome {
        Ok(GoogleOutcome::SecondFactor(pending)) => with_cookies(see_other(&format!("{}/?twofactor=1", app_url(&p))), [clear.clone(), pending]),
        Ok(GoogleOutcome::Session(session, user_id)) => {
            // New sign-in alert (flag loginAlerts): checked and emailed after the answer.
            alert_if_new_device(&p, connection_log::record(&p, &client, "google", true, Some(&user_id), None).await, false);
            with_cookies(back(None), std::iter::once(clear.clone()).chain(session))
        }
        Err(e) => {
            // Connection log: every refused Google sign-in past the rate limit, with the account it matched if any.
            if e.code() != Some(ErrorCode::RATE_LIMITED) {
                // The account linked to this Google identity, else the one with its address (same order as Node).
                let user_id: Option<String> = match &profile {
                    Some(g) => {
                        let by_google: Option<String> =
                            sqlx::query_scalar(r#"SELECT "id" FROM "User" WHERE "googleId" = $1"#).bind(&g.sub).fetch_optional(&p.pool).await.ok().flatten();
                        match by_google {
                            Some(id) => Some(id),
                            None => sqlx::query_scalar(r#"SELECT "id" FROM "User" WHERE "email" = $1"#)
                                .bind(platform::text::js_trim(&g.email).to_lowercase())
                                .fetch_optional(&p.pool)
                                .await
                                .ok()
                                .flatten(),
                        }
                    }
                    None => None,
                };
                connection_log::record(&p, &client, "google", false, user_id.as_deref(), Some(failure_reason(&e))).await;
            }
            let error = match e.code() {
                Some(ErrorCode::CONSENT_REQUIRED) => "google_consent",
                Some(ErrorCode::ACCESS_NOT_GRANTED | ErrorCode::INVITE_REQUIRED) => "access_not_granted",
                Some(_) => "google_failed",
                None => {
                    eprintln!("{e:?}");
                    "google_failed"
                }
            };
            respond(back(Some(error)))
        }
    })
}

/// What a Google sign-in that went through gives: a session, or the code step of two-factor authentication.
enum GoogleOutcome {
    Session(Vec<HeaderValue>, String),
    SecondFactor(HeaderValue),
}

async fn login_route(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let b = parse_object(&body)?;
    let address = email(&b, "email")?;
    let password = string(&b, "password")?;
    len_between("password", password, 1, 200)?;
    rate_limit(&p, &format!("login-ip:{}", limit_ip(&headers)), 30, QUARTER).await?;
    rate_limit(&p, &format!("login:{}", normalize_email(address)), 8, QUARTER).await?;
    let client = client_of(&headers);
    let user = match login(&p, address, password).await {
        Ok(user) => user,
        Err(e) => {
            connection_log::record_password_failure(&p, &client, address, &e).await;
            return Err(e);
        }
    };
    // Two-factor authentication (flag twoFactor): no session yet, the code step (POST /api/auth/two-factor) opens it.
    if needs_second_factor(&p, &user.id).await? {
        let pending = two_factor_cookie(&p, &create_challenge(&p, &user.id, "password").await?, TWO_FACTOR_TTL_S);
        return Ok(with_cookies(Json(json!({ "twoFactor": true })).into_response(), [pending]));
    }
    let session = session_cookies(&p, &headers, &user.id).await?;
    // New sign-in alert (flag loginAlerts): checked and emailed after the answer.
    alert_if_new_device(&p, connection_log::record(&p, &client, "password", true, Some(&user.id), None).await, false);
    Ok(with_cookies(ok(), session))
}

async fn logout(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let cleared = end_session(&p, &headers).await?;
    Ok(with_cookies(ok(), [cleared]))
}

/// The username format of the sign-up form, with its message.
fn username_field(b: &serde_json::Map<String, Value>) -> Result<String> {
    let username = string(b, "username")?;
    if !crate::profile::is_valid_username(username) {
        return Err(Error::invalid(&["username"], "3 to 20 characters: letters, digits or _"));
    }
    Ok(username.to_string())
}

async fn register_route(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::Signups).await?;
    rate_limit(&p, &format!("register:{}", limit_ip(&headers)), 10, HOUR).await?;
    let referral = referral_code(&headers);
    let b = parse_object(&body)?;
    // With an invitation, the invited address is used and this field is ignored.
    let address = string(&b, "email")?;
    if !address.is_empty() && (!crate::validate::is_email(address) || platform::text::js_len(address) > 254) {
        return Err(Error::invalid(&["email"], "Invalid input"));
    }
    let username = username_field(&b)?;
    let password = string(&b, "password")?;
    len_between("password", password, 1, 200)?;
    let accept_terms = boolean(&b, "acceptTerms")?;
    let adult = boolean(&b, "adult")?;
    let invite_token = nullish_string(&b, "inviteToken")?;
    if let Some(t) = invite_token {
        len_between("inviteToken", t, 0, 200)?;
    }
    // Per address too (a typed address only: an invitation brings its own), before anything tells whether it is known.
    if invite_token.is_none_or(str::is_empty) && !address.is_empty() {
        rate_limit(&p, &format!("register-email:{}", normalize_email(address)), 5, HOUR).await?;
    }
    let user_id = register(
        &p,
        SignUp {
            email: address,
            username: &username,
            password,
            accept_terms,
            adult,
            locale: Some(request_locale(&p.flags, &headers).await?),
            invite_token,
            referral_code: referral.as_deref(),
        },
    )
    .await?;
    let body = Json(json!({ "ok": true, "signedIn": user_id.is_some() })).into_response();
    Ok(match user_id {
        Some(id) => {
            let session = session_cookies(&p, &headers, &id).await?;
            connection_log::record(&p, &client_of(&headers), "register", true, Some(&id), None).await;
            with_cookies(body, session)
        }
        None => body,
    })
}

async fn request_access_route(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    rate_limit(&p, &format!("request-access:{}", limit_ip(&headers)), 5, HOUR).await?;
    let b = parse_object(&body)?;
    let address = email(&b, "email")?;
    let first_name = platform::text::js_trim(string(&b, "firstName")?).to_string();
    len_between("firstName", &first_name, 1, 60)?;
    let last_name = platform::text::js_trim(string(&b, "lastName")?).to_string();
    len_between("lastName", &last_name, 1, 60)?;
    let username = platform::text::js_trim(string(&b, "username")?).to_string();
    if !crate::profile::is_valid_username(&username) {
        return Err(Error::invalid(&["username"], "3 to 20 characters: letters, digits or _"));
    }
    let creator = boolean(&b, "creator")?;
    let message = nullish_string(&b, "message")?;
    if let Some(m) = message {
        len_between("message", m, 0, MAX_ACCESS_MESSAGE)?;
    }
    if b.get("adult") != Some(&Value::Bool(true)) {
        return Err(Error::invalid(&["adult"], "You must be 18 or older."));
    }
    rate_limit(&p, &format!("request-access-email:{}", normalize_email(address)), 3, HOUR).await?;
    let referral = referral_code(&headers);
    request_access(
        &p,
        AccessInput { email: address, first_name: &first_name, last_name: &last_name, username: &username, creator, message, locale: Some(request_locale(&p.flags, &headers).await?), referral_code: referral.as_deref() },
    )
    .await?;
    Ok(ok())
}

async fn resend_route(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let b = parse_object(&body)?;
    let address = email(&b, "email")?;
    rate_limit(&p, &format!("resend-ip:{}", limit_ip(&headers)), 10, HOUR).await?;
    rate_limit(&p, &format!("resend:{}", normalize_email(address)), 3, HOUR).await?;
    resend_verification(&p, address).await?;
    Ok(ok())
}

async fn reset_route(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    rate_limit(&p, &format!("reset-ip:{}", limit_ip(&headers)), 20, HOUR).await?;
    let b = parse_object(&body)?;
    let token = string(&b, "token")?;
    len_between("token", token, 10, 200)?;
    let password = string(&b, "password")?;
    len_between("password", password, 1, 200)?;
    reset_password(&p, token, password).await?;
    Ok(ok())
}

/// The link of the verification email: validates the address, then back to the sign-in screen. Past the per-address
/// limit the answer is the same as for a wrong link.
async fn verify_email_route(State(p): State<AppState>, headers: HeaderMap, RawQuery(query): RawQuery) -> ApiResult {
    let token = param(&query, "token").unwrap_or_default();
    let checked = async {
        rate_limit(&p, &format!("verify-ip:{}", limit_ip(&headers)), 30, QUARTER).await?;
        verify_email(&p, &token).await
    };
    let result = match checked.await {
        Ok(()) => "verified=1",
        Err(Error::App { .. }) => "error=invalid_link",
        Err(e) => return Err(e),
    };
    Ok(see_other(&format!("{}/?{result}", app_url(&p))))
}

/// Who an invitation link is for. 400 `INVALID_TOKEN` when invalid, used or expired.
async fn beta_invite(State(p): State<AppState>, headers: HeaderMap, RawQuery(query): RawQuery) -> ApiResult {
    rate_limit(&p, &format!("invite-check:{}", limit_ip(&headers)), 30, QUARTER).await?;
    let token = param(&query, "token").unwrap_or_default();
    let invite = if token.is_empty() { None } else { invitation(&p, &token).await? };
    let invite = invite.ok_or_else(|| Error::msg(ErrorCode::INVALID_TOKEN, "This invitation is invalid, already used or expired."))?;
    Ok(Json(invite).into_response())
}

/* ---------- development ---------- */

#[derive(serde::Serialize, sqlx::FromRow)]
struct DevAccount {
    id: String,
    username: String,
    email: String,
    role: String,
}

/// Development only (MAIL_DEV_LINKS=1): the local test accounts, for the quick account switcher.
async fn dev_accounts(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    if !dev_links_enabled(&p) {
        return Ok(not_found_empty());
    }
    let accounts: Vec<DevAccount> = sqlx::query_as(
        r#"SELECT "id", "username", "email", "role"::text AS "role" FROM "User"
           WHERE "email" LIKE '%' || '@onlycase.local' AND "bannedAt" IS NULL AND "emailVerifiedAt" IS NOT NULL ORDER BY "createdAt" DESC LIMIT 30"#,
    )
    .fetch_all(&p.pool)
    .await?;
    let me = current_user(&p, &headers).await?;
    Ok(Json(json!({ "current": me.map(|u| u.id), "accounts": accounts })).into_response())
}

/// Development only (MAIL_DEV_LINKS=1): signs in as one of the local test accounts without a password.
async fn dev_switch(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    if !dev_links_enabled(&p) {
        return Ok(not_found_empty());
    }
    let b = parse_object(&body)?;
    let user_id = string(&b, "userId")?;
    len_between("userId", user_id, 1, usize::MAX)?;
    let found: Option<String> = sqlx::query_scalar(
        r#"SELECT "id" FROM "User" WHERE "id" = $1 AND "email" LIKE '%' || '@onlycase.local' AND "bannedAt" IS NULL AND "emailVerifiedAt" IS NOT NULL LIMIT 1"#,
    )
    .bind(user_id)
    .fetch_optional(&p.pool)
    .await?;
    let id = found.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    end_session(&p, &headers).await?;
    // Next keeps one Set-Cookie per name: the new session's.
    let session = session_cookies(&p, &headers, &id).await?;
    Ok(with_cookies(ok(), session))
}

/* ---------- language ---------- */

/// Chooses the interface language: a cookie for everyone, plus the account (used for emails) when signed in.
async fn set_locale(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let b = parse_object(&body)?;
    let locale = b.get("locale").and_then(Value::as_str).and_then(Locale::parse).ok_or_else(|| Error::invalid(&["locale"], &invalid_locale_message()))?;
    // A language still behind its flag cannot be chosen yet.
    if !enabled_locales(&p.flags).await?.contains(&locale) {
        return Err(Error::msg(ErrorCode::FEATURE_DISABLED, "This feature is temporarily unavailable."));
    }
    let cookie = locale_cookie(&p, locale);
    if let Some(user) = current_user(&p, &headers).await? {
        sqlx::query(r#"UPDATE "User" SET "locale" = $2 WHERE "id" = $1"#).bind(&user.id).bind(locale.as_str()).execute(&p.pool).await?;
    }
    Ok(with_cookies(Json(json!({ "locale": locale.as_str() })).into_response(), [cookie]))
}

/// zod's message for `z.enum(LOCALES)`: `Invalid option: expected one of "en"|"fr"`.
fn invalid_locale_message() -> String {
    let codes: Vec<String> = platform::i18n::locales().iter().map(|l| format!("\"{l}\"")).collect();
    format!("Invalid option: expected one of {}", codes.join("|"))
}

/* ---------- me ---------- */

async fn me(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    // The bootstrap call of the app: the only one that clears a stale session cookie (`current_user_or_stale`).
    let user = match current_user_or_stale(&p, &headers).await? {
        (Some(user), _) => user,
        (None, clear) => return Ok(with_cookies(Error::msg(ErrorCode::UNAUTHENTICATED, "Sign in to continue.").into_response(), clear)),
    };
    // The language shown is the language of our emails: keep the account in line with the visitor's explicit choice (the
    // cookie). Without a usable cookie, the member's language (browser, else account) goes into both.
    let enabled = enabled_locales(&p.flags).await?;
    let mut set = None;
    match offered_cookie_locale(&headers, &enabled) {
        Some(l) => {
            if user.locale != l.as_str() {
                sqlx::query(r#"UPDATE "User" SET "locale" = $2 WHERE "id" = $1"#).bind(&user.id).bind(l.as_str()).execute(&p.pool).await?;
            }
        }
        None => set = settle_member_locale(&p, &headers, &user.id, Some(&user.locale)).await?,
    }
    Ok(with_cookies(Json(get_profile(&p, &user.id).await?).into_response(), set))
}

/// Lifts a legal hold (`moderation::legal::lift_hold`), then completes the erasures it deferred: served here because the
/// erasure is this crate's (`account_deletion`), which depends on moderation. Body `{ note }` (super admin).
async fn lift_legal_hold(State(p): State<AppState>, Path(id): Path<String>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let admin = platform::auth::require_requisition_access(&p, &headers).await?;
    let v = json_body(&body)?;
    let note = match v.get("note") {
        Some(Value::String(s)) if platform::text::js_len(s) <= moderation::legal::MAX_REASON => s.clone(),
        Some(Value::String(_)) => return Err(Error::invalid(&["note"], format!("Too big: expected string to have <={} characters", moderation::legal::MAX_REASON))),
        _ => return Err(Error::invalid(&["note"], "Invalid input: expected string")),
    };
    moderation::legal::lift_hold(&p, &admin.id, &id, Some(&note)).await?;
    crate::account_deletion::complete_deferred_erasures(&p).await?;
    Ok(ok())
}

/// Erases the signed-in account (POST, so the confirmation password travels in a body).
async fn me_delete(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("delete-account:{}", user.id), 5, HOUR).await?;
    // `await req.json().catch(() => ({}))`: a body that is not JSON reads as `{}`.
    let parsed = optional_json_body(&body)?;
    let b = object(&parsed)?;
    let password = optional_string(b, "password")?;
    if let Some(pw) = password {
        len_between("password", pw, 0, 200)?;
    }
    let erasure_deferred = crate::account_deletion::delete_account(&p, &user.id, password).await?;
    let cleared = end_session(&p, &headers).await?;
    // `erasureDeferred`: part of the data is under a legal hold, its erasure waits (GDPR art. 17(3)(b) and (e)).
    Ok(with_cookies(Json(json!({ "ok": true, "erasureDeferred": erasure_deferred })).into_response(), [cleared]))
}

async fn me_export(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let data = export_user_data(&p, &user.id).await?;
    let mut res = serde_json::to_string_pretty(&data).map_err(|e| Error::internal(e.to_string()))?.into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static(r#"attachment; filename="onlycase-mes-donnees.json""#));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(res)
}

async fn me_history(State(p): State<AppState>, headers: HeaderMap, RawQuery(query): RawQuery) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let q = query_of(query.as_deref());
    let lp = list_params(&q)?;
    for key in ["onlyNew", "bundle"] {
        if q.get(key).is_some_and(|v| v != "1") {
            return Err(Error::invalid(&[key], "Invalid option: expected one of \"1\""));
        }
    }
    let history = HistoryQuery {
        page: lp.page,
        page_size: lp.page_size,
        q: lp.q,
        only_new: q.contains_key("onlyNew"),
        bundle: q.contains_key("bundle"),
        from: lp.from,
        to: end_of_day(lp.to),
        order: lp.order,
    };
    Ok(Json(search_history(&p, &user.id, &history).await?).into_response())
}

async fn me_limit(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let b = parse_object(&body)?;
    let cents = int(&b, "weeklySpendLimitCents")?;
    if cents < 0 {
        return Err(Error::invalid(&["weeklySpendLimitCents"], "Too small: expected number to be >=0"));
    }
    Ok(Json(set_weekly_limit(&p, &user.id, Some(cents)).await?).into_response())
}

async fn me_password(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    rate_limit(&p, &format!("password:{}", user.id), 10, HOUR).await?;
    let b = parse_object(&body)?;
    let current = optional_string(&b, "current")?;
    if let Some(c) = current {
        len_between("current", c, 0, 200)?;
    }
    let password = string(&b, "password")?;
    len_between("password", password, 1, 200)?;
    let session = current_session(&p, &headers).await?;
    // Flag twoFactor: the first password of a Google account needs a recent sign-in (it would unlock the 2FA settings).
    assert_first_password_allowed(&p, &user.id, session.as_ref()).await?;
    change_password(&p, &user.id, current, password).await?;
    // Every session was revoked: keep this device signed in, with its two-factor mark (a moderator keeps moderating).
    let passed = session.is_some_and(|s| s.two_factor_at.is_some());
    let cookies = session_cookies_with(&p, &headers, &user.id, passed).await?;
    Ok(with_cookies(ok(), cookies))
}

async fn me_self_exclusion(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let b = parse_object(&body)?;
    let days = int(&b, "days")?;
    Ok(Json(self_exclude(&p, &user.id, days).await?).into_response())
}

async fn me_terms(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    accept_current_terms(&p, &user.id).await?;
    Ok(ok())
}

/// The member's onboarding tips (`PUT /api/me/tips`): `{ seen?: TipId, off?: boolean, reset?: true }`, behind the
/// `onboardingTips` flag, 120 per hour; answers `{ tipsSeen, tipsOff }` once stored.
async fn me_tips(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    p.flags.require(Flag::OnboardingTips).await?;
    rate_limit(&p, &format!("tips:{}", user.id), 120, HOUR).await?;
    let b = parse_object(&body)?;
    let seen = match b.get("seen") {
        None => None,
        Some(Value::String(s)) if TIP_IDS.contains(&s.as_str()) => Some(s.clone()),
        Some(_) => {
            let ids = TIP_IDS.iter().map(|id| format!("\"{id}\"")).collect::<Vec<_>>().join("|");
            return Err(Error::invalid(&["seen"], format!("Invalid option: expected one of {ids}")));
        }
    };
    let off = match b.get("off") {
        None => None,
        Some(_) => Some(boolean(&b, "off")?),
    };
    let reset = match b.get("reset") {
        None => false,
        Some(Value::Bool(true)) => true,
        Some(_) => return Err(Error::invalid(&["reset"], "Invalid input: expected true")),
    };
    Ok(Json(update_tips(&p, &user.id, &TipsAction { seen, off, reset }).await?).into_response())
}

async fn me_username(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    let b = parse_object(&body)?;
    let username = string(&b, "username")?;
    len_between("username", username, 0, 40)?;
    Ok(Json(change_username(&p, &user.id, platform::text::js_trim(username)).await?).into_response())
}

async fn me_withdrawal_waiver(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user = require_user(&p, &headers).await?;
    waive_withdrawal(&p, &user.id).await?;
    Ok(ok())
}

/* ---------- two-factor authentication (flag twoFactor, src/server/two-factor.ts) ---------- */

/// A sign-in waiting for its two-factor code: only sent to the code step.
const TWO_FACTOR_COOKIE: &str = "oc_2fa";
const TWO_FACTOR_PATH: &str = "/api/auth/two-factor";
const TWO_FACTOR_TTL_S: i64 = crate::two_factor::CHALLENGE_TTL_MS / 1000;

/// The `oc_2fa` cookie (httpOnly, SameSite=Lax, path of the code step); `max_age` 0 clears it.
fn two_factor_cookie(p: &AppState, value: &str, max_age: i64) -> HeaderValue {
    next_cookie(
        TWO_FACTOR_COOKIE,
        value,
        &CookieOptions { path: Some(TWO_FACTOR_PATH), max_age: Some(max_age), secure: p.production(), http_only: true, same_site: Some("lax") },
        p.now(),
    )
}

/// `code` of the 2FA bodies: a string of 1 to 40 characters.
fn code_field(body: &impl BodyBytes) -> Result<String> {
    Ok(code_and_password(body)?.0)
}

/// `{ code, password? }` of the 2FA settings bodies (`password`: at most 200 characters).
fn code_and_password(body: &impl BodyBytes) -> Result<(String, Option<String>)> {
    let b = parse_object(body)?;
    let code = string(&b, "code")?;
    len_between("code", code, 1, 40)?;
    Ok((code.to_string(), password_field(&b)?))
}

fn password_field(b: &serde_json::Map<String, Value>) -> Result<Option<String>> {
    let password = optional_string(b, "password")?;
    if let Some(pw) = password {
        len_between("password", pw, 0, 200)?;
    }
    Ok(password.map(str::to_string))
}

/// Second step of a sign-in with 2FA: the code for the pending sign-in of the `oc_2fa` cookie. Accepted: the session
/// opens, logged under the first step's method; refused: INVALID_CODE, logged too; limited per account and per address.
async fn two_factor_route(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::TwoFactor).await?;
    let code = code_field(&body)?;
    rate_limit(&p, &format!("2fa-ip:{}", limit_ip(&headers)), CODE_ATTEMPTS_PER_IP, TWO_FACTOR_WINDOW).await?;
    let challenge = find_challenge(&p, cookie(&headers, TWO_FACTOR_COOKIE).as_deref()).await?;
    let client = client_of(&headers);
    let method = if challenge.method == "google" { "google" } else { "password" };
    let checked = async {
        limit_account_code_attempts(&p, &challenge.user_id).await?;
        check_second_factor(&p, &challenge.user_id, &code).await
    }
    .await;
    if let Err(e) = checked {
        if e.code() != Some(ErrorCode::RATE_LIMITED) {
            connection_log::record(&p, &client, method, false, Some(&challenge.user_id), Some(failure_reason(&e))).await;
        }
        return Err(e);
    }
    consume_challenge(&p, &challenge.id, &challenge.user_id).await?;
    let mut cookies = vec![two_factor_cookie(&p, "", 0)];
    cookies.extend(session_cookies_with(&p, &headers, &challenge.user_id, true).await?);
    // New sign-in alert (flag loginAlerts): checked and emailed after the answer.
    alert_if_new_device(&p, connection_log::record(&p, &client, method, true, Some(&challenge.user_id), None).await, true);
    Ok(with_cookies(ok(), cookies))
}

async fn me_two_factor(State(p): State<AppState>, headers: HeaderMap) -> ApiResult {
    p.flags.require(Flag::TwoFactor).await?;
    let user = require_user(&p, &headers).await?;
    Ok(Json(two_factor_status(&p, &user).await?).into_response())
}

/// Setup: needs the password again (or, without one, a session opened less than 10 minutes ago).
async fn me_two_factor_setup(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::TwoFactor).await?;
    let user = require_user(&p, &headers).await?;
    let password = password_field(&parse_object(&body)?)?;
    rate_limit(&p, &format!("2fa-setup:{}", user.id), 10, HOUR).await?;
    assert_reauthenticated(&p, &user.id, password.as_deref(), current_session(&p, &headers).await?.as_ref()).await?;
    Ok(Json(start_enrolment(&p, &user).await?).into_response())
}

/// Activation: a first code and the password again; this session passed 2FA, the other sessions are signed out.
async fn me_two_factor_enable(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::TwoFactor).await?;
    let user = require_user(&p, &headers).await?;
    let (code, password) = code_and_password(&body)?;
    limit_code_attempts(&p, &limit_ip(&headers), &user.id).await?;
    let session = current_session(&p, &headers).await?;
    assert_reauthenticated(&p, &user.id, password.as_deref(), session.as_ref()).await?;
    let codes = confirm_enrolment(&p, &user.id, &code, session.as_ref().map(|s| s.id.as_str())).await?;
    Ok(Json(json!({ "recoveryCodes": codes })).into_response())
}

/// Deactivation: a current code (or a recovery code) AND the password again (or a fresh session).
async fn me_two_factor_disable(State(p): State<AppState>, headers: HeaderMap, body: CappedBody) -> ApiResult {
    p.flags.require(Flag::TwoFactor).await?;
    let user = require_user(&p, &headers).await?;
    let (code, password) = code_and_password(&body)?;
    limit_code_attempts(&p, &limit_ip(&headers), &user.id).await?;
    assert_reauthenticated(&p, &user.id, password.as_deref(), current_session(&p, &headers).await?.as_ref()).await?;
    disable_two_factor(&p, &user.id, &code).await?;
    Ok(ok())
}

/// The super admin resets a member's 2FA (journaled); `{ reset }`: whether the account had any.
async fn admin_reset_two_factor(State(p): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> ApiResult {
    p.flags.require(Flag::TwoFactor).await?;
    let admin = require_super_admin(&p, &headers).await?;
    Ok(Json(json!({ "reset": reset_two_factor(&p, &admin.id, &id).await? })).into_response())
}
