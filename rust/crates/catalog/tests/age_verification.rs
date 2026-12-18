//! # Feature: members' age verification at Didit, and the providers' monthly budget
//!
//! A member verifies their age from their profile on Didit's hosted page (age workflow, `DIDIT_AGE_WORKFLOW_ID`). The
//! shared KYC webhook (`/api/kyc/webhook/didit`) dispatches the sessions that aren't a creator's KYC here; the outcome is
//! always read back from Didit's API, and an approved session (with an adult age) sets `User.ageVerifiedAt`. Each new
//! session, KYC or age, draws on Didit's monthly credit: past `DIDIT_MONTHLY_BUDGET_CENTS` in the UTC month, sessions are
//! refused without calling Didit.
//!
//! ## What is tested
//! `catalog::age_verification::{start_age_verification, age_check_state, refresh_age_verification, handle_age_webhook,
//! erase_age_check_sessions, erase_age_check_session, age_provider_name}`, `catalog::verification_budget::{within_budget,
//! usage_month}`, `catalog::kyc_didit::didit_age_outcome`, the dispatch of `catalog::kyc::handle_kyc_webhook`, and the
//! routes `POST /api/age-verification`, `POST /api/age-verification/refresh` — the tests of
//! `src/server/age-verification.test.ts` (the account deletion one is in the identity crate), plus each branch.
//!
//! ## How
//! A fake Didit API served on a local port records every call and answers the decision set for each session (or fails
//! the session creation on demand). Settings changed in the middle of a TS test (`vi.stubEnv`) become a second
//! `Platform` on the same database. State is prepared and read back in SQL.

mod common;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::routing::any;
use axum::{Json, Router};
use catalog::age_verification::{
    age_check_state, age_provider_name, erase_age_check_session, erase_age_check_sessions, handle_age_webhook, refresh_age_verification,
    start_age_verification, AgeCheckState,
};
use catalog::kyc::{handle_kyc_webhook, start_kyc};
use catalog::kyc_didit::didit_age_outcome;
use catalog::verification_budget::{usage_month, within_budget, VerificationKind};
use chrono::NaiveDate;
use common::*;
use hmac::{Hmac, Mac};
use platform::i18n::Locale;
use platform::{AppState, ErrorCode, Platform, Settings};
use serde_json::{json, Value};
use sha2::Sha256;
use test_support::{create_user, NewUser};

const SECRET: &str = "whsec_test";

/// Didit's fake API: the decision each session returns, every call made (method, path, body), and whether creating a
/// session fails.
#[derive(Default)]
struct Fake {
    decisions: HashMap<String, Value>,
    calls: Vec<(String, String, Value)>,
    next: u32,
    fail_create: bool,
}
type Shared = Arc<Mutex<Fake>>;

async fn fake_handler(State(f): State<Shared>, method: Method, uri: Uri, body: String) -> (StatusCode, Json<Value>) {
    let mut f = f.lock().unwrap();
    f.calls.push((method.to_string(), uri.path().to_string(), serde_json::from_str(&body).unwrap_or(Value::Null)));
    if method == Method::POST {
        if f.fail_create {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!("boom")));
        }
        f.next += 1;
        let id = format!("sess-{}", f.next);
        return (StatusCode::CREATED, Json(json!({ "session_id": id, "url": format!("https://verify.didit.test/{id}"), "status": "Not Started" })));
    }
    if method == Method::DELETE {
        return (StatusCode::OK, Json(json!({ "deleted": true })));
    }
    let id = uri.path().split('/').nth(3).unwrap_or("").to_string();
    (StatusCode::OK, Json(f.decisions.get(&id).cloned().unwrap_or(json!({ "status": "In Progress" }))))
}

async fn fake_didit() -> (Shared, String) {
    let state: Shared = Arc::default();
    let app = Router::new().route("/v3/session/{*rest}", any(fake_handler)).route("/v3/session/", any(fake_handler)).with_state(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (state, url)
}

/// The `beforeEach` of the TS test: Didit for both KYC and age, budget settings unset.
fn didit_settings(s: Settings, url: &str) -> Settings {
    s.with("AGE_VERIFICATION", "didit")
        .with("KYC_VERIFICATION", "didit")
        .with("DIDIT_API_KEY", "key_test")
        .with("DIDIT_WORKFLOW_ID", "wf_kyc")
        .with("DIDIT_AGE_WORKFLOW_ID", "wf_age")
        .with("DIDIT_WEBHOOK_SECRET", SECRET)
        .with("DIDIT_API_URL", url)
        .with("APP_URL", "http://localhost:3000")
}

struct Age {
    ctx: Ctx,
    fake: Shared,
    url: String,
    /// "max": a member whose age isn't verified yet.
    user: String,
}

async fn age_setup(extra: &[(&str, &str)]) -> Age {
    let (fake, url) = fake_didit().await;
    let (u, extra) = (url.clone(), extra.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect::<Vec<_>>());
    let ctx = setup_with(move |s| extra.iter().fold(didit_settings(s, &u), |s, (k, v)| s.with(k, v))).await;
    let user = member(&ctx, "max").await;
    Age { ctx, fake, url, user }
}

/// The same database with other settings (`vi.stubEnv` in the middle of a TS test).
fn platform_with(a: &Age, extra: &[(&str, &str)]) -> AppState {
    let s = didit_settings(Settings::development().with("STORAGE_DIR", a.ctx.storage.path().to_str().unwrap()), &a.url);
    Arc::new(Platform::for_tests(a.ctx.db.pool.clone(), extra.iter().fold(s, |s, (k, v)| s.with(k, v))))
}

/// A member with a verified email but no verified age.
async fn member(ctx: &Ctx, name: &str) -> String {
    create_user(&ctx.p.pool, NewUser { email: &format!("{name}@test.local"), username: name, email_verified: true, ..Default::default() }).await
}

fn hmac_hex(data: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(data);
    hex::encode(mac.finalize().into_bytes())
}

fn signed(body: Value) -> (Vec<u8>, HeaderMap) {
    let raw = body.to_string().into_bytes();
    let mut h = HeaderMap::new();
    h.insert("x-timestamp", chrono::Utc::now().timestamp().to_string().parse().unwrap());
    h.insert("x-signature", hmac_hex(&raw).parse().unwrap());
    (raw, h)
}

fn adult_face() -> Value {
    json!({ "status": "Approved", "liveness_checks": [{ "age_estimation": 27.4 }] })
}
fn last_session(fake: &Shared) -> String {
    format!("sess-{}", fake.lock().unwrap().next)
}
fn posts(fake: &Shared) -> usize {
    fake.lock().unwrap().calls.iter().filter(|c| c.0 == "POST").count()
}
async fn verified(ctx: &Ctx, user: &str) -> bool {
    sqlx::query_scalar(r#"SELECT "ageVerifiedAt" IS NOT NULL FROM "User" WHERE "id" = $1"#).bind(user).fetch_one(&ctx.p.pool).await.unwrap()
}
async fn state_of(ctx: &Ctx, p: &Platform, user: &str) -> AgeCheckState {
    let at = sqlx::query_scalar(r#"SELECT "ageVerifiedAt" FROM "User" WHERE "id" = $1"#).bind(user).fetch_one(&ctx.p.pool).await.unwrap();
    age_check_state(p, user, at).await.unwrap()
}
fn state(status: Option<&str>, available: bool) -> AgeCheckState {
    AgeCheckState { age_check_status: status.map(str::to_string), age_check_available: available }
}
/// This month's (spentCents, sessions) at Didit, `None` without a row.
async fn usage(ctx: &Ctx) -> Option<(i32, i32)> {
    sqlx::query_as(r#"SELECT "spentCents", "sessions" FROM "ProviderUsage" WHERE "provider" = 'didit' AND "month" = $1"#)
        .bind(usage_month(ctx.p.now()))
        .fetch_optional(&ctx.p.pool)
        .await
        .unwrap()
}
async fn sessions(ctx: &Ctx) -> i64 {
    scalar_i64(ctx, r#"SELECT count(*) FROM "AgeCheckSession""#).await
}

/* ---------- members' age verification (Didit) ---------- */

/// A session opens on the age workflow (vendor_data = the member, back to `/#age`) and is reused while it is pending.
#[tokio::test]
async fn opens_a_session_on_the_age_workflow_and_reuses_it_while_it_is_pending() {
    let a = age_setup(&[]).await;
    let url = start_age_verification(&a.ctx.p, &a.user, Locale::FR).await.unwrap().url;
    assert_eq!(url, format!("https://verify.didit.test/{}", last_session(&a.fake)));
    let (method, path, body) = a.fake.lock().unwrap().calls[0].clone();
    assert_eq!((method.as_str(), path.as_str()), ("POST", "/v3/session/"));
    assert_eq!(
        body,
        json!({ "workflow_id": "wf_age", "vendor_data": a.user, "callback": "http://localhost:3000/#age", "language": "fr", "contact_details": { "email": "max@test.local" } })
    );
    assert_eq!(start_age_verification(&a.ctx.p, &a.user, Locale::FR).await.unwrap().url, url);
    assert_eq!(a.fake.lock().unwrap().calls.len(), 1);
    assert!(!verified(&a.ctx, &a.user).await);
    assert_eq!(state_of(&a.ctx, &a.ctx.p, &a.user).await, state(Some("PENDING"), true));
}

/// A pending session older than an hour isn't reused: a new one opens (and is paid for).
#[tokio::test]
async fn a_pending_session_older_than_an_hour_is_not_reused() {
    let a = age_setup(&[]).await;
    let first = start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap().url;
    exec(&a.ctx, r#"UPDATE "AgeCheckSession" SET "createdAt" = "createdAt" - interval '61 minutes'"#).await;
    let second = start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap().url;
    assert_ne!(first, second);
    assert_eq!(usage(&a.ctx).await, Some((40, 2)));
}

/// The shared KYC webhook verifies the age: forged calls are refused, the outcome comes from Didit's API (not the body),
/// and a verified member can't start again.
#[tokio::test]
async fn verifies_the_age_on_the_shared_kyc_webhook_reading_the_outcome_from_didit() {
    let a = age_setup(&[]).await;
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
    let id = last_session(&a.fake);
    a.fake.lock().unwrap().decisions.insert(id.clone(), adult_face());
    let (raw, mut forged) = signed(json!({ "session_id": id }));
    forged.insert("x-signature", "00".parse().unwrap());
    assert_eq!(code(handle_kyc_webhook(&a.ctx.p, "didit", &raw, &forged).await), ErrorCode::INVALID_SIGNATURE);
    assert!(!verified(&a.ctx, &a.user).await);

    // Through the HTTP route; the body's status is ignored: the API is the source of truth.
    let (raw, h) = signed(json!({ "session_id": id, "status": "Declined" }));
    let extra: Vec<(&str, &str)> = h.iter().map(|(k, v)| (k.as_str(), v.to_str().unwrap())).collect();
    let r = send(&a.ctx, "POST", "/api/kyc/webhook/didit", None, Some("application/json"), raw, &extra).await;
    assert_eq!((r.status, r.json()), (StatusCode::OK, json!({ "ok": true })));
    assert!(verified(&a.ctx, &a.user).await);
    assert_eq!(state_of(&a.ctx, &a.ctx.p, &a.user).await, state(Some("APPROVED"), true));
    assert_eq!(code(start_age_verification(&a.ctx.p, &a.user, Locale::EN).await), ErrorCode::AGE_ALREADY_VERIFIED);
}

/// The webhook is authenticated with the secret alone: it works when only the age workflow is configured.
#[tokio::test]
async fn authenticates_the_webhook_with_the_secret_alone_when_only_the_age_workflow_is_configured() {
    let a = age_setup(&[]).await;
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
    let age_only = platform_with(&a, &[("DIDIT_WORKFLOW_ID", "")]);
    let id = last_session(&a.fake);
    a.fake.lock().unwrap().decisions.insert(id.clone(), adult_face());
    let (raw, h) = signed(json!({ "session_id": id }));
    handle_kyc_webhook(&age_only, "didit", &raw, &h).await.unwrap();
    assert!(verified(&a.ctx, &a.user).await);
}

/// Without the webhook secret, the webhook is refused as unavailable (KYC's error: it is the KYC provider's webhook).
#[tokio::test]
async fn the_webhook_needs_the_secret() {
    let a = age_setup(&[]).await;
    let no_secret = platform_with(&a, &[("DIDIT_WEBHOOK_SECRET", "")]);
    let (raw, h) = signed(json!({ "session_id": "sess-1" }));
    assert_eq!(code(handle_kyc_webhook(&no_secret, "didit", &raw, &h).await), ErrorCode::KYC_PROVIDER_UNAVAILABLE);
    assert!(a.fake.lock().unwrap().calls.is_empty());
}

/// A webhook about a session that is neither a KYC nor an age check is acknowledged without calling Didit; an unknown
/// provider or session gives false.
#[tokio::test]
async fn ignores_a_webhook_about_a_session_we_dont_know() {
    let a = age_setup(&[]).await;
    let (raw, h) = signed(json!({ "session_id": "someone-else" }));
    handle_kyc_webhook(&a.ctx.p, "didit", &raw, &h).await.unwrap();
    assert!(!handle_age_webhook(&a.ctx.p, "didit", "someone-else").await.unwrap());
    assert!(!handle_age_webhook(&a.ctx.p, "acme", "sess-1").await.unwrap());
    assert!(a.fake.lock().unwrap().calls.is_empty());
}

/// Back from Didit, the refresh reads the outcome; an approved check with a minor's age is declined, the age stays
/// unverified and a new attempt opens a new session.
#[tokio::test]
async fn refreshes_on_return_a_declined_check_leaves_the_age_unverified_and_a_new_attempt_opens_a_new_session() {
    let a = age_setup(&[]).await;
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
    let first = last_session(&a.fake);
    assert_eq!(refresh_age_verification(&a.ctx.p, &a.user).await.unwrap(), state(Some("PENDING"), true));
    a.fake.lock().unwrap().decisions.insert(first.clone(), json!({ "status": "Approved", "liveness_checks": [{ "age_estimation": 16 }] }));
    assert_eq!(refresh_age_verification(&a.ctx.p, &a.user).await.unwrap(), state(Some("DECLINED"), true));
    assert!(!verified(&a.ctx, &a.user).await);
    let url = start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap().url;
    assert_eq!(url, format!("https://verify.didit.test/{}", last_session(&a.fake)));
    assert_ne!(last_session(&a.fake), first);
}

/// Without a pending session the refresh calls nothing and only reports the state.
#[tokio::test]
async fn refresh_without_a_pending_session_only_reports_the_state() {
    let a = age_setup(&[]).await;
    assert_eq!(refresh_age_verification(&a.ctx.p, &a.user).await.unwrap(), state(None, true));
    assert_eq!(refresh_age_verification(&a.ctx.p, &a.ctx.buyer).await.unwrap(), state(Some("APPROVED"), true));
    assert!(a.fake.lock().unwrap().calls.is_empty());
}

/// A check Didit declines on review after approving it takes the verification back.
#[tokio::test]
async fn takes_the_verification_back_when_didit_declines_an_approved_check_on_review() {
    let a = age_setup(&[]).await;
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
    let id = last_session(&a.fake);
    a.fake.lock().unwrap().decisions.insert(id.clone(), adult_face());
    refresh_age_verification(&a.ctx.p, &a.user).await.unwrap();
    assert!(verified(&a.ctx, &a.user).await);
    a.fake.lock().unwrap().decisions.insert(id.clone(), json!({ "status": "Declined" }));
    let (raw, h) = signed(json!({ "session_id": id }));
    handle_kyc_webhook(&a.ctx.p, "didit", &raw, &h).await.unwrap();
    assert!(!verified(&a.ctx, &a.user).await);
    assert_eq!(state_of(&a.ctx, &a.ctx.p, &a.user).await, state(Some("DECLINED"), true));
}

/// An approval never verifies a deleted account, and doesn't move an existing verification date.
#[tokio::test]
async fn an_approval_skips_a_deleted_account_and_keeps_an_earlier_date() {
    let a = age_setup(&[]).await;
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
    let id = last_session(&a.fake);
    a.fake.lock().unwrap().decisions.insert(id.clone(), adult_face());
    exec(&a.ctx, &format!(r#"UPDATE "User" SET "deletedAt" = now() WHERE "id" = '{}'"#, a.user)).await;
    assert!(handle_age_webhook(&a.ctx.p, "didit", &id).await.unwrap());
    assert!(!verified(&a.ctx, &a.user).await);
    assert_eq!(scalar_str(&a.ctx, r#"SELECT "status"::text FROM "AgeCheckSession""#).await, "APPROVED");
}

/// Unavailable without a configured provider (mock, or Didit without the age workflow); switched off with the
/// ageVerification flag; Didit is never called.
#[tokio::test]
async fn is_unavailable_without_a_configured_provider_and_switched_off_with_the_age_verification_flag() {
    let a = age_setup(&[("AGE_VERIFICATION", "mock")]).await;
    assert_eq!(age_provider_name(&a.ctx.p), None);
    assert_eq!(code(start_age_verification(&a.ctx.p, &a.user, Locale::EN).await), ErrorCode::AGE_PROVIDER_UNAVAILABLE);
    assert_eq!(state_of(&a.ctx, &a.ctx.p, &a.user).await, state(None, false));
    let no_workflow = platform_with(&a, &[("DIDIT_AGE_WORKFLOW_ID", "")]);
    assert_eq!(age_provider_name(&no_workflow), Some("didit"));
    let e = start_age_verification(&no_workflow, &a.user, Locale::EN).await.unwrap_err();
    assert_eq!((e.code(), e.message()), (Some(ErrorCode::AGE_PROVIDER_UNAVAILABLE), "Age verification is not available yet.".to_string()));

    set_flag(&a.ctx, "ageVerification", false).await;
    assert_eq!(code(start_age_verification(&a.ctx.p, &a.user, Locale::EN).await), ErrorCode::FEATURE_DISABLED);
    assert_eq!(code(refresh_age_verification(&a.ctx.p, &a.user).await), ErrorCode::FEATURE_DISABLED);
    assert!(a.fake.lock().unwrap().calls.is_empty());
}

/// At most 5 new sessions a day per member (`age:{userId}`); the reused one doesn't count.
#[tokio::test]
async fn opens_at_most_five_new_sessions_a_day() {
    let a = age_setup(&[]).await;
    for _ in 0..5 {
        start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
        start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap(); // reused
        exec(&a.ctx, r#"UPDATE "AgeCheckSession" SET "status" = 'EXPIRED'"#).await;
    }
    assert_eq!(code(start_age_verification(&a.ctx.p, &a.user, Locale::EN).await), ErrorCode::RATE_LIMITED);
    assert_eq!(posts(&a.fake), 5);
}

/// The account deletion's erasure deletes each session at Didit; a session of an unknown provider is skipped as done, a
/// Didit failure gives false.
#[tokio::test]
async fn erases_the_sessions_at_didit() {
    let a = age_setup(&[]).await;
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
    let id = last_session(&a.fake);
    erase_age_check_sessions(&a.ctx.p, &[("didit".into(), id.clone()), ("mock".into(), "ignored".into())]).await;
    let calls = a.fake.lock().unwrap().calls.clone();
    assert_eq!(calls.len(), 2);
    assert_eq!((calls[1].0.as_str(), calls[1].1.as_str()), ("DELETE", format!("/v3/session/{id}/delete/").as_str()));
    assert!(erase_age_check_session(&a.ctx.p, "mock", "x").await);
    let unconfigured = platform_with(&a, &[("DIDIT_AGE_WORKFLOW_ID", "")]);
    assert!(!erase_age_check_session(&unconfigured, "didit", "x").await);
}

/// The routes: a session is required; start answers `{ url }`, refresh `{ ageCheckStatus, ageCheckAvailable }`.
#[tokio::test]
async fn routes_need_a_session_and_answer_the_url_then_the_state() {
    let a = age_setup(&[]).await;
    for path in ["/api/age-verification", "/api/age-verification/refresh"] {
        let r = json_req(&a.ctx, "POST", path, None, json!({})).await;
        assert_eq!((r.status, r.code()), (StatusCode::UNAUTHORIZED, json!("UNAUTHENTICATED")), "{path}");
    }
    let cookie = cookie_for(&a.ctx, &a.user).await;
    let r = json_req(&a.ctx, "POST", "/api/age-verification", Some(&cookie), json!({})).await;
    assert_eq!((r.status, r.json()), (StatusCode::OK, json!({ "url": format!("https://verify.didit.test/{}", last_session(&a.fake)) })));
    let id = last_session(&a.fake);
    a.fake.lock().unwrap().decisions.insert(id, json!({ "status": "Approved", "id_verifications": [{ "age": 40 }] }));
    let r = json_req(&a.ctx, "POST", "/api/age-verification/refresh", Some(&cookie), json!({})).await;
    assert_eq!((r.status, r.json()), (StatusCode::OK, json!({ "ageCheckStatus": "APPROVED", "ageCheckAvailable": true })));
    let r = json_req(&a.ctx, "POST", "/api/age-verification", Some(&cookie), json!({})).await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, json!("AGE_ALREADY_VERIFIED")));
}

/* ---------- Didit monthly budget ---------- */

/// Each new session's cost counts, not the reused ones; a session past the budget is refused (503) without calling
/// Didit; a raised budget lets it through.
#[tokio::test]
async fn counts_each_new_sessions_cost_not_the_reused_ones_and_refuses_a_session_past_the_budget() {
    let a = age_setup(&[("DIDIT_MONTHLY_BUDGET_CENTS", "50")]).await;
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap(); // reused: free
    assert_eq!(usage(&a.ctx).await, Some((20, 1)));
    let m1 = member(&a.ctx, "m1").await;
    start_age_verification(&a.ctx.p, &m1, Locale::EN).await.unwrap();
    assert_eq!(usage(&a.ctx).await, Some((40, 2)));

    let third = member(&a.ctx, "m2").await;
    let e = start_age_verification(&a.ctx.p, &third, Locale::EN).await.unwrap_err();
    assert_eq!(
        (e.code(), e.code().map(ErrorCode::status), e.message()),
        (Some(ErrorCode::VERIFICATION_BUDGET_REACHED), Some(503), "Verifications are paused until next month: this month's quota is used up.".to_string())
    );
    assert_eq!(posts(&a.fake), 2); // Didit never called for the refused one
    assert_eq!(sessions(&a.ctx).await, 2);
    let cookie = cookie_for(&a.ctx, &third).await;
    let r = json_req(&a.ctx, "POST", "/api/age-verification", Some(&cookie), json!({})).await;
    assert_eq!((r.status, r.code()), (StatusCode::SERVICE_UNAVAILABLE, json!("VERIFICATION_BUDGET_REACHED")));

    // A raised budget (paid plan) lets it through.
    let raised = platform_with(&a, &[("DIDIT_MONTHLY_BUDGET_CENTS", "60")]);
    start_age_verification(&raised, &third, Locale::EN).await.unwrap();
    assert_eq!(usage(&a.ctx).await, Some((60, 3)));
}

/// The budget is shared with the creators' KYC, at its own cost (33 cents).
#[tokio::test]
async fn is_shared_with_the_creators_kyc_at_its_own_cost() {
    let a = age_setup(&[("DIDIT_MONTHLY_BUDGET_CENTS", "40")]).await;
    start_kyc(&a.ctx.p, &a.ctx.creator, Locale::EN).await.unwrap();
    assert_eq!(usage(&a.ctx).await, Some((33, 1)));
    assert_eq!(code(start_age_verification(&a.ctx.p, &a.user, Locale::EN).await), ErrorCode::VERIFICATION_BUDGET_REACHED);
    // And the other way round: the KYC is refused once the age checks took the credit.
    let b = age_setup(&[("DIDIT_MONTHLY_BUDGET_CENTS", "40")]).await;
    start_age_verification(&b.ctx.p, &b.user, Locale::EN).await.unwrap();
    assert_eq!(code(start_kyc(&b.ctx.p, &b.ctx.creator, Locale::EN).await), ErrorCode::VERIFICATION_BUDGET_REACHED);
    assert_eq!(scalar_i64(&b.ctx, r#"SELECT count(*) FROM "KycSession""#).await, 0);
}

/// A new month starts again from zero.
#[tokio::test]
async fn starts_again_from_zero_the_next_month() {
    let a = age_setup(&[("DIDIT_MONTHLY_BUDGET_CENTS", "20")]).await;
    exec(&a.ctx, r#"INSERT INTO "ProviderUsage" ("provider", "month", "spentCents", "sessions", "updatedAt") VALUES ('didit', '2020-01', 20, 1, now())"#).await;
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
    assert_eq!(usage(&a.ctx).await, Some((20, 1)));
}

/// The month is the UTC calendar month of the (simulated) clock: the last minute of December still counts in December,
/// the first of January in a new month.
#[tokio::test]
async fn the_month_follows_the_clock_in_utc() {
    let a = age_setup(&[("DIDIT_MONTHLY_BUDGET_CENTS", "20")]).await;
    let at = |d: u32, m: u32, y: i32, h: u32, min: u32| NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, min, 0).unwrap();
    assert_eq!(usage_month(at(31, 12, 2026, 23, 59)), "2026-12");
    assert_eq!(usage_month(at(1, 1, 2027, 0, 0)), "2027-01");
    a.ctx.p.clock.set(at(31, 12, 2026, 23, 59));
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
    let m1 = member(&a.ctx, "m1").await;
    assert_eq!(code(start_age_verification(&a.ctx.p, &m1, Locale::EN).await), ErrorCode::VERIFICATION_BUDGET_REACHED);
    a.ctx.p.clock.set(at(1, 1, 2027, 0, 0));
    start_age_verification(&a.ctx.p, &m1, Locale::EN).await.unwrap();
    let rows: Vec<(String, i32)> = sqlx::query_as(r#"SELECT "month", "spentCents" FROM "ProviderUsage" ORDER BY 1"#).fetch_all(&a.ctx.p.pool).await.unwrap();
    assert_eq!(rows, [("2026-12".to_string(), 20), ("2027-01".to_string(), 20)]);
}

/// A Didit failure counts nothing and records no session.
#[tokio::test]
async fn counts_nothing_when_didit_fails_to_open_the_session() {
    let a = age_setup(&[]).await;
    a.fake.lock().unwrap().fail_create = true;
    let e = start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap_err();
    assert_eq!(e.code(), None); // an unexpected error: 500
    assert_eq!(usage(&a.ctx).await.map_or(0, |u| u.0), 0);
    assert_eq!(sessions(&a.ctx).await, 0);
}

/// Of two concurrent starts, only one takes the last of the budget; the other is refused.
#[tokio::test]
async fn lets_only_one_of_two_concurrent_sessions_take_the_last_of_the_budget() {
    let a = age_setup(&[("DIDIT_MONTHLY_BUDGET_CENTS", "20")]).await;
    let m3 = member(&a.ctx, "m3").await;
    let (r1, r2) = tokio::join!(start_age_verification(&a.ctx.p, &a.user, Locale::EN), start_age_verification(&a.ctx.p, &m3, Locale::EN));
    let results = [r1, r2];
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    let refused = results.into_iter().find_map(|r| r.err()).unwrap();
    assert_eq!(refused.code(), Some(ErrorCode::VERIFICATION_BUDGET_REACHED));
    assert_eq!(usage(&a.ctx).await, Some((20, 1)));
    assert_eq!(posts(&a.fake), 1);
}

/// Budget settings: whole non-negative cents (spaces trimmed), anything else falls back to the default; a provider
/// without a budget just runs the session.
#[tokio::test]
async fn reads_the_budget_settings_and_skips_providers_without_a_budget() {
    // " 20 " is 20 cents; "-5" and "2.5" fall back to the defaults (20 for an age check, 33 for a KYC).
    let a = age_setup(&[("DIDIT_MONTHLY_BUDGET_CENTS", " 53 "), ("DIDIT_AGE_COST_CENTS", "-5"), ("DIDIT_KYC_COST_CENTS", "2.5")]).await;
    start_age_verification(&a.ctx.p, &a.user, Locale::EN).await.unwrap();
    assert_eq!(usage(&a.ctx).await, Some((20, 1)));
    start_kyc(&a.ctx.p, &a.ctx.creator, Locale::EN).await.unwrap();
    assert_eq!(usage(&a.ctx).await, Some((53, 2)));
    let custom = platform_with(&a, &[("DIDIT_MONTHLY_BUDGET_CENTS", "60"), ("DIDIT_AGE_COST_CENTS", "7")]);
    let m1 = member(&a.ctx, "m1").await;
    start_age_verification(&custom, &m1, Locale::EN).await.unwrap();
    assert_eq!(usage(&a.ctx).await, Some((60, 3)));

    let ran = within_budget(&a.ctx.p, "acme", VerificationKind::Age, || async { Ok(42) }).await.unwrap();
    assert_eq!(ran, 42);
    assert_eq!(scalar_i64(&a.ctx, r#"SELECT count(*) FROM "ProviderUsage" WHERE "provider" = 'acme'"#).await, 0);
}

/* ---------- Didit age outcome ---------- */

/// An approved age check needs an adult age: a liveness estimate or an ID document; other statuses map as for KYC.
#[test]
fn needs_an_adult_age_a_liveness_estimate_or_an_id_document() {
    assert_eq!(didit_age_outcome(&adult_face()), "APPROVED");
    assert_eq!(didit_age_outcome(&json!({ "status": "Approved", "id_verifications": [{ "age": 40 }] })), "APPROVED");
    assert_eq!(didit_age_outcome(&json!({ "status": "Approved", "liveness_checks": [{ "age_estimation": 17.9 }] })), "DECLINED");
    assert_eq!(didit_age_outcome(&json!({ "status": "Approved", "liveness_checks": [{ "age_estimation": null }], "id_verifications": null })), "DECLINED");
    assert_eq!(didit_age_outcome(&json!({ "status": "Approved" })), "DECLINED");
    assert_eq!(didit_age_outcome(&json!({ "status": "Declined" })), "DECLINED");
    assert_eq!(didit_age_outcome(&json!({ "status": "Expired" })), "EXPIRED");
    assert_eq!(didit_age_outcome(&json!({ "status": "In Review" })), "PENDING");
}
