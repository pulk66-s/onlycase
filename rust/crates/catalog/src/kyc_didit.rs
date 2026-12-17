//! Didit (`src/server/kyc-didit.ts`): hosted ID document + selfie verification, billed per check from a monthly credit ($10
//! free a month; the monthly budget of [`crate::verification_budget`] keeps us within it).
//! Console: create a KYC workflow (ID verification, liveness, face match, minimum age 18) and, for the members' age check, an
//! age workflow (age estimation + liveness, decline under 18, ID document fallback near the threshold if wanted); then one
//! webhook pointing at `<APP_URL>/api/kyc/webhook/didit`, for both. Env: `DIDIT_API_KEY`, `DIDIT_WORKFLOW_ID` (KYC),
//! `DIDIT_AGE_WORKFLOW_ID` (age), `DIDIT_WEBHOOK_SECRET` (`DIDIT_API_URL` for tests).

use std::time::Duration;

use axum::http::HeaderMap;
use futures_util::future::BoxFuture;
use hmac::{Hmac, Mac};
use platform::i18n::Locale;
use platform::{Error, ErrorCode, Platform, Result};
use serde_json::{json, Map, Value};
use sha2::Sha256;

use crate::kyc::{KycProvider, NewSession, APPROVED, DECLINED, EXPIRED, PENDING};

const MAX_WEBHOOK_SKEW_S: i64 = 300;

/// The Didit workflow a provider object works for (`Workflow`): creators' identity, or members' age.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Workflow {
    Kyc,
    Age,
}

impl Workflow {
    /// `WORKFLOW_VAR`: the variable holding the workflow's id.
    fn var(self) -> &'static str {
        match self {
            Workflow::Kyc => "DIDIT_WORKFLOW_ID",
            Workflow::Age => "DIDIT_AGE_WORKFLOW_ID",
        }
    }

    /// `unavailable`: the error of a workflow that isn't configured.
    fn unavailable(self) -> Error {
        match self {
            Workflow::Kyc => Error::msg(ErrorCode::KYC_PROVIDER_UNAVAILABLE, "Identity verification is not available yet."),
            Workflow::Age => Error::msg(ErrorCode::AGE_PROVIDER_UNAVAILABLE, "Age verification is not available yet."),
        }
    }
}

struct Config<'a> {
    api_key: &'a str,
    workflow_id: &'a str,
    api_url: &'a str,
}

/// The Didit provider of one workflow. Built from the settings without checking them: like in Node, the configuration is
/// checked when each method is used (the webhook only needs the secret).
pub struct Didit {
    workflow: Workflow,
    api_key: Option<String>,
    workflow_id: Option<String>,
    webhook_secret: Option<String>,
    api_url: String,
    now_s: i64,
}

impl Didit {
    pub fn new(p: &Platform, workflow: Workflow) -> Self {
        let var = |k: &str| p.settings.var(k).filter(|v| !v.is_empty()).map(str::to_string);
        Didit {
            workflow,
            api_key: var("DIDIT_API_KEY"),
            workflow_id: var(workflow.var()),
            webhook_secret: var("DIDIT_WEBHOOK_SECRET"),
            api_url: var("DIDIT_API_URL").unwrap_or_else(|| "https://verification.didit.me".into()),
            now_s: p.now().and_utc().timestamp(),
        }
    }

    /// `config`: the workflow's settings, all three required.
    fn config(&self) -> Result<Config<'_>> {
        match (&self.api_key, &self.workflow_id, &self.webhook_secret) {
            (Some(api_key), Some(workflow_id), Some(_)) => Ok(Config { api_key, workflow_id, api_url: &self.api_url }),
            _ => Err(self.workflow.unavailable()),
        }
    }

    async fn call(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value> {
        let Config { api_key, api_url, .. } = self.config()?;
        let mut req = reqwest::Client::new()
            .request(method, format!("{api_url}{path}"))
            .header("x-api-key", api_key)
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

/// `diditAgeOutcome`: Didit's session status → ours, for a member's age check. An approved session must also carry an adult
/// age: the estimate of a liveness check, or the age on an ID document (the workflow's fallback near the threshold). Other
/// statuses: as KYC.
pub fn didit_age_outcome(decision: &Value) -> &'static str {
    if decision["status"].as_str() != Some("Approved") {
        return didit_outcome(decision);
    }
    let adult = |list: &Value, key: &str| list.as_array().is_some_and(|v| v.iter().any(|v| v[key].as_f64().is_some_and(|a| a >= 18.0)));
    if adult(&decision["id_verifications"], "age") || adult(&decision["liveness_checks"], "age_estimation") {
        APPROVED
    } else {
        DECLINED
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
            let workflow_id = self.config()?.workflow_id;
            let body = json!({
                "workflow_id": workflow_id, "vendor_data": reference, "callback": return_url, "language": locale.as_str(),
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
            let decision = self.call(reqwest::Method::GET, &path, None).await?;
            Ok(match self.workflow {
                Workflow::Kyc => didit_outcome(&decision),
                Workflow::Age => didit_age_outcome(&decision),
            })
        })
    }

    // One webhook for every workflow: only the secret is needed to authenticate it.
    fn webhook_session(&self, raw_body: &[u8], headers: &HeaderMap) -> Result<Option<String>> {
        let Some(secret) = &self.webhook_secret else { return Err(self.workflow.unavailable()) };
        Ok(verify_didit_webhook(raw_body, headers, secret, self.now_s))
    }

    fn delete_session<'a>(&'a self, external_id: &'a str) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            let path = format!("/v3/session/{}/delete/", url::form_urlencoded::byte_serialize(external_id.as_bytes()).collect::<String>());
            self.call(reqwest::Method::DELETE, &path, None).await.map(|_| ())
        })
    }
}
