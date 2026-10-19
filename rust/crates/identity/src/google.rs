//! Google sign-in (`src/server/google.ts`): OAuth 2 authorization code + PKCE.
//!
//! The three Google endpoints can be overridden for tests (`GOOGLE_AUTH_URL`, `GOOGLE_TOKEN_URL`,
//! `GOOGLE_USERINFO_URL`); unset, they are Google's real ones, as in the Node code.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use platform::{Error, Platform, Result};
use rand::RngCore;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::accounts::GoogleProfile;

pub const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub const USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";

fn endpoint<'a>(p: &'a Platform, key: &str, default: &'a str) -> &'a str {
    p.settings.var(key).filter(|v| !v.is_empty()).unwrap_or(default)
}

/// `googleConfigured()`: both the client id and the secret are set (non-empty).
pub fn google_configured(p: &Platform) -> bool {
    p.settings.var("GOOGLE_CLIENT_ID").is_some_and(|v| !v.is_empty()) && p.settings.var("GOOGLE_CLIENT_SECRET").is_some_and(|v| !v.is_empty())
}

/// `googleRedirectUri()`.
pub fn google_redirect_uri(p: &Platform) -> String {
    format!("{}/api/auth/google/callback", mail::app_url(p))
}

fn random_b64url(n: usize) -> String {
    let mut bytes = vec![0u8; n];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// PKCE challenge of a verifier: base64url(SHA-256(verifier)).
pub fn code_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// What `startGoogleFlow` returns.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoogleFlow {
    pub state: String,
    pub verifier: String,
    pub url: String,
}

/// `startGoogleFlow`: a fresh state (24 random bytes) and verifier (48 random bytes), and the authorization URL.
pub fn start_google_flow(p: &Platform) -> GoogleFlow {
    let state = random_b64url(24);
    let verifier = random_b64url(48);
    let mut url = url::Url::parse(endpoint(p, "GOOGLE_AUTH_URL", AUTH_URL)).expect("valid Google auth URL");
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("client_id", p.settings.var("GOOGLE_CLIENT_ID").unwrap_or("undefined"))
        .append_pair("redirect_uri", &google_redirect_uri(p))
        .append_pair("response_type", "code")
        .append_pair("scope", "openid email profile")
        .append_pair("state", &state)
        .append_pair("code_challenge", &code_challenge(&verifier))
        .append_pair("code_challenge_method", "S256")
        .append_pair("prompt", "select_account")
        .finish();
    url.set_query(Some(&query));
    GoogleFlow { state, verifier, url: url.to_string() }
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
}

#[derive(Deserialize)]
struct UserInfo {
    sub: Option<String>,
    email: Option<String>,
    email_verified: Option<serde_json::Value>,
    name: Option<String>,
}

/// `fetchGoogleProfile`: exchanges the code (with the PKCE verifier) for a token, then reads the user info. Any HTTP or
/// shape problem is an unexpected error (`Error::Internal`), like the `throw new Error(…)` of Node.
pub async fn fetch_google_profile(p: &Platform, code: &str, verifier: &str) -> Result<GoogleProfile> {
    let client = reqwest::Client::new();
    let form = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("code", code)
        .append_pair("client_id", p.settings.var("GOOGLE_CLIENT_ID").unwrap_or("undefined"))
        .append_pair("client_secret", p.settings.var("GOOGLE_CLIENT_SECRET").unwrap_or("undefined"))
        .append_pair("redirect_uri", &google_redirect_uri(p))
        .append_pair("grant_type", "authorization_code")
        .append_pair("code_verifier", verifier)
        .finish();
    let token_res = client
        .post(endpoint(p, "GOOGLE_TOKEN_URL", TOKEN_URL))
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(form)
        .send()
        .await
        .map_err(|e| Error::internal(format!("google token: {e}")))?;
    if !token_res.status().is_success() {
        return Err(Error::internal(format!("google token {}", token_res.status().as_u16())));
    }
    let token: TokenResponse = token_res.json().await.map_err(|e| Error::internal(format!("google token: {e}")))?;
    let access_token = token.access_token.map(|t| t.to_string()).unwrap_or_else(|| "undefined".into());
    let info_res = client
        .get(endpoint(p, "GOOGLE_USERINFO_URL", USERINFO_URL))
        .header("Authorization", format!("Bearer {access_token}"))
        .send()
        .await
        .map_err(|e| Error::internal(format!("google userinfo: {e}")))?;
    if !info_res.status().is_success() {
        return Err(Error::internal(format!("google userinfo {}", info_res.status().as_u16())));
    }
    let info: UserInfo = info_res.json().await.map_err(|e| Error::internal(format!("google userinfo: {e}")))?;
    let (Some(sub), Some(email)) = (info.sub.filter(|s| !s.is_empty()), info.email.filter(|e| !e.is_empty())) else {
        return Err(Error::internal("profil Google incomplet"));
    };
    Ok(GoogleProfile { sub, email, email_verified: info.email_verified == Some(serde_json::Value::Bool(true)), name: info.name })
}
