//! Shared setup of the catalogue tests. No logic under test lives here: only fixtures, readers and an HTTP harness.
//!
//! `setup()` is the `beforeEach` of `src/server/creator.test.ts`: a fresh database (cloned from the Prisma migrations,
//! see `test-support`), a private temporary `STORAGE_DIR`, `KYC_VERIFICATION=mock` (as in `.env.test`), a creator "lea"
//! (creator mode enabled through the code under test, handle `lea_x`) and a buyer, both with verified age, waived
//! withdrawal and a client seed. Approving a collection (the moderation service's job) is simulated in SQL.
#![allow(dead_code)]

use std::fmt::Debug;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use catalog::creator::{self, AddPhotoMeta, EnableCreatorInput};
use economy::purchases::CreatePurchase;
use economy::Economy;
use http_body_util::BodyExt;
use platform::{AppState, ErrorCode, Platform, Result, Settings};
use serde_json::Value;
use test_support::{create_session, create_user, now, NewUser, TestDb};
use tower::ServiceExt;

pub struct Ctx {
    pub p: AppState,
    pub creator: String,
    pub buyer: String,
    pub storage: tempfile::TempDir,
    pub db: TestDb,
}

pub async fn setup() -> Ctx {
    setup_with(|s| s).await
}

pub async fn setup_with(settings: impl FnOnce(Settings) -> Settings) -> Ctx {
    let db = TestDb::new().await;
    let storage = tempfile::tempdir().unwrap();
    let s = settings(Settings::development().with("KYC_VERIFICATION", "mock").with("STORAGE_DIR", storage.path().to_str().unwrap()));
    let p = Arc::new(Platform::for_tests(db.pool.clone(), s));
    let creator = new_user(&p, "c@test.local", "lea").await;
    creator::enable_creator(&p, &creator, EnableCreatorInput { handle: "lea_x".into(), display_name: "Lea".into(), bio: None, accept_terms: true }).await.unwrap();
    let buyer = new_user(&p, "b@test.local", "buyer").await;
    Ctx { p, creator, buyer, storage, db }
}

/// `newUser`: verified email and age, withdrawal waived, client seed chosen.
pub async fn new_user(p: &AppState, email: &str, username: &str) -> String {
    let id = create_user(&p.pool, NewUser { email, username, age_verified: true, withdrawal_waived: true, email_verified: true, ..Default::default() }).await;
    Economy::new(p.clone()).set_client_seed(&id, &format!("graine-{username}")).await.unwrap();
    id
}

/// The error code of a failed call (panics if it succeeded or failed with something else).
pub fn code<T: Debug>(r: Result<T>) -> ErrorCode {
    match r {
        Ok(v) => panic!("expected an error, got {v:?}"),
        Err(e) => e.code().unwrap_or_else(|| panic!("expected an app error, got {e:?}")),
    }
}

/// A small PNG (`png(n)` of the TS tests: (60 + n) × 80, a color depending on n).
pub fn png(n: u32) -> Vec<u8> {
    png_sized(60 + n, 80, [((n * 20) % 255) as u8, 80, 160])
}

pub fn png_sized(w: u32, h: u32, rgb: [u8; 3]) -> Vec<u8> {
    let img = image::RgbImage::from_pixel(w, h, image::Rgb(rgb));
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

pub fn meta(title: &str, rarity: &str) -> AddPhotoMeta {
    AddPhotoMeta { title: Some(title.into()), rarity: Some(rarity.into()), is_bonus: None }
}

/// `makeSeries`: a draft collection with one photo per given rarity (and a bonus photo).
pub async fn make_series(ctx: &Ctx, rarities: &[&str], bonus: bool) -> String {
    let (id, _) = creator::create_series(&ctx.p, &ctx.creator, "My series", Some("desc")).await.unwrap();
    for (i, r) in rarities.iter().enumerate() {
        creator::add_photo(&ctx.p, &ctx.creator, &id, png(i as u32), meta(&format!("P{i}"), r)).await.unwrap();
    }
    if bonus {
        creator::add_photo(&ctx.p, &ctx.creator, &id, png(99), AddPhotoMeta { title: Some("Bonus".into()), rarity: None, is_bonus: Some(true) }).await.unwrap();
    }
    id
}

/// `publishLive`: submitted through the code under test, then approved (the moderator's `approveSeries`) in SQL.
pub async fn publish_live(ctx: &Ctx, series_id: &str) {
    creator::publish_series(&ctx.p, &ctx.creator, series_id, true).await.unwrap();
    approve(ctx, series_id).await;
}

pub async fn approve(ctx: &Ctx, series_id: &str) {
    sqlx::query(r#"UPDATE "Series" SET "status" = 'LIVE', "reviewNote" = NULL WHERE "id" = $1 AND "status" = 'IN_REVIEW'"#).bind(series_id).execute(&ctx.p.pool).await.unwrap();
}

/// `open(quantity, slug, uid)`: a mock purchase, paid and dealt.
pub async fn open(ctx: &Ctx, quantity: i32, slug: &str, user: &str) -> Result<economy::draw::FulfillResult> {
    let eco = Economy::new(ctx.p.clone());
    let key = uuid::Uuid::new_v4().to_string();
    let purchase = eco.create_purchase(CreatePurchase { user_id: user, case_slug: slug, quantity, idempotency_key: &key, provider: "mock" }).await?;
    eco.confirm_payment(&purchase.id, &format!("ref_{}", purchase.id)).await
}

pub async fn exec(ctx: &Ctx, sql: &str) {
    sqlx::query(sql).execute(&ctx.p.pool).await.unwrap();
}

pub async fn scalar_i64(ctx: &Ctx, sql: &str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(&ctx.p.pool).await.unwrap()
}

pub async fn scalar_str(ctx: &Ctx, sql: &str) -> String {
    sqlx::query_scalar(sql).fetch_one(&ctx.p.pool).await.unwrap()
}

/// Photos of a collection by number: (id, rarity, storageKey).
pub async fn photos(ctx: &Ctx, series_id: &str) -> Vec<(String, String, String)> {
    sqlx::query_as(r#"SELECT "id", "rarity", "storageKey" FROM "Photo" WHERE "seriesId" = $1 ORDER BY "number""#).bind(series_id).fetch_all(&ctx.p.pool).await.unwrap()
}

pub async fn case_slug(ctx: &Ctx, case_id: &str) -> String {
    sqlx::query_scalar(r#"SELECT "slug" FROM "Case" WHERE "id" = $1"#).bind(case_id).fetch_one(&ctx.p.pool).await.unwrap()
}

pub async fn draw_config(ctx: &Ctx, case_id: &str) -> draw_engine::DrawConfig {
    let v: Value = sqlx::query_scalar(r#"SELECT "drawConfig" FROM "Case" WHERE "id" = $1"#).bind(case_id).fetch_one(&ctx.p.pool).await.unwrap();
    draw_engine::DrawConfig::parse(&v).unwrap()
}

pub async fn set_flag(ctx: &Ctx, key: &str, enabled: bool) {
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ($1, $2, now()) ON CONFLICT ("key") DO UPDATE SET "enabled" = $2"#)
        .bind(key)
        .bind(enabled)
        .execute(&ctx.p.pool)
        .await
        .unwrap();
    ctx.p.flags.reset();
}

/* ---------- HTTP ---------- */

pub struct Reply {
    pub status: StatusCode,
    pub headers: axum::http::HeaderMap,
    pub bytes: Vec<u8>,
}

impl Reply {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes).unwrap_or(Value::Null)
    }
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| v.to_str().ok())
    }
    pub fn code(&self) -> Value {
        self.json()["error"]["code"].clone()
    }
}

pub fn app(ctx: &Ctx) -> Router {
    platform::http::with_common_layers(catalog::http::router(), ctx.p.clone())
}

pub async fn cookie_for(ctx: &Ctx, user: &str) -> String {
    format!("oc_session={}", create_session(&ctx.p.pool, user, now() + chrono::Duration::days(1)).await)
}

/// Sends one request through the whole router (`cookie` = `None` for an anonymous request).
pub async fn send(ctx: &Ctx, method: &str, uri: &str, cookie: Option<&str>, content_type: Option<&str>, body: Vec<u8>, extra: &[(&str, &str)]) -> Reply {
    let mut req = Request::builder().method(method).uri(uri).header("host", "localhost:4001");
    if let Some(c) = cookie {
        req = req.header("cookie", c);
    }
    if let Some(ct) = content_type {
        req = req.header("content-type", ct);
    }
    for (k, v) in extra {
        req = req.header(*k, *v);
    }
    let res = app(ctx).oneshot(req.body(Body::from(body)).unwrap()).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
    Reply { status, headers, bytes }
}

pub async fn get(ctx: &Ctx, uri: &str, cookie: Option<&str>) -> Reply {
    send(ctx, "GET", uri, cookie, None, Vec::new(), &[]).await
}

pub async fn json_req(ctx: &Ctx, method: &str, uri: &str, cookie: Option<&str>, body: Value) -> Reply {
    send(ctx, method, uri, cookie, Some("application/json"), body.to_string().into_bytes(), &[]).await
}

/// A multipart body: `(name, Some(file name) for a file, bytes)`.
pub fn multipart(fields: &[(&str, Option<&str>, &[u8])]) -> (String, Vec<u8>) {
    let boundary = "----oc-test-boundary";
    let mut body = Vec::new();
    for (name, file, data) in fields {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        match file {
            Some(f) => body.extend_from_slice(format!("Content-Disposition: form-data; name=\"{name}\"; filename=\"{f}\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes()),
            None => body.extend_from_slice(format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes()),
        }
        body.extend_from_slice(data);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}
