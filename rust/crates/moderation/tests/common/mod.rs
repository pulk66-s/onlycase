//! Shared setup of the moderation tests. No logic under test lives here: only fixtures, SQL readers and the HTTP
//! harness.
//!
//! `setup()` is the `beforeEach` of `src/server/moderation.test.ts`: a fresh database, the LIVE demo collection
//! "Golden Hour" (creator `lunarivera`, email `luna@onlycase.local`), an ADMIN account `admin`, and three fans
//! (`fan0`…`fan2`, one per report needed to reach the auto-hide threshold) who each own the first photo.
//! E-mails are captured in memory (`p.mailer.sent()`), or go through [`fake_smtp`] when a test needs a recipient to
//! fail.
#![allow(dead_code)]

use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use platform::{Clock, Flags, MailTransport, Platform, Settings};
use serde_json::Value;
use sqlx::PgPool;
use test_support::{create_demo_series, create_session, create_user, now, DemoSeries, NewUser, TestDb};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tower::ServiceExt;

pub struct Ctx {
    pub p: Arc<Platform>,
    pub demo: DemoSeries,
    pub admin: String,
    pub fans: Vec<String>,
    pub photo: String,
    pub other_photo: String,
    pub db: TestDb,
}

pub async fn setup() -> Ctx {
    setup_with(Settings::development()).await
}

pub async fn setup_with(settings: Settings) -> Ctx {
    let db = TestDb::new().await;
    let p = Arc::new(Platform::for_tests(db.pool.clone(), settings));
    ctx_on(db, p).await
}

/// Same fixtures, on a platform built by the test (e.g. with a fake SMTP server).
pub async fn ctx_on(db: TestDb, p: Arc<Platform>) -> Ctx {
    let pool = &db.pool;
    let demo = create_demo_series(pool, "", None).await;
    let photos = photo_ids(pool, &demo.series_id).await;
    let admin = member(pool, "admin").await;
    set(pool, &format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{admin}'"#)).await;
    let mut fans = Vec::new();
    for i in 0..3 {
        let fan = member(pool, &format!("fan{i}")).await;
        own(pool, &fan, &photos[0]).await;
        fans.push(fan);
    }
    Ctx { p, demo, admin, fans, photo: photos[0].clone(), other_photo: photos[1].clone(), db }
}

/// A verified member `<name>@test.local` with a verified age.
pub async fn member(pool: &PgPool, name: &str) -> String {
    create_user(pool, NewUser { email: &format!("{name}@test.local"), username: name, age_verified: true, email_verified: true, ..Default::default() }).await
}

pub async fn own(pool: &PgPool, user: &str, photo: &str) {
    set(pool, &format!(r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") VALUES ('{user}', '{photo}', 1, 'DRAW')"#)).await;
}

pub async fn set(pool: &PgPool, sql: &str) {
    sqlx::query(sql).execute(pool).await.unwrap();
}

pub async fn photo_ids(pool: &PgPool, series_id: &str) -> Vec<String> {
    sqlx::query_scalar(r#"SELECT "id" FROM "Photo" WHERE "seriesId" = $1 AND "isBonus" = false ORDER BY "number""#).bind(series_id).fetch_all(pool).await.unwrap()
}

pub async fn scalar<T>(pool: &PgPool, sql: &str) -> T
where
    T: for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Send + Unpin,
{
    sqlx::query_scalar(sql).fetch_one(pool).await.unwrap()
}

pub async fn count(pool: &PgPool, sql: &str) -> i64 {
    scalar::<i64>(pool, sql).await
}

impl Ctx {
    pub fn pool(&self) -> &PgPool {
        &self.db.pool
    }

    /// Switches a feature flag, as an admin would (a `FeatureFlag` row), and forgets the cached state.
    #[allow(dead_code)]
    pub async fn set_flag(&self, key: &str, enabled: bool) {
        sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ($1, $2, now()) ON CONFLICT ("key") DO UPDATE SET "enabled" = $2"#)
            .bind(key)
            .bind(enabled)
            .execute(self.pool())
            .await
            .unwrap();
        self.p.flags.reset();
    }

    pub async fn is_hidden(&self, photo: &str) -> bool {
        count(self.pool(), &format!(r#"SELECT count(*) FROM "Photo" WHERE "id" = '{photo}' AND "hiddenAt" IS NOT NULL"#)).await == 1
    }

    pub async fn series_status(&self) -> String {
        scalar(self.pool(), &format!(r#"SELECT "status"::text FROM "Series" WHERE "id" = '{}'"#, self.demo.series_id)).await
    }

    /// (action, admin username or "system") of the journal, newest first.
    pub async fn journal(&self) -> Vec<(String, String)> {
        platform_log(self.pool()).await
    }

    pub async fn session_for(&self, user: &str) -> String {
        create_session(self.pool(), user, now() + chrono::Duration::days(1)).await
    }
}

pub async fn platform_log(pool: &PgPool) -> Vec<(String, String)> {
    sqlx::query_as(
        r#"SELECT l."action"::text, COALESCE(u."username", 'system') FROM "ModerationLog" l LEFT JOIN "User" u ON u."id" = l."adminId" ORDER BY l."createdAt" DESC, l."id""#,
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

/* ---------- HTTP ---------- */

pub fn app(p: &Arc<Platform>) -> Router {
    platform::http::with_common_layers(moderation::http::router(), p.clone())
}

/// Sends a request through the whole router (origin check and translated errors included).
pub async fn send(p: &Arc<Platform>, method: &str, uri: &str, token: Option<&str>, body: Option<&str>) -> (StatusCode, Value, axum::http::HeaderMap) {
    send_with(p, method, uri, &token.map(|t| format!("oc_session={t}")).unwrap_or_default(), body).await
}

/// Same, with a raw `Cookie` header (e.g. `oc_session=…; oc_locale=fr`).
pub async fn send_with(p: &Arc<Platform>, method: &str, uri: &str, cookie: &str, body: Option<&str>) -> (StatusCode, Value, axum::http::HeaderMap) {
    let mut req = Request::builder().method(method).uri(uri).header("host", "localhost:3000");
    if !cookie.is_empty() {
        req = req.header("cookie", cookie);
    }
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let res = app(p).oneshot(req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap()).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = http_body_util::BodyExt::collect(res.into_body()).await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null), headers)
}

/* ---------- Mail ---------- */

/// A platform whose emails go through SMTP at `127.0.0.1:port`.
pub fn with_smtp(pool: PgPool, settings: Settings, port: u16) -> Arc<Platform> {
    let settings = settings.with("SMTP_URL", &format!("smtp://127.0.0.1:{port}"));
    let mailer = MailTransport::from_settings(&settings);
    Arc::new(Platform { flags: Flags::new(pool.clone()), pool, settings, clock: Clock::system(), mailer })
}

/// A minimal SMTP server: refuses `RCPT TO` for the addresses in `refuse` (550), accepts everything else and records
/// each accepted recipient.
pub async fn fake_smtp(refuse: &'static [&'static str]) -> (u16, Arc<Mutex<Vec<String>>>) {
    fake_smtp_gated(refuse, None).await
}

/// A copy to `.0` is held at the end of its DATA (an SMTP server taking minutes) until a permit is added to `.1`;
/// `.2` turns true once it is held.
pub type Gate = (&'static str, Arc<tokio::sync::Semaphore>, Arc<std::sync::atomic::AtomicBool>);

/// [`fake_smtp`], with one recipient held by a [`Gate`].
pub async fn fake_smtp_gated(refuse: &'static [&'static str], gate: Option<Gate>) -> (u16, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let delivered = Arc::new(Mutex::new(Vec::new()));
    let store = Arc::clone(&delivered);
    tokio::spawn(async move {
        loop {
            let Ok((socket, _)) = listener.accept().await else { return };
            let store = Arc::clone(&store);
            let gate = gate.clone();
            tokio::spawn(async move {
                let (read, mut write) = socket.into_split();
                let mut lines = BufReader::new(read).lines();
                let mut rcpt = String::new();
                write.write_all(b"220 fake ESMTP\r\n").await.unwrap();
                while let Ok(Some(line)) = lines.next_line().await {
                    let cmd = line.to_ascii_uppercase();
                    if cmd.starts_with("EHLO") || cmd.starts_with("HELO") {
                        write.write_all(b"250-fake\r\n250 8BITMIME\r\n").await.unwrap();
                    } else if cmd.starts_with("RCPT TO") {
                        rcpt = line.split(['<', '>']).nth(1).unwrap_or("").to_string();
                        if refuse.contains(&rcpt.as_str()) {
                            write.write_all(b"550 mailbox unavailable\r\n").await.unwrap();
                        } else {
                            write.write_all(b"250 ok\r\n").await.unwrap();
                        }
                    } else if cmd == "DATA" {
                        write.write_all(b"354 go on\r\n").await.unwrap();
                        while let Ok(Some(l)) = lines.next_line().await {
                            if l == "." {
                                break;
                            }
                        }
                        if let Some((held, permits, started)) = &gate {
                            if rcpt == *held {
                                started.store(true, std::sync::atomic::Ordering::SeqCst);
                                permits.acquire().await.unwrap().forget();
                            }
                        }
                        store.lock().unwrap().push(rcpt.clone());
                        write.write_all(b"250 queued\r\n").await.unwrap();
                    } else if cmd == "QUIT" {
                        let _ = write.write_all(b"221 bye\r\n").await;
                        return;
                    } else {
                        write.write_all(b"250 ok\r\n").await.unwrap();
                    }
                }
            });
        }
    });
    (port, delivered)
}
