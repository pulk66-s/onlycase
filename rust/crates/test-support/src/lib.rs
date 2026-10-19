//! Integration-test support: one fresh PostgreSQL database per test, plus the fixtures of `src/server/demo.ts` and
//! `src/server/users.ts`.
//!
//! The schema is the one Prisma owns: a template database is built once from `prisma/migrations/*/migration.sql`
//! (named after a hash of those files, so a new migration builds a new template), then every test clones it with
//! `CREATE DATABASE … TEMPLATE …`. Tests are therefore isolated and run in parallel. The database is dropped when the
//! `TestDb` is dropped, even when the test panics. When a background task of the test (an email sent without being
//! awaited) still holds a connection, the drop is retried just after the test returns; databases left behind by an
//! interrupted run are swept after 30 minutes (their name carries their creation time).
//!
//! Server: `TEST_DATABASE_URL` (default `postgres://onlycase:onlycase@localhost:5432/postgres`, i.e. `npm run db:start`).

use std::path::PathBuf;
use std::str::FromStr;

use chrono::{NaiveDateTime, Utc};
use draw_engine::config::{DrawConfig, ShardConfig};
use draw_engine::fairness::{derive_server_seed, hash_seed, new_salt};
use draw_engine::rarity::default_tiers;
use sha2::{Digest, Sha256};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::{ConnectOptions, Connection, Executor, PgConnection, PgPool};

/// Development master key (`src/server/seeds.ts`), the one `Settings::development()` uses.
pub const DEV_MASTER_KEY: &str = "0000000000000000000000000000000000000000000000000000000000000000";
const TEMPLATE_LOCK: i64 = 7_351_202_610;

fn admin_options() -> PgConnectOptions {
    let url = std::env::var("TEST_DATABASE_URL").unwrap_or_else(|_| "postgres://onlycase:onlycase@localhost:5432/postgres".into());
    PgConnectOptions::from_str(&url).expect("TEST_DATABASE_URL").options([("timezone", "UTC")])
}

fn migrations() -> Vec<(String, String)> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../prisma/migrations");
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", dir.display()))
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.join("migration.sql").is_file())
        .collect();
    dirs.sort();
    dirs.into_iter()
        .map(|p| (p.file_name().unwrap().to_string_lossy().into_owned(), std::fs::read_to_string(p.join("migration.sql")).unwrap()))
        .collect()
}

/// Builds the template database once (all test processes serialize on an advisory lock), returns its name.
async fn ensure_template(admin: &mut PgConnection) -> String {
    let migrations = migrations();
    let mut h = Sha256::new();
    for (name, sql) in &migrations {
        h.update(name.as_bytes());
        h.update(sql.as_bytes());
    }
    let name = format!("oc_rs_tpl_{}", &hex::encode(h.finalize())[..12]);
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)")
        .bind(&name)
        .fetch_one(&mut *admin)
        .await
        .unwrap();
    if !exists {
        let building = format!("{name}_build");
        admin.execute(format!(r#"DROP DATABASE IF EXISTS "{building}""#).as_str()).await.unwrap();
        admin.execute(format!(r#"CREATE DATABASE "{building}""#).as_str()).await.unwrap();
        let mut conn = admin_options().database(&building).connect().await.unwrap();
        for (migration, sql) in &migrations {
            sqlx::raw_sql(sql).execute(&mut conn).await.unwrap_or_else(|e| panic!("migration {migration}: {e}"));
        }
        conn.close().await.unwrap();
        // Renamed only once complete: a crash half way never leaves a broken template behind.
        admin.execute(format!(r#"ALTER DATABASE "{building}" RENAME TO "{name}""#).as_str()).await.unwrap();
        // Templates of older migration sets are no longer used by anyone (clones happen under the same lock).
        let stale: Vec<String> = sqlx::query_scalar("SELECT datname FROM pg_database WHERE datname LIKE 'oc\\_rs\\_tpl\\_%' AND datname <> $1")
            .bind(&name)
            .fetch_all(&mut *admin)
            .await
            .unwrap();
        for old in stale {
            let _ = admin.execute(format!(r#"DROP DATABASE IF EXISTS "{old}""#).as_str()).await;
        }
    }
    name
}

pub struct TestDb {
    pub pool: PgPool,
    pub name: String,
}

impl TestDb {
    pub async fn new() -> Self {
        let mut admin = admin_options().connect().await.expect("PostgreSQL is not reachable: run `npm run db:start` or set TEST_DATABASE_URL");
        sqlx::query("SELECT pg_advisory_lock($1)").bind(TEMPLATE_LOCK).execute(&mut admin).await.unwrap();
        let template = ensure_template(&mut admin).await;
        sweep_stale(&mut admin).await;
        let name = format!("oc_rs_test_{}_{}", Utc::now().timestamp(), uuid::Uuid::new_v4().simple());
        admin.execute(format!(r#"CREATE DATABASE "{name}" TEMPLATE "{template}""#).as_str()).await.unwrap();
        sqlx::query("SELECT pg_advisory_unlock($1)").bind(TEMPLATE_LOCK).execute(&mut admin).await.unwrap();
        admin.close().await.unwrap();

        let pool = PgPoolOptions::new().max_connections(20).connect_with(Self::options_for(&name)).await.unwrap();
        Self { pool, name }
    }

    /// Connection options of this test database (UTC session, like the services).
    pub fn options_for(name: &str) -> PgConnectOptions {
        admin_options().database(name)
    }

    pub fn options(&self) -> PgConnectOptions {
        Self::options_for(&self.name)
    }
}

/// Drops a test database, giving up after 2 s instead of waiting (see [`TestDb`]'s `Drop`). True when it is gone.
async fn try_drop(name: &str) -> bool {
    let Ok(mut admin) = admin_options().connect().await else { return false };
    let _ = admin.execute("SET statement_timeout = '2s'").await;
    admin.execute(format!(r#"DROP DATABASE IF EXISTS "{name}" WITH (FORCE)"#).as_str()).await.is_ok()
}

/// Test databases left behind by an interrupted run (their name carries their creation time): dropped after 30 min.
async fn sweep_stale(admin: &mut PgConnection) {
    let names: Vec<String> = sqlx::query_scalar(r#"SELECT datname FROM pg_database WHERE datname LIKE 'oc\_rs\_test\_%'"#).fetch_all(&mut *admin).await.unwrap_or_default();
    let limit = Utc::now().timestamp() - 1800;
    for name in names {
        let created = name.trim_start_matches("oc_rs_test_").split('_').next().and_then(|t| t.parse::<i64>().ok());
        if created.is_none_or(|t| t < limit) {
            let _ = admin.execute(format!(r#"DROP DATABASE IF EXISTS "{name}" WITH (FORCE)"#).as_str()).await;
        }
    }
}

impl Drop for TestDb {
    fn drop(&mut self) {
        let name = self.name.clone();
        // Drop runs inside the test's runtime: the cleanup gets its own thread and runtime. The pool is not closed
        // gracefully (a transaction abandoned by a failing call only gives its connection back on a later tick of the
        // test's runtime, which never comes): FORCE terminates whatever is still connected.
        //
        // A connection still busy in a background task of the test (an email sent without being awaited) belongs to
        // the test's runtime, which is blocked here: PostgreSQL then waits for it before dropping. So the drop gives
        // up after 2 s and is retried in the background once the test has returned and its runtime closed the socket.
        let done = std::thread::spawn({
            let name = name.clone();
            move || tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(try_drop(&name))
        })
        .join()
        .unwrap_or(false);
        if !done {
            std::thread::spawn(move || {
                tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async move {
                    for _ in 0..20 {
                        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                        if try_drop(&name).await {
                            return;
                        }
                    }
                })
            });
        }
    }
}

pub fn now() -> NaiveDateTime {
    let n = Utc::now().naive_utc();
    n - chrono::Duration::nanoseconds(i64::from(n.and_utc().timestamp_subsec_nanos() % 1_000_000))
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[derive(Default)]
pub struct NewUser<'a> {
    pub email: &'a str,
    pub username: &'a str,
    pub age_verified: bool,
    pub withdrawal_waived: bool,
    pub email_verified: bool,
    pub weekly_spend_limit_cents: Option<i32>,
}

/// `createUser`: the account and its first (active) server seed, without a client seed.
pub async fn create_user(pool: &PgPool, u: NewUser<'_>) -> String {
    let id = new_id();
    let at = now();
    sqlx::query(
        r#"INSERT INTO "User" ("id", "email", "username", "ageVerifiedAt", "withdrawalWaivedAt", "emailVerifiedAt", "weeklySpendLimitCents")
           VALUES ($1, $2, $3, $4, $5, $6, $7)"#,
    )
    .bind(&id)
    .bind(u.email)
    .bind(u.username)
    .bind(u.age_verified.then_some(at))
    .bind(u.withdrawal_waived.then_some(at))
    .bind(u.email_verified.then_some(at))
    .bind(u.weekly_spend_limit_cents)
    .execute(pool)
    .await
    .unwrap();
    let salt = new_salt();
    sqlx::query(r#"INSERT INTO "ServerSeed" ("id", "userId", "seed", "salt", "hash") VALUES ($1, $2, '', $3, $4)"#)
        .bind(new_id())
        .bind(&id)
        .bind(&salt)
        .bind(hash_seed(&derive_server_seed(DEV_MASTER_KEY, &salt)))
        .execute(pool)
        .await
        .unwrap();
    id
}

/// A fan ready to buy: verified email and age, withdrawal waived.
pub async fn create_fan(pool: &PgPool, email: &str, username: &str) -> String {
    create_user(pool, NewUser { email, username, age_verified: true, withdrawal_waived: true, email_verified: true, ..Default::default() }).await
}

/// The 18 photos of the prototype series: 7 common, 5 uncommon, 3 rare, 2 epic, 1 legendary.
pub const DEMO_PHOTOS: [(&str, usize); 18] = [
    ("Morning coffee", 0), ("Balcony", 0), ("Reflection", 0), ("Alley", 0), ("Reading", 0), ("Window", 0), ("Terrace", 0),
    ("Beach", 1), ("Mirror", 1), ("Bicycle", 1), ("Rooftops", 1), ("Market", 1),
    ("Sunset", 2), ("Neon lights", 2), ("Pool", 2),
    ("Golden hour", 3), ("Backlight", 3),
    ("Golden Hour — Signature", 4),
];

#[derive(Debug, Clone)]
pub struct DemoSeries {
    pub creator_id: String,
    pub creator_user_id: String,
    pub series_id: String,
    pub series_slug: String,
    pub case_id: String,
    pub case_slug: String,
}

/// `createDemoSeries`: a creator, the Golden Hour series (LIVE, 18 photos + 1 bonus) and its case (2.99 € / 26.90 €).
pub async fn create_demo_series(pool: &PgPool, suffix: &str, draw_config: Option<&DrawConfig>) -> DemoSeries {
    let creator_user_id = create_user(
        pool,
        NewUser { email: &format!("luna{suffix}@onlycase.local"), username: &format!("lunarivera{suffix}"), age_verified: true, email_verified: true, ..Default::default() },
    )
    .await;
    let creator_id = new_id();
    sqlx::query(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName", "kycVerifiedAt") VALUES ($1, $2, $3, '[Bot] Luna Rivera', $4)"#)
        .bind(&creator_id)
        .bind(&creator_user_id)
        .bind(format!("lunarivera{suffix}"))
        .bind(now())
        .execute(pool)
        .await
        .unwrap();
    let series_id = new_id();
    let series_slug = format!("golden-hour{suffix}");
    sqlx::query(
        r#"INSERT INTO "Series" ("id", "creatorId", "slug", "title", "status", "shardConfig", "rarities")
           VALUES ($1, $2, $3, 'Golden Hour', 'LIVE', $4, $5)"#,
    )
    .bind(&series_id)
    .bind(&creator_id)
    .bind(&series_slug)
    .bind(serde_json::to_value(ShardConfig::default_config()).unwrap())
    .bind(serde_json::to_value(default_tiers()).unwrap())
    .execute(pool)
    .await
    .unwrap();
    let tiers = default_tiers();
    for (i, (title, rarity)) in DEMO_PHOTOS.iter().enumerate() {
        sqlx::query(r#"INSERT INTO "Photo" ("id", "seriesId", "number", "title", "rarity", "storageKey", "isPreview") VALUES ($1, $2, $3, $4, $5, $6, $7)"#)
            .bind(new_id())
            .bind(&series_id)
            .bind(i as i32 + 1)
            .bind(title)
            .bind(&tiers[*rarity].key)
            .bind(format!("demo/golden-hour/{}.jpg", i + 1))
            .bind(i < 3)
            .execute(pool)
            .await
            .unwrap();
    }
    sqlx::query(
        r#"INSERT INTO "Photo" ("id", "seriesId", "number", "title", "rarity", "storageKey", "isBonus")
           VALUES ($1, $2, 99, 'Backstage — Exclusive bonus', 'LEGENDARY', 'demo/golden-hour/bonus.jpg', true)"#,
    )
    .bind(new_id())
    .bind(&series_id)
    .execute(pool)
    .await
    .unwrap();
    let case_id = new_id();
    sqlx::query(
        r#"INSERT INTO "Case" ("id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "drawConfig")
           VALUES ($1, $2, $3, 'Case Golden Hour', 299, 2690, $4)"#,
    )
    .bind(&case_id)
    .bind(&series_id)
    .bind(&series_slug)
    .bind(serde_json::to_value(draw_config.cloned().unwrap_or_else(DrawConfig::default_config)).unwrap())
    .execute(pool)
    .await
    .unwrap();
    DemoSeries { creator_id, creator_user_id, series_slug: series_slug.clone(), series_id, case_id, case_slug: series_slug }
}

/// Opens a session for the user, returns the cookie token (only its SHA-256 is stored, like `src/server/session.ts`).
pub async fn create_session(pool: &PgPool, user_id: &str, expires_at: NaiveDateTime) -> String {
    let token = format!("tok_{}", uuid::Uuid::new_v4().simple());
    sqlx::query(r#"INSERT INTO "Session" ("id", "tokenHash", "userId", "expiresAt") VALUES ($1, $2, $3, $4)"#)
        .bind(new_id())
        .bind(hex::encode(Sha256::digest(token.as_bytes())))
        .bind(user_id)
        .bind(expires_at)
        .execute(pool)
        .await
        .unwrap();
    token
}
