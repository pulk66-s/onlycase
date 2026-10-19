//! Shared setup of the engagement tests. No logic under test lives here: only fixtures, readers and an HTTP harness.
//!
//! `setup()` gives a fresh database (cloned from the Prisma migrations, see `test-support`) with the LIVE "Golden Hour"
//! demo collection of the creator `lunarivera` (18 photos + 1 bonus, case `golden-hour` at 2.99 € / 26.90 €), a private
//! STORAGE_DIR, emails captured in memory (`p.mailer.sent()`), and a fan ready to buy (verified email and age,
//! withdrawal waived, client seed chosen). State is written and read back in SQL.
#![allow(dead_code)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use chrono::{Duration, NaiveDateTime};
use economy::Economy;
use http_body_util::BodyExt;
use platform::{AppState, ErrorCode, Platform, Result, Settings};
use serde_json::Value;
use test_support::{create_demo_series, create_fan, create_session, create_user, now, DemoSeries, NewUser, TestDb};
use tower::ServiceExt;

pub struct Ctx {
    pub p: AppState,
    pub demo: DemoSeries,
    pub fan: String,
    pub storage: tempfile::TempDir,
    pub db: TestDb,
}

pub async fn setup() -> Ctx {
    setup_with(Settings::development()).await
}

pub async fn setup_with(settings: Settings) -> Ctx {
    let db = TestDb::new().await;
    let storage = tempfile::tempdir().unwrap();
    let settings = settings.with("STORAGE_DIR", storage.path().to_str().unwrap()).with("APP_URL", "http://app.test");
    let p = Arc::new(Platform::for_tests(db.pool.clone(), settings));
    let demo = create_demo_series(&db.pool, "", None).await;
    let ctx = Ctx { p, demo, fan: String::new(), storage, db };
    let fan = ctx.buyer("fan@test.local", "fan").await;
    Ctx { fan, ..ctx }
}

/// The error code of a failed call (panics if it succeeded or failed with something else).
pub fn code<T: std::fmt::Debug>(r: Result<T>) -> ErrorCode {
    match r {
        Ok(v) => panic!("expected an error, got {v:?}"),
        Err(e) => e.code().unwrap_or_else(|| panic!("expected an app error, got {e:?}")),
    }
}

pub fn key() -> String {
    uuid::Uuid::new_v4().to_string()
}

impl Ctx {
    pub fn pool(&self) -> &sqlx::PgPool {
        &self.db.pool
    }

    pub fn eco(&self) -> Economy {
        Economy::new(self.p.clone())
    }

    /// A member ready to buy: verified email and age, withdrawal waived, client seed `seed-<username>`.
    pub async fn buyer(&self, email: &str, username: &str) -> String {
        let id = create_fan(self.pool(), email, username).await;
        self.eco().set_client_seed(&id, &format!("seed-{username}")).await.unwrap();
        id
    }

    /// A member with only a verified email (and age when `age`), client seed chosen.
    pub async fn member(&self, email: &str, username: &str, age: bool) -> String {
        let id = create_user(self.pool(), NewUser { email, username, age_verified: age, email_verified: true, ..Default::default() }).await;
        self.eco().set_client_seed(&id, &format!("seed-{username}")).await.unwrap();
        id
    }

    pub async fn admin(&self, email: &str, username: &str) -> String {
        let id = create_user(self.pool(), NewUser { email, username, email_verified: true, ..Default::default() }).await;
        self.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{id}'"#)).await;
        id
    }

    /// A second active creator with its own LIVE collection (`<suffix>` handle and slug).
    pub async fn other_creator(&self, suffix: &str) -> DemoSeries {
        create_demo_series(self.pool(), suffix, None).await
    }

    pub async fn exec(&self, sql: &str) {
        sqlx::query(sql).execute(self.pool()).await.unwrap();
    }

    pub async fn count(&self, table: &str, filter: &str) -> i64 {
        let sql = if filter.is_empty() { format!(r#"SELECT count(*) FROM "{table}""#) } else { format!(r#"SELECT count(*) FROM "{table}" WHERE {filter}"#) };
        sqlx::query_scalar(&sql).fetch_one(self.pool()).await.unwrap()
    }

    pub async fn scalar<T>(&self, sql: &str) -> T
    where
        T: for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Send + Unpin,
    {
        sqlx::query_scalar(sql).fetch_one(self.pool()).await.unwrap()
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

    /// Every feature off but these (the quests drawn become predictable).
    pub async fn only_flags(&self, on: &[&str]) {
        self.exec(r#"DELETE FROM "FeatureFlag""#).await;
        for f in platform::Flag::ALL {
            self.set_flag(f.key(), on.contains(&f.key())).await;
        }
    }

    /// Freezes the clock (`vi.setSystemTime`).
    pub fn at(&self, t: NaiveDateTime) {
        self.p.clock.set(t);
    }

    /// Buys and opens `quantity` cases of the demo collection for `user` (mock payment).
    pub async fn buy(&self, user: &str, quantity: i32) {
        let k = key();
        let eco = self.eco();
        let p = eco
            .create_purchase(economy::purchases::CreatePurchase { user_id: user, case_slug: &self.demo.case_slug, quantity, idempotency_key: &k, provider: "mock" })
            .await
            .unwrap();
        eco.confirm_payment(&p.id, &format!("ref_{}", p.id)).await.unwrap();
    }

    /* ---------- HTTP ---------- */

    pub fn app(&self) -> Router {
        platform::http::with_common_layers(engagement::http::router(), self.p.clone())
    }

    pub async fn cookie(&self, user: &str) -> String {
        format!("oc_session={}", create_session(self.pool(), user, now() + Duration::days(1)).await)
    }

    /// Sends a request (with `cookie` when given) and returns status, JSON body (Null when not JSON) and headers.
    pub async fn call(&self, method: &str, uri: &str, cookie: Option<&str>, body: Option<Value>, headers: &[(&str, &str)]) -> (StatusCode, Value, axum::http::HeaderMap) {
        let mut req = Request::builder().method(method).uri(uri).header("host", "localhost:4001");
        if let Some(c) = cookie {
            req = req.header("cookie", c);
        }
        if body.is_some() {
            req = req.header("content-type", "application/json");
        }
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
        self.send(req).await
    }

    pub async fn send(&self, req: Request<Body>) -> (StatusCode, Value, axum::http::HeaderMap) {
        let res = self.app().oneshot(req).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null), headers)
    }

    /// Raw body bytes of a request.
    pub async fn call_bytes(&self, method: &str, uri: &str, cookie: Option<&str>) -> (StatusCode, Vec<u8>, axum::http::HeaderMap) {
        let mut req = Request::builder().method(method).uri(uri).header("host", "localhost:4001");
        if let Some(c) = cookie {
            req = req.header("cookie", c);
        }
        let res = self.app().oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
        let status = res.status();
        let headers = res.headers().clone();
        (status, res.into_body().collect().await.unwrap().to_bytes().to_vec(), headers)
    }
}

/// `{ error: { code } }` of a response body.
pub fn err_code(body: &Value) -> &str {
    body["error"]["code"].as_str().unwrap_or("")
}

/// A PNG image of `w`×`h` pixels.
pub fn png(w: u32, h: u32) -> Vec<u8> {
    let img = image::RgbImage::from_pixel(w, h, image::Rgb([0, 153, 255]));
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

/// An empty zip archive.
pub fn zip() -> Vec<u8> {
    let mut z = vec![0x50, 0x4b, 0x05, 0x06];
    z.extend(std::iter::repeat_n(0u8, 18));
    z
}

pub fn iso(s: &str) -> NaiveDateTime {
    platform::time::iso::parse(s).unwrap()
}

/// The full `User` row (what the routes get from the session).
pub async fn user(ctx: &Ctx, id: &str) -> platform::users::User {
    sqlx::query_as(&format!(r#"SELECT {} FROM "User" u WHERE u."id" = $1"#, platform::users::USER_COLUMNS)).bind(id).fetch_one(ctx.pool()).await.unwrap()
}
