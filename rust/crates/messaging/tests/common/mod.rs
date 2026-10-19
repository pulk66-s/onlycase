//! Shared setup of the messaging tests. No logic under test lives here: only fixtures, SQL readers and the HTTP
//! harness.
//!
//! `setup()` is the `beforeEach` of `src/server/messages.test.ts` and `message-safety.test.ts`: a fresh database, a
//! creator `lea` (creator profile `lea_x`, display name "Lea"), two members `fan` and `other`, a moderator `admin`
//! (role ADMIN), and the conversation `fan` ↔ `lea_x`. The clock is frozen: [`Ctx::send`] moves it one second
//! forward before each message, so every message has its own timestamp (the order and the unread counts depend on it).
#![allow(dead_code)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use chrono::{Duration, NaiveDate, NaiveDateTime};
use messaging::message_safety::ReportInput;
use messaging::messages::{open_conversation, send_message, MessageOut};
use platform::{ErrorCode, Platform, Result, Settings};
use serde_json::Value;
use sqlx::PgPool;
use test_support::{create_session, create_user, NewUser, TestDb};
use tower::ServiceExt;

pub struct Ctx {
    pub p: Arc<Platform>,
    pub creator: String,
    pub fan: String,
    pub other: String,
    pub admin: String,
    pub conv: String,
    pub db: TestDb,
}

/// 2026-10-18 12:00:00 UTC, the frozen start of every test.
pub fn start() -> NaiveDateTime {
    NaiveDate::from_ymd_opt(2026, 10, 18).unwrap().and_hms_opt(12, 0, 0).unwrap()
}

pub async fn setup() -> Ctx {
    let db = TestDb::new().await;
    let p = Arc::new(Platform::for_tests(db.pool.clone(), Settings::development()));
    p.clock.set(start());
    let creator = member(&db.pool, "lea").await;
    make_creator(&db.pool, &creator, "lea_x", "Lea").await;
    let fan = member(&db.pool, "fan").await;
    let other = member(&db.pool, "other").await;
    let admin = member(&db.pool, "admin").await;
    exec(&db.pool, &format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{admin}'"#)).await;
    let conv = open_conversation(&p, &fan, "lea_x").await.unwrap().id;
    Ctx { p, creator, fan, other, admin, conv, db }
}

/// A member `<name>@test.local` with verified email and age (`createUser({ …, ageVerifiedAt })`).
pub async fn member(pool: &PgPool, name: &str) -> String {
    create_user(pool, NewUser { email: &format!("{name}@test.local"), username: name, age_verified: true, email_verified: true, ..Default::default() }).await
}

/// `enableCreator(user, { handle, displayName })`: an active creator profile, the account becomes CREATOR.
pub async fn make_creator(pool: &PgPool, user: &str, handle: &str, display_name: &str) -> String {
    let id = platform::db::new_id();
    sqlx::query(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ($1, $2, $3, $4)"#)
        .bind(&id)
        .bind(user)
        .bind(handle)
        .bind(display_name)
        .execute(pool)
        .await
        .unwrap();
    exec(pool, &format!(r#"UPDATE "User" SET "role" = 'CREATOR' WHERE "id" = '{user}'"#)).await;
    id
}

pub async fn exec(pool: &PgPool, sql: &str) {
    sqlx::query(sql).execute(pool).await.unwrap();
}

pub async fn count(pool: &PgPool, sql: &str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
}

/// The error code of a failed call (panics if it succeeded).
pub fn code<T: std::fmt::Debug>(r: Result<T>) -> ErrorCode {
    match r {
        Ok(v) => panic!("expected an error, got {v:?}"),
        Err(e) => e.code().unwrap_or_else(|| panic!("expected an app error, got {e:?}")),
    }
}

/// The English message of a failed call.
pub fn message<T: std::fmt::Debug>(r: Result<T>) -> String {
    match r {
        Ok(v) => panic!("expected an error, got {v:?}"),
        Err(e) => e.message(),
    }
}

pub fn report(reason: &str) -> ReportInput {
    ReportInput { reason: reason.into(), ..Default::default() }
}

pub fn report_message(message_id: &str, reason: &str) -> ReportInput {
    ReportInput { message_id: Some(message_id.into()), reason: reason.into(), details: None }
}

impl Ctx {
    pub fn pool(&self) -> &PgPool {
        &self.db.pool
    }

    /// Sends a message one second after the previous event.
    pub async fn send(&self, user: &str, conv: &str, body: &str) -> Result<MessageOut> {
        self.p.clock.advance(Duration::seconds(1));
        send_message(&self.p, user, conv, body).await
    }

    pub async fn exec(&self, sql: &str) {
        exec(self.pool(), sql).await
    }

    pub async fn count(&self, sql: &str) -> i64 {
        count(self.pool(), sql).await
    }

    /// A second creator `<name>` (`<name>_x`) and the fan's conversation with them.
    pub async fn second_creator(&self, name: &str) -> (String, String) {
        let user = member(self.pool(), name).await;
        make_creator(self.pool(), &user, &format!("{name}_x"), name).await;
        let conv = open_conversation(&self.p, &self.fan, &format!("{name}_x")).await.unwrap().id;
        (user, conv)
    }

    pub async fn session_for(&self, user: &str) -> String {
        create_session(self.pool(), user, start() + Duration::days(30)).await
    }

    /// (action, admin username, target label, note) of the journal, newest first.
    pub async fn journal(&self) -> Vec<(String, String, String, Option<String>)> {
        sqlx::query_as(
            r#"SELECT l."action"::text, COALESCE(u."username", 'system'), l."targetLabel", l."note" FROM "ModerationLog" l
               LEFT JOIN "User" u ON u."id" = l."adminId" ORDER BY l."createdAt" DESC, l."id""#,
        )
        .fetch_all(self.pool())
        .await
        .unwrap()
    }
}

/* ---------- HTTP ---------- */

pub fn app(p: &Arc<Platform>) -> Router {
    platform::http::with_common_layers(messaging::http::router(), p.clone())
}

/// Sends a request through the whole router (origin check and translated errors included). `cookie` is the raw
/// `Cookie` header (empty = signed out).
pub async fn send(p: &Arc<Platform>, method: &str, uri: &str, cookie: &str, body: Option<&str>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri).header("host", "localhost:3000");
    if !cookie.is_empty() {
        req = req.header("cookie", cookie);
    }
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let res = app(p).oneshot(req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = http_body_util::BodyExt::collect(res.into_body()).await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

pub fn session_cookie(token: &str) -> String {
    format!("oc_session={token}")
}
