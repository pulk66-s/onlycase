//! Shared setup of the demo tests. No logic under test lives here: fixtures, readers and a fake media server.
#![allow(dead_code)]

use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use draw_engine::config::{DrawConfig, ShardConfig};
use draw_engine::rarity::default_tiers;
use platform::{AppState, Platform, Settings};
use test_support::{create_user, new_id, NewUser, TestDb};

pub struct Ctx {
    pub p: AppState,
    pub storage: tempfile::TempDir,
    pub db: TestDb,
}

/// A fresh database and storage folder; extra settings on top of `Settings::development()`.
pub async fn setup_with(extra: &[(&str, &str)]) -> Ctx {
    let db = TestDb::new().await;
    let storage = tempfile::tempdir().unwrap();
    // No spacing between downloads, except where a test asks for it (the real default is 700 ms).
    let mut settings = Settings::development().with("STORAGE_DIR", storage.path().to_str().unwrap()).with("DEMO_FETCH_SPACING_MS", "0");
    for (k, v) in extra {
        settings = settings.with(k, v);
    }
    let p = Arc::new(Platform::for_tests(db.pool.clone(), settings));
    Ctx { p, storage, db }
}

pub async fn setup() -> Ctx {
    setup_with(&[]).await
}

impl Ctx {
    pub fn pool(&self) -> &sqlx::PgPool {
        &self.db.pool
    }

    pub async fn count(&self, sql: &str) -> i64 {
        sqlx::query_scalar(sql).fetch_one(self.pool()).await.unwrap()
    }

    pub async fn exec(&self, sql: &str) {
        sqlx::query(sql).execute(self.pool()).await.unwrap();
    }

    /// A creator `handle` (display name `prefix + handle`) with one live drop and a streak goal on it
    /// (`botCreator` of demo-fans.test.ts).
    pub async fn bot_creator(&self, handle: &str, days: i32, reward_cases: i32, repeat: bool, prefix: &str) -> String {
        let user = create_user(self.pool(), NewUser { email: &format!("{handle}@onlycase.local"), username: handle, age_verified: true, ..Default::default() }).await;
        let creator = new_id();
        sqlx::query(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ($1, $2, $3, $4)"#)
            .bind(&creator)
            .bind(&user)
            .bind(handle)
            .bind(format!("{prefix}{handle}"))
            .execute(self.pool())
            .await
            .unwrap();
        let series = new_id();
        sqlx::query(r#"INSERT INTO "Series" ("id", "creatorId", "slug", "title", "status", "rarities", "shardConfig") VALUES ($1, $2, $3, $4, 'LIVE', $5, $6)"#)
            .bind(&series)
            .bind(&creator)
            .bind(format!("{handle}-s"))
            .bind(handle)
            .bind(serde_json::to_value(default_tiers()).unwrap())
            .bind(serde_json::to_value(ShardConfig::default_config()).unwrap())
            .execute(self.pool())
            .await
            .unwrap();
        let case = new_id();
        sqlx::query(r#"INSERT INTO "Case" ("id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "drawConfig") VALUES ($1, $2, $3, 'Standard', 199, 1790, $4)"#)
            .bind(&case)
            .bind(&series)
            .bind(format!("{handle}-c"))
            .bind(serde_json::to_value(DrawConfig::default_config()).unwrap())
            .execute(self.pool())
            .await
            .unwrap();
        sqlx::query(r#"INSERT INTO "StreakGoal" ("id", "creatorId", "caseId", "days", "rewardCases", "repeat") VALUES ($1, $2, $3, $4, $5, $6)"#)
            .bind(new_id())
            .bind(&creator)
            .bind(&case)
            .bind(days)
            .bind(reward_cases)
            .bind(repeat)
            .execute(self.pool())
            .await
            .unwrap();
        creator
    }

    /// (current, lastDay) of a member's streak with a creator.
    pub async fn streak_of(&self, username: &str, handle: &str) -> (i32, i32) {
        sqlx::query_as(
            r#"SELECT s."current", s."lastDay" FROM "CreatorStreak" s JOIN "User" u ON u."id" = s."userId" JOIN "Creator" c ON c."id" = s."creatorId"
               WHERE u."username" = $1 AND c."handle" = $2"#,
        )
        .bind(username)
        .bind(handle)
        .fetch_one(self.pool())
        .await
        .unwrap()
    }
}

/// A small PNG of `w`×`h`.
pub fn png(w: u32, h: u32) -> Vec<u8> {
    let img = image::RgbImage::from_fn(w, h, |x, y| image::Rgb([(x % 256) as u8, (y % 256) as u8, 128]));
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

/// test/fixtures/demo-exif (shared with `src/server/demo-exif.test.ts`): `gps.jpg`, `gps.png`, `gps.webp`, 40×20 stored
/// (left half red, right half blue) with orientation 6, EXIF (camera, owner, GPS) and XMP (author).
pub fn exif_fixture(name: &str) -> Vec<u8> {
    std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures/demo-exif").join(name)).unwrap()
}

fn video_fixture(name: &str) -> Vec<u8> {
    std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures/video").join(name)).unwrap()
}

/// A tiny real video (test/fixtures/video): the storage parses and cleans videos, so a bare header is refused.
pub fn mp4() -> Vec<u8> {
    video_fixture("faststart.mov")
}

pub fn webm() -> Vec<u8> {
    video_fixture("meta.webm")
}

/// A local stand-in for picsum, MDN, Wikimedia Commons and its thumbnails, counting its hits.
#[derive(Clone, Default)]
pub struct FakeMedia {
    pub hits: Arc<AtomicUsize>,
    /// Paths requested, in order.
    pub log: Arc<Mutex<Vec<String>>>,
    /// Remaining 429 answers for `/busy` (with `Retry-After: 1`).
    pub busy: Arc<AtomicUsize>,
}

#[derive(serde::Deserialize)]
struct Search {
    gsrsearch: Option<String>,
}

pub async fn fake_media() -> (FakeMedia, String) {
    let state = FakeMedia::default();
    let app = Router::new()
        .route("/seed/{seed}/{w}/{h}", get(|axum::extract::Path((_, w, h)): axum::extract::Path<(String, u32, u32)>| async move { png(w / 10, h / 10) }))
        .route("/flower.mp4", get(|| async { mp4() }))
        .route("/flower.webm", get(|| async { webm() }))
        .route("/earth.gif", get(|| async { png(30, 30) }))
        .route("/thumb/{name}", get(|axum::extract::Path(name): axum::extract::Path<String>| async move {
            if name.starts_with("broken") { (StatusCode::NOT_FOUND, Vec::new()).into_response() } else { png(90, 120).into_response() }
        }))
        .route("/exif/{name}", get(|axum::extract::Path(name): axum::extract::Path<String>| async move { exif_fixture(&name) }))
        .route("/missing", get(|| async { StatusCode::NOT_FOUND }))
        .route("/busy", get(|State(s): State<FakeMedia>| async move {
            if s.busy.load(Ordering::SeqCst) > 0 {
                s.busy.fetch_sub(1, Ordering::SeqCst);
                let mut h = HeaderMap::new();
                h.insert("retry-after", "1".parse().unwrap());
                (StatusCode::TOO_MANY_REQUESTS, h, Vec::new()).into_response()
            } else {
                b"finally".to_vec().into_response()
            }
        }))
        .route("/api.php", get(|Query(q): Query<Search>, headers: HeaderMap| async move {
            let query = q.gsrsearch.unwrap_or_default();
            let host = headers.get("host").and_then(|h| h.to_str().ok()).unwrap_or("").to_string();
            // Two results per search, named after the query; "nothing" finds nothing.
            if query.starts_with("nothing") {
                return axum::Json(serde_json::json!({ "batchcomplete": "" })).into_response();
            }
            let slug: String = query.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
            axum::Json(serde_json::json!({ "query": { "pages": {
                "12": { "index": 2, "imageinfo": [{ "mime": "image/jpeg", "thumburl": format!("http://{host}/thumb/{slug}-b.jpg?x=1") }] },
                "7": { "index": 1, "imageinfo": [{ "mime": "image/png", "thumburl": format!("http://{host}/thumb/{slug}-a.png") }] },
                "9": { "index": 3, "imageinfo": [{ "mime": "image/svg+xml", "thumburl": format!("http://{host}/thumb/{slug}-c.svg") }] },
            } } })).into_response()
        }))
        .layer(axum::middleware::from_fn_with_state(state.clone(), |State(s): State<FakeMedia>, req: axum::extract::Request, next: axum::middleware::Next| async move {
            s.hits.fetch_add(1, Ordering::SeqCst);
            s.log.lock().unwrap().push(req.uri().to_string());
            next.run(req).await
        }))
        .with_state(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr: SocketAddr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (state, format!("http://{addr}"))
}
