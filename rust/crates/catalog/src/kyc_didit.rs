//! Didit (`src/server/kyc-didit.ts`): hosted ID document + selfie verification, 500 free checks a month.
//! Console: create a KYC workflow (ID verification, liveness, face match, minimum age 18), then a webhook pointing at
//! `<APP_URL>/api/kyc/webhook/didit`. Env: `DIDIT_API_KEY`, `DIDIT_WORKFLOW_ID`, `DIDIT_WEBHOOK_SECRET` (`DIDIT_API_URL` for tests).

use std::time::Duration;

use axum::http::HeaderMap;
use futures_util::future::BoxFuture;
use hmac::{Hmac, Mac};
use platform::i18n::Locale;
use platform::{Error, Platform, Result};
use serde_json::{json, Map, Value};
use sha2::Sha256;

use crate::kyc::{KycProvider, NewSession, APPROVED, DECLINED, EXPIRED, PENDING};

const MAX_WEBHOOK_SKEW_S: i64 = 300;

pub struct Didit {
    api_key: String,
    workflow_id: String,
    webhook_secret: String,
    api_url: String,
    now_s: i64,
}

impl Didit {
    pub fn from_settings(p: &Platform) -> Result<Self> {
        let var = |k: &str| p.settings.var(k).filter(|v| !v.is_empty()).map(str::to_string);
        let (Some(api_key), Some(workflow_id), Some(webhook_secret)) = (var("DIDIT_API_KEY"), var("DIDIT_WORKFLOW_ID"), var("DIDIT_WEBHOOK_SECRET")) else {
            return Err(Error::msg(platform::ErrorCode::KYC_PROVIDER_UNAVAILABLE, "Identity verification is not available yet."));
        };
        let api_url = var("DIDIT_API_URL").unwrap_or_else(|| "https://verification.didit.me".into());
        Ok(Didit { api_key, workflow_id, webhook_secret, api_url, now_s: p.now().and_utc().timestamp() })
    }

    async fn call(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value> {
        let mut req = reqwest::Client::new()
            .request(method, format!("{}{path}", self.api_url))
            .header("x-api-key", &self.api_key)
            .header("Content-Type", "application/json")
            .timeout(Duration::from_secs(15));
        if let Some(body) = body {
            req = req.body(body.to_string());
        }
        let res = req.send().await.map_err(|e| Error::internal(format!("Didit {path}: {e}")))?;
        if !res.status().is_success() {
            return Err(Error::internal(format!("Didit {path}: HTTP {}", res.status().as_u16())));
        }
        if res.status() == reqwest::StatusCode::NO_CONTENT {
            return Ok(Value::Null);
        }
        res.json().await.map_err(|e| Error::internal(format!("Didit {path}: {e}")))
    }
}

/// `diditOutcome`: Didit's session status → ours. An approved session must also carry an ID document of an adult.
pub fn didit_outcome(decision: &Value) -> &'static str {
    match decision["status"].as_str() {
        Some("Approved") => {
            let adult = decision["id_verifications"].as_array().is_some_and(|v| v.iter().any(|v| v["age"].as_f64().is_some_and(|a| a >= 18.0)));
            if adult {
                APPROVED
            } else {
                DECLINED
            }
        }
        Some("Declined") => DECLINED,
        Some("Expired" | "Abandoned" | "Kyc Expired") => EXPIRED,
        _ => PENDING,
    }
}

/// Didit's canonical JSON for `X-Signature-V2`: keys sorted at every level, compact, non-ASCII left as is, whole floats
/// written as integers.
fn canonical(v: &Value) -> Value {
    match v {
        Value::Array(a) => Value::Array(a.iter().map(canonical).collect()),
        Value::Object(o) => {
            let mut keys: Vec<&String> = o.keys().collect();
            keys.sort();
            Value::Object(keys.into_iter().map(|k| (k.clone(), canonical(&o[k]))).collect::<Map<_, _>>())
        }
        Value::Number(n) if n.is_f64() => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 9.0e15 => json!(f as i64),
            _ => v.clone(),
        },
        _ => v.clone(),
    }
}

fn hmac_hex(secret: &str, data: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(data);
    hex::encode(mac.finalize().into_bytes())
}

/// Constant-time comparison of two hex signatures.
fn same_hex(expected: &str, given: Option<&str>) -> bool {
    let Some(given) = given else { return false };
    expected.len() == given.len() && expected.bytes().zip(given.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// `verifyDiditWebhook`: the session id of a correctly signed, recent webhook call.
pub fn verify_didit_webhook(raw_body: &[u8], headers: &HeaderMap, secret: &str, now_s: i64) -> Option<String> {
    let header = |k: &str| headers.get(k).and_then(|v| v.to_str().ok());
    let ts: i64 = header("x-timestamp")?.trim().parse().ok()?;
    if (now_s - ts).abs() > MAX_WEBHOOK_SKEW_S {
        return None;
    }
    let body: Value = serde_json::from_slice(raw_body).ok()?;
    // V2 survives a re-encoded body; the raw-bytes signature is the fallback.
    let ok = same_hex(&hmac_hex(secret, canonical(&body).to_string().as_bytes()), header("x-signature-v2"))
        || same_hex(&hmac_hex(secret, raw_body), header("x-signature"));
    ok.then(|| body["session_id"].as_str().map(str::to_string)).flatten()
}

impl KycProvider for Didit {
    fn create_session<'a>(&'a self, reference: &'a str, email: &'a str, locale: Locale, return_url: &'a str) -> BoxFuture<'a, Result<NewSession>> {
        Box::pin(async move {
            let body = json!({
                "workflow_id": self.workflow_id, "vendor_data": reference, "callback": return_url, "language": locale.as_str(),
                "contact_details": { "email": email },
            });
            let s = self.call(reqwest::Method::POST, "/v3/session/", Some(body)).await?;
            let text = |v: &Value| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string());
            Ok(NewSession { external_id: text(&s["session_id"]), url: text(&s["url"]) })
        })
    }

    fn fetch_outcome<'a>(&'a self, external_id: &'a str) -> BoxFuture<'a, Result<&'static str>> {
        Box::pin(async move {
            let path = format!("/v3/session/{}/decision/", url::form_urlencoded::byte_serialize(external_id.as_bytes()).collect::<String>());
            Ok(didit_outcome(&self.call(reqwest::Method::GET, &path, None).await?))
        })
    }

    fn webhook_session(&self, raw_body: &[u8], headers: &HeaderMap) -> Option<String> {
        verify_didit_webhook(raw_body, headers, &self.webhook_secret, self.now_s)
    }

    fn delete_session<'a>(&'a self, external_id: &'a str) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            let path = format!("/v3/session/{}/delete/", url::form_urlencoded::byte_serialize(external_id.as_bytes()).collect::<String>());
            self.call(reqwest::Method::DELETE, &path, None).await.map(|_| ())
        })
    }
}
