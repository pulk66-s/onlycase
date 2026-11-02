//! Port of `src/server/kyc.test.ts`: creator KYC at Didit, against a fake Didit API served on a local port.

mod common;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::routing::any;
use axum::{Json, Router};
use catalog::creator::get_studio;
use catalog::kyc::{erase_kyc_sessions, handle_kyc_webhook, refresh_kyc, start_kyc, KycState};
use catalog::kyc_didit::{didit_outcome, verify_didit_webhook};
use common::*;
use hmac::{Hmac, Mac};
use platform::i18n::Locale;
use platform::ErrorCode;
use serde_json::{json, Value};
use sha2::Sha256;

const SECRET: &str = "whsec_test";

/// Didit's fake API: the decision each session returns, and every call made (method, path, body, api key).
#[derive(Default)]
struct Fake {
    decisions: HashMap<String, Value>,
    calls: Vec<(String, String, Value, String)>,
    next: u32,
}
type Shared = Arc<Mutex<Fake>>;

async fn fake_handler(State(f): State<Shared>, method: Method, uri: Uri, headers: HeaderMap, body: String) -> (StatusCode, Json<Value>) {
    let mut f = f.lock().unwrap();
    let key = headers.get("x-api-key").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    f.calls.push((method.to_string(), uri.path().to_string(), serde_json::from_str(&body).unwrap_or(Value::Null), key));
    if method == Method::POST {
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

async fn kyc_setup() -> (Ctx, Shared) {
    let (fake, url) = fake_didit().await;
    let ctx = setup_with(move |s| {
        s.with("KYC_VERIFICATION", "didit")
            .with("DIDIT_API_KEY", "key_test")
            .with("DIDIT_WORKFLOW_ID", "wf_test")
            .with("DIDIT_WEBHOOK_SECRET", SECRET)
            .with("DIDIT_API_URL", &url)
            .with("APP_URL", "http://localhost:3000")
    })
    .await;
    (ctx, fake)
}

fn hmac_hex(data: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(data);
    hex::encode(mac.finalize().into_bytes())
}

fn signed(body: Value, ts: i64) -> (Vec<u8>, HeaderMap) {
    let raw = body.to_string().into_bytes();
    let mut h = HeaderMap::new();
    h.insert("x-timestamp", ts.to_string().parse().unwrap());
    h.insert("x-signature", hmac_hex(&raw).parse().unwrap());
    (raw, h)
}

fn now_s() -> i64 {
    chrono::Utc::now().timestamp()
}

async fn creator_id(ctx: &Ctx) -> String {
    scalar_str(ctx, &format!(r#"SELECT "id" FROM "Creator" WHERE "userId" = '{}'"#, ctx.creator)).await
}
async fn verified(ctx: &Ctx) -> bool {
    sqlx::query_scalar(r#"SELECT "kycVerifiedAt" IS NOT NULL FROM "Creator" WHERE "userId" = $1"#).bind(&ctx.creator).fetch_one(&ctx.p.pool).await.unwrap()
}
fn last_session(fake: &Shared) -> String {
    format!("sess-{}", fake.lock().unwrap().next)
}
fn adult() -> Value {
    json!({ "status": "Approved", "id_verifications": [{ "age": 31 }] })
}
fn state(status: Option<&str>, available: bool) -> KycState {
    KycState { kyc_status: status.map(str::to_string), kyc_available: available }
}

#[tokio::test]
async fn opens_a_session_for_the_creator_and_reuses_it_while_it_is_pending() {
    let (ctx, fake) = kyc_setup().await;
    let url = start_kyc(&ctx.p, &ctx.creator, Locale::Fr).await.unwrap().url;
    assert_eq!(url, format!("https://verify.didit.test/{}", last_session(&fake)));
    let (method, path, body, key) = fake.lock().unwrap().calls[0].clone();
    assert_eq!((method.as_str(), path.as_str(), key.as_str()), ("POST", "/v3/session/", "key_test"));
    assert_eq!(
        body,
        json!({ "workflow_id": "wf_test", "vendor_data": creator_id(&ctx).await, "callback": "http://localhost:3000/#studio", "language": "fr", "contact_details": { "email": "c@test.local" } })
    );
    assert_eq!(start_kyc(&ctx.p, &ctx.creator, Locale::Fr).await.unwrap().url, url);
    assert_eq!(fake.lock().unwrap().calls.len(), 1);
    let c = get_studio(&ctx.p, &ctx.creator).await.unwrap().creator.unwrap();
    assert_eq!((c.kyc_verified, c.kyc), (false, state(Some("PENDING"), true)));
}

#[tokio::test]
async fn verifies_the_creator_on_a_signed_webhook_reading_the_outcome_from_didit() {
    let (ctx, fake) = kyc_setup().await;
    start_kyc(&ctx.p, &ctx.creator, Locale::En).await.unwrap();
    let id = last_session(&fake);
    fake.lock().unwrap().decisions.insert(id.clone(), adult());

    // Forged or stale calls are refused, whatever their body says (here through the HTTP route).
    let (raw, mut h) = signed(json!({ "session_id": id }), now_s());
    h.insert("x-signature", "00".parse().unwrap());
    assert_eq!(code(handle_kyc_webhook(&ctx.p, "didit", &raw, &h).await), ErrorCode::INVALID_SIGNATURE);
    let (raw, h) = signed(json!({ "session_id": id }), now_s() - 600);
    let extra: Vec<(&str, &str)> = h.iter().map(|(k, v)| (k.as_str(), v.to_str().unwrap())).collect();
    let r = send(&ctx, "POST", "/api/kyc/webhook/didit", None, Some("application/json"), raw, &extra).await;
    assert_eq!((r.status, r.code()), (StatusCode::UNAUTHORIZED, json!("INVALID_SIGNATURE")));
    assert!(!verified(&ctx).await);

    let (raw, h) = signed(json!({ "session_id": id, "status": "Declined" }), now_s());
    let extra: Vec<(&str, &str)> = h.iter().map(|(k, v)| (k.as_str(), v.to_str().unwrap())).collect();
    let r = send(&ctx, "POST", "/api/kyc/webhook/didit", None, Some("application/json"), raw, &extra).await;
    assert_eq!((r.status, r.json()), (StatusCode::OK, json!({ "ok": true })));
    assert!(verified(&ctx).await);
    let c = get_studio(&ctx.p, &ctx.creator).await.unwrap().creator.unwrap();
    assert_eq!((c.kyc_verified, c.kyc), (true, state(Some("APPROVED"), true)));
    assert_eq!(code(start_kyc(&ctx.p, &ctx.creator, Locale::En).await), ErrorCode::KYC_ALREADY_VERIFIED);
}

#[tokio::test]
async fn ignores_a_webhook_about_an_unknown_session_and_refuses_an_unknown_provider() {
    let (ctx, fake) = kyc_setup().await;
    let (raw, h) = signed(json!({ "session_id": "someone-else" }), now_s());
    handle_kyc_webhook(&ctx.p, "didit", &raw, &h).await.unwrap();
    assert!(fake.lock().unwrap().calls.is_empty());
    assert_eq!(code(handle_kyc_webhook(&ctx.p, "acme", &raw, &h).await), ErrorCode::KYC_PROVIDER_UNAVAILABLE);
}

#[tokio::test]
async fn refreshes_a_pending_session_and_takes_the_verification_back_when_didit_revokes_it() {
    let (ctx, fake) = kyc_setup().await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let r = json_req(&ctx, "POST", "/api/creator/kyc", Some(&cookie), json!({})).await;
    let id = last_session(&fake);
    assert_eq!(r.json(), json!({ "url": format!("https://verify.didit.test/{id}") }));
    assert_eq!(refresh_kyc(&ctx.p, &ctx.creator).await.unwrap(), state(Some("PENDING"), true));
    fake.lock().unwrap().decisions.insert(id.clone(), adult());
    let r = json_req(&ctx, "POST", "/api/creator/kyc/refresh", Some(&cookie), json!({})).await;
    assert_eq!(r.json(), json!({ "kycStatus": "APPROVED", "kycAvailable": true }));

    fake.lock().unwrap().decisions.insert(id.clone(), json!({ "status": "Kyc Expired" }));
    let (raw, h) = signed(json!({ "session_id": id }), now_s());
    handle_kyc_webhook(&ctx.p, "didit", &raw, &h).await.unwrap();
    assert!(!verified(&ctx).await);
    let c = get_studio(&ctx.p, &ctx.creator).await.unwrap().creator.unwrap();
    assert_eq!((c.kyc_verified, c.kyc), (false, state(Some("EXPIRED"), true)));
    // A new attempt opens a new session.
    let url = start_kyc(&ctx.p, &ctx.creator, Locale::En).await.unwrap().url;
    assert_eq!(url, format!("https://verify.didit.test/{}", last_session(&fake)));
    assert_ne!(last_session(&fake), id);
}

#[tokio::test]
async fn is_unavailable_without_a_configured_provider() {
    let ctx = setup().await;
    exec(&ctx, r#"UPDATE "Creator" SET "kycVerifiedAt" = NULL"#).await;
    assert_eq!(code(start_kyc(&ctx.p, &ctx.creator, Locale::En).await), ErrorCode::KYC_PROVIDER_UNAVAILABLE);
    let c = get_studio(&ctx.p, &ctx.creator).await.unwrap().creator.unwrap();
    assert_eq!(c.kyc, state(None, false));
    let missing_key = setup_with(|s| s.with("KYC_VERIFICATION", "didit").with("DIDIT_WORKFLOW_ID", "wf").with("DIDIT_WEBHOOK_SECRET", "s")).await;
    assert_eq!(code(start_kyc(&missing_key.p, &missing_key.creator, Locale::En).await), ErrorCode::KYC_PROVIDER_UNAVAILABLE);
}

#[tokio::test]
async fn is_switched_off_with_the_kyc_verification_flag() {
    let (ctx, fake) = kyc_setup().await;
    set_flag(&ctx, "kycVerification", false).await;
    assert_eq!(code(start_kyc(&ctx.p, &ctx.creator, Locale::En).await), ErrorCode::FEATURE_DISABLED);
    assert_eq!(code(refresh_kyc(&ctx.p, &ctx.creator).await), ErrorCode::FEATURE_DISABLED);
    assert!(fake.lock().unwrap().calls.is_empty());
}

#[tokio::test]
async fn erases_the_sessions_at_didit() {
    let (ctx, fake) = kyc_setup().await;
    start_kyc(&ctx.p, &ctx.creator, Locale::En).await.unwrap();
    let id = last_session(&fake);
    erase_kyc_sessions(&ctx.p, &[("didit".into(), id.clone()), ("mock".into(), "ignored".into())]).await;
    let calls = fake.lock().unwrap().calls.clone();
    assert_eq!(calls.len(), 2);
    assert_eq!((calls[1].0.as_str(), calls[1].1.as_str()), ("DELETE", format!("/v3/session/{id}/delete/").as_str()));
}

#[test]
fn maps_decisions_an_approved_session_needs_an_adult_id_document() {
    assert_eq!(didit_outcome(&adult()), "APPROVED");
    assert_eq!(didit_outcome(&json!({ "status": "Approved", "id_verifications": [{ "age": 17 }] })), "DECLINED");
    assert_eq!(didit_outcome(&json!({ "status": "Approved", "id_verifications": null })), "DECLINED");
    assert_eq!(didit_outcome(&json!({ "status": "Declined" })), "DECLINED");
    assert_eq!(didit_outcome(&json!({ "status": "Abandoned" })), "EXPIRED");
    assert_eq!(didit_outcome(&json!({ "status": "In Review" })), "PENDING");
}

#[test]
fn accepts_the_canonical_v2_signature_even_on_a_re_encoded_body() {
    let now = 1_800_000_000;
    let canonical = r#"{"a":1,"decision":{"status":"Approved","z":"é"},"session_id":"s1"}"#;
    let v2 = hmac_hex(canonical.as_bytes());
    let reencoded = r#"{ "session_id": "s1", "decision": { "z": "é", "status": "Approved" }, "a": 1.0 }"#;
    let mut h = HeaderMap::new();
    h.insert("x-timestamp", now.to_string().parse().unwrap());
    h.insert("x-signature-v2", v2.parse().unwrap());
    assert_eq!(verify_didit_webhook(reencoded.as_bytes(), &h, SECRET, now), Some("s1".into()));
    assert_eq!(verify_didit_webhook(reencoded.as_bytes(), &h, "other", now), None);
}
