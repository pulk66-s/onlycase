//! HTTP test harness of the economy routes (`economy::http::router`). No logic under test lives here.
//!
//! `api_setup()` builds the real router (with the common layers: origin check, translated errors) on a fresh database (demo collection + a signed-in fan with client seed
//! "test-seed", session cookie sent among other cookies like a browser would) with `APP_URL=https://onlycase.fr`.
//! Requests go through `tower::ServiceExt::oneshot`, i.e. the whole axum stack (routing, origin middleware, handlers,
//! error rendering) without opening a socket. Every request carries `Host: localhost:4001`.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use chrono::Duration;
use economy::{Economy, Platform, Settings};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use test_support::{create_demo_series, create_fan, create_session, now, DemoSeries, TestDb};
use tower::ServiceExt;

pub struct Api {
    pub app: Router,
    pub eco: Arc<Economy>,
    pub demo: DemoSeries,
    pub user: String,
    pub cookie: String,
    pub db: TestDb,
}

pub async fn api_setup() -> Api {
    let db = TestDb::new().await;
    let demo = create_demo_series(&db.pool, "", None).await;
    let user = create_fan(&db.pool, "fan@test.local", "fan").await;
    let token = create_session(&db.pool, &user, now() + Duration::days(30)).await;
    let platform = Arc::new(Platform::for_tests(db.pool.clone(), Settings::development().with("APP_URL", "https://onlycase.fr")));
    let eco = Arc::new(Economy::new(platform.clone()));
    eco.set_client_seed(&user, "test-seed").await.unwrap();
    let app = platform::http::with_common_layers(economy::http::router(), platform);
    Api { app, eco, demo, user, cookie: format!("theme=dark; oc_session={token}"), db }
}

/// A request being built: `call("POST", uri).json(…).key().header(…)`.
pub struct Call {
    pub method: &'static str,
    pub uri: String,
    body: Option<String>,
    headers: Vec<(&'static str, String)>,
}

pub fn call(method: &'static str, uri: impl Into<String>) -> Call {
    Call { method, uri: uri.into(), body: None, headers: Vec::new() }
}

impl Call {
    pub fn json(mut self, v: Value) -> Self {
        self.body = Some(v.to_string());
        self
    }
    pub fn raw(mut self, s: &str) -> Self {
        self.body = Some(s.to_string());
        self
    }
    pub fn header(mut self, k: &'static str, v: impl Into<String>) -> Self {
        self.headers.push((k, v.into()));
        self
    }
    /// A fresh Idempotency-Key.
    pub fn key(self) -> Self {
        self.header("idempotency-key", uuid::Uuid::new_v4().to_string())
    }
}

/// The JSON error body of the API contract.
pub fn error(code: &str, message: &str) -> Value {
    json!({ "error": { "code": code, "message": message } })
}

impl Api {
    /// Sends the request, with the fan's session cookie when `signed_in`; returns the status and the JSON body
    /// (`Null` when the body is not JSON).
    pub async fn send(&self, c: Call, signed_in: bool) -> (StatusCode, Value) {
        let mut req = Request::builder().method(c.method).uri(c.uri).header("host", "localhost:4001");
        if signed_in {
            req = req.header("cookie", &self.cookie);
        }
        if c.body.is_some() {
            req = req.header("content-type", "application/json");
        }
        for (k, v) in c.headers {
            req = req.header(k, v);
        }
        let res = self.app.clone().oneshot(req.body(c.body.map(Body::from).unwrap_or_else(Body::empty)).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    pub async fn as_user(&self, c: Call) -> (StatusCode, Value) {
        self.send(c, true).await
    }

    /// `POST /api/cases/<demo case>/open`, without key nor body yet.
    pub fn open(&self) -> Call {
        call("POST", format!("/api/cases/{}/open", self.demo.case_slug))
    }

    pub fn craft(&self) -> Call {
        call("POST", format!("/api/cases/{}/craft", self.demo.case_slug))
    }

    pub async fn exec(&self, sql: &str) {
        sqlx::query(sql).execute(&self.db.pool).await.unwrap();
    }

    pub async fn set_flag(&self, key: &str, enabled: bool) {
        sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ($1, $2, now())"#)
            .bind(key)
            .bind(enabled)
            .execute(&self.db.pool)
            .await
            .unwrap();
        self.eco.flags().reset();
    }
}
