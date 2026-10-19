//! Shared setup of the identity tests. No logic under test lives here: only fixtures, readers of the database and of
//! the captured emails, and an HTTP harness.
//!
//! `setup()` mirrors the `beforeEach` of `src/server/accounts.test.ts`: a fresh database, `APP_URL=http://app.test` (the
//! mocked `appUrl()` of the TS tests) and the `beta` flag switched **off** (open sign-up; the closed beta switches it
//! on, or uses `INVITE_ONLY=1`). Emails are captured in memory (`p.mailer.sent()`), so their links can be followed.
//! HTTP calls go through the real router plus the common layers of `platform` (origin check, translated errors).
#![allow(dead_code)]

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use identity::accounts::SignUp;
use platform::mail_transport::OutgoingMail;
use platform::users::{User, USER_COLUMNS};
use platform::{AppState, Platform, Settings};
use serde_json::Value;
use test_support::TestDb;
use tower::ServiceExt;

pub const APP: &str = "http://app.test";
pub const PASSWORD: &str = "a-strong-password";

pub struct Ctx {
    pub p: AppState,
    pub db: TestDb,
}

pub fn settings() -> Settings {
    Settings::development().with("APP_URL", APP)
}

/// Open sign-up (the `beta` flag off).
pub async fn setup() -> Ctx {
    let ctx = setup_with(settings()).await;
    ctx.set_flag("beta", false).await;
    ctx
}

/// Default flags (the `beta` flag on by default: closed beta).
pub async fn setup_with(settings: Settings) -> Ctx {
    let db = TestDb::new().await;
    let p = Arc::new(Platform::for_tests(db.pool.clone(), settings));
    Ctx { p, db }
}

/// `{ email, username: "fan", password, acceptTerms: true, adult: true }`.
pub fn signup<'a>(email: &'a str, username: &'a str) -> SignUp<'a> {
    SignUp { email, username, password: PASSWORD, accept_terms: true, adult: true, ..Default::default() }
}

impl Ctx {
    pub fn pool(&self) -> &sqlx::PgPool {
        &self.db.pool
    }

    pub async fn exec(&self, sql: &str) {
        sqlx::query(sql).execute(self.pool()).await.unwrap();
    }

    pub async fn count(&self, table: &str, filter: &str) -> i64 {
        let sql = if filter.is_empty() { format!(r#"SELECT count(*) FROM "{table}""#) } else { format!(r#"SELECT count(*) FROM "{table}" WHERE {filter}"#) };
        sqlx::query_scalar(&sql).fetch_one(self.pool()).await.unwrap()
    }

    pub async fn set_flag(&self, key: &str, enabled: bool) {
        sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ($1, $2, now()) ON CONFLICT ("key") DO UPDATE SET "enabled" = $2"#)
            .bind(key)
            .bind(enabled)
            .execute(self.pool())
            .await
            .unwrap();
        self.p.flags.reset();
    }

    pub async fn user(&self, email: &str) -> User {
        sqlx::query_as(&format!(r#"SELECT {USER_COLUMNS} FROM "User" u WHERE u."email" = $1"#)).bind(email).fetch_one(self.pool()).await.unwrap()
    }

    pub async fn user_by_id(&self, id: &str) -> User {
        sqlx::query_as(&format!(r#"SELECT {USER_COLUMNS} FROM "User" u WHERE u."id" = $1"#)).bind(id).fetch_one(self.pool()).await.unwrap()
    }

    /// A verified member (`member()` of account-deletion.test.ts): created with `create_user`, age verified, optional
    /// password.
    pub async fn member(&self, name: &str, password: Option<&str>) -> User {
        let mut conn = self.pool().acquire().await.unwrap();
        let now = self.p.now();
        let email = format!("{name}@test.local");
        let u = identity::create_user(&self.p, &mut conn, identity::NewUser { email: &email, username: name, age_verified_at: Some(now), ..Default::default() }).await.unwrap();
        let hash = match password {
            Some(pw) => Some(platform::password::hash_password(pw).await),
            None => None,
        };
        sqlx::query(r#"UPDATE "User" SET "emailVerifiedAt" = $2, "passwordHash" = $3 WHERE "id" = $1"#).bind(&u.id).bind(now).bind(hash).execute(self.pool()).await.unwrap();
        self.user_by_id(&u.id).await
    }

    /// Every email delivered so far.
    pub fn sent(&self) -> Vec<OutgoingMail> {
        self.p.mailer.sent()
    }

    pub fn sent_to(&self, to: &str) -> Vec<OutgoingMail> {
        self.sent().into_iter().filter(|m| m.to == to).collect()
    }

    pub fn with_subject(&self, subject: &str) -> Vec<OutgoingMail> {
        self.sent().into_iter().filter(|m| m.subject == subject).collect()
    }

    /// Waits (up to 3 s) until `cond` holds on the captured emails: for the emails sent without being awaited.
    pub async fn wait_for_mail(&self, cond: impl Fn(&[OutgoingMail]) -> bool) {
        for _ in 0..300 {
            if cond(&self.sent()) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("expected email never arrived; sent: {:?}", self.sent().iter().map(|m| (&m.to, &m.subject)).collect::<Vec<_>>());
    }

    /// The first link of the last email to `to` whose link contains `marker`.
    pub fn link(&self, to: &str, marker: &str) -> String {
        self.sent_to(to)
            .iter()
            .rev()
            .find_map(|m| first_link(&m.text).filter(|l| l.contains(marker)))
            .unwrap_or_else(|| panic!("no link with {marker:?} sent to {to}"))
    }

    /// Token of the last verification email to `to`.
    pub fn verify_token(&self, to: &str) -> String {
        query_value(&self.link(to, "verify-email?token="), "token")
    }

    /// Token of the last password reset email to `to`.
    pub fn reset_token(&self, to: &str) -> String {
        query_value(&self.link(to, "?reset="), "reset")
    }

    /// Token of the last invitation emailed to `to`.
    pub fn invite_token(&self, to: &str) -> String {
        query_value(&self.link(to, "?invite="), "invite")
    }

    pub fn app(&self) -> Router {
        platform::http::with_common_layers(identity::http::router(), self.p.clone())
    }

    pub async fn session_for(&self, user_id: &str) -> String {
        test_support::create_session(self.pool(), user_id, self.p.now() + chrono::Duration::days(30)).await
    }

    /// Sends a request through the real router. Returns the status, headers and body.
    pub async fn call(&self, req: Req) -> Res {
        let mut builder = Request::builder().method(req.method).uri(&req.uri).header("host", "app.test");
        if let Some(ct) = &req.content_type {
            builder = builder.header("content-type", ct);
        }
        for (k, v) in &req.headers {
            builder = builder.header(*k, v);
        }
        let res = self.app().oneshot(builder.body(req.body.map(Body::from).unwrap_or_else(Body::empty)).unwrap()).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        Res { status, headers, body: bytes.to_vec() }
    }
}

pub fn first_link(text: &str) -> Option<String> {
    let start = text.find("http")?;
    let rest = &text[start..];
    Some(rest.split(char::is_whitespace).next().unwrap().to_string())
}

pub fn query_value(url: &str, key: &str) -> String {
    let parsed = url::Url::parse(url).unwrap();
    parsed.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned()).unwrap_or_else(|| panic!("no {key} in {url}"))
}

pub struct Req {
    pub method: &'static str,
    pub uri: String,
    pub body: Option<Vec<u8>>,
    pub content_type: Option<String>,
    pub headers: Vec<(&'static str, String)>,
}

pub fn req(method: &'static str, uri: impl Into<String>) -> Req {
    Req { method, uri: uri.into(), body: None, content_type: None, headers: Vec::new() }
}

impl Req {
    pub fn json(mut self, v: Value) -> Self {
        self.body = Some(v.to_string().into_bytes());
        self.content_type = Some("application/json".into());
        self
    }
    pub fn raw(mut self, body: &str, content_type: &str) -> Self {
        self.body = Some(body.as_bytes().to_vec());
        self.content_type = Some(content_type.into());
        self
    }
    pub fn header(mut self, k: &'static str, v: impl Into<String>) -> Self {
        self.headers.push((k, v.into()));
        self
    }
    pub fn cookie(self, v: impl Into<String>) -> Self {
        self.header("cookie", v)
    }
    pub fn session(self, token: &str) -> Self {
        self.cookie(format!("theme=dark; oc_session={token}"))
    }
}

pub struct Res {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

impl Res {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    pub fn code(&self) -> Value {
        self.json()["error"]["code"].clone()
    }
    pub fn set_cookies(&self) -> Vec<String> {
        self.headers.get_all("set-cookie").iter().map(|v| v.to_str().unwrap().to_string()).collect()
    }
    pub fn location(&self) -> String {
        self.headers.get("location").map(|v| v.to_str().unwrap().to_string()).unwrap_or_default()
    }
    /// The token of the `oc_session` cookie this response sets.
    pub fn session_token(&self) -> Option<String> {
        self.set_cookies().iter().find_map(|c| c.strip_prefix("oc_session=").map(|v| v.split(';').next().unwrap().to_string())).filter(|t| !t.is_empty())
    }
}

/// `code(result)`: the error code of a failed call.
pub fn code<T: std::fmt::Debug>(r: platform::Result<T>) -> platform::ErrorCode {
    match r {
        Ok(v) => panic!("expected an error, got {v:?}"),
        Err(e) => e.code().unwrap_or_else(|| panic!("expected an app error, got {e:?}")),
    }
}
