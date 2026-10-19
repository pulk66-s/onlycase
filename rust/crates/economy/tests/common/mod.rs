//! Shared setup of the economy functional tests. No logic under test lives here: only fixtures and readers.
//!
//! `setup()` is the `beforeEach` of `src/server/draw.test.ts`: a fresh database (cloned from the Prisma migrations, see
//! `test-support`), the LIVE "Golden Hour" demo collection (18 photos + 1 bonus, case at 2.99 € / 26.90 €, default
//! odds), and a fan with verified email and age, withdrawal waived and client seed "test-seed". The helpers write the
//! state a test needs directly in SQL (pity, shards, copies, flags) and read results back the same way, so assertions
//! never depend on the code under test to observe it.
#![allow(dead_code, unused_imports)]

pub mod api;

use std::fmt::Debug;
use std::sync::Arc;

use economy::draw::FulfillResult;
use economy::purchases::CreatePurchase;
use economy::{Economy, ErrorCode, Platform, Result, Settings};
use test_support::{create_demo_series, create_fan, DemoSeries, TestDb};

pub struct Ctx {
    pub eco: Arc<Economy>,
    pub user: String,
    pub demo: DemoSeries,
    pub db: TestDb,
}

pub async fn setup() -> Ctx {
    setup_with(Settings::development()).await
}

/// A LIVE demo series and a fan ready to buy, with their client seed chosen.
pub async fn setup_with(settings: Settings) -> Ctx {
    let db = TestDb::new().await;
    let demo = create_demo_series(&db.pool, "", None).await;
    let user = create_fan(&db.pool, "fan@test.local", "fan").await;
    let eco = Arc::new(Economy::new(Arc::new(Platform::for_tests(db.pool.clone(), settings))));
    eco.set_client_seed(&user, "test-seed").await.unwrap();
    Ctx { eco, user, demo, db }
}

pub fn key() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// The error code of a failed call (panics if it succeeded or failed with something else).
pub fn code<T: Debug>(r: Result<T>) -> ErrorCode {
    match r {
        Ok(v) => panic!("expected an error, got {v:?}"),
        Err(e) => e.code().unwrap_or_else(|| panic!("expected an app error, got {e:?}")),
    }
}

impl Ctx {
    pub fn pool(&self) -> &sqlx::PgPool {
        &self.db.pool
    }

    pub fn purchase<'a>(&'a self, quantity: i32, idempotency_key: &'a str) -> CreatePurchase<'a> {
        CreatePurchase { user_id: &self.user, case_slug: &self.demo.case_slug, quantity, idempotency_key, provider: "mock" }
    }

    pub async fn buy_and_open(&self, quantity: i32) -> FulfillResult {
        self.buy_and_open_as(&self.user.clone(), quantity).await
    }

    pub async fn buy_and_open_as(&self, user: &str, quantity: i32) -> FulfillResult {
        let k = key();
        let p = self
            .eco
            .create_purchase(CreatePurchase { user_id: user, case_slug: &self.demo.case_slug, quantity, idempotency_key: &k, provider: "mock" })
            .await
            .unwrap();
        self.eco.confirm_payment(&p.id, &format!("ref_{}", p.id)).await.unwrap()
    }

    pub async fn set_pity(&self, since_legendary: i32, since_rare: i32) {
        sqlx::query(
            r#"INSERT INTO "PityState" ("userId", "caseId", "sinceLegendary", "sinceRare") VALUES ($1, $2, $3, $4)
               ON CONFLICT ("userId", "caseId") DO UPDATE SET "sinceLegendary" = $3, "sinceRare" = $4"#,
        )
        .bind(&self.user)
        .bind(&self.demo.case_id)
        .bind(since_legendary)
        .bind(since_rare)
        .execute(self.pool())
        .await
        .unwrap();
    }

    pub async fn pity(&self) -> (i32, i32) {
        sqlx::query_as(r#"SELECT "sinceLegendary", "sinceRare" FROM "PityState" WHERE "userId" = $1 AND "caseId" = $2"#)
            .bind(&self.user)
            .bind(&self.demo.case_id)
            .fetch_one(self.pool())
            .await
            .unwrap()
    }

    pub async fn give_shards(&self, balance: i32) {
        sqlx::query(
            r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES ($1, $2, $3)
               ON CONFLICT ("userId", "seriesId") DO UPDATE SET "balance" = $3"#,
        )
        .bind(&self.user)
        .bind(&self.demo.series_id)
        .bind(balance)
        .execute(self.pool())
        .await
        .unwrap();
    }

    pub async fn balance(&self) -> i32 {
        sqlx::query_scalar::<_, i32>(r#"SELECT "balance" FROM "ShardBalance" WHERE "userId" = $1 AND "seriesId" = $2"#)
            .bind(&self.user)
            .bind(&self.demo.series_id)
            .fetch_optional(self.pool())
            .await
            .unwrap()
            .unwrap_or(0)
    }

    /// Sets how many copies of a photo the fan owns.
    pub async fn give(&self, photo_id: &str, quantity: i32, source: &str) {
        sqlx::query(
            r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") VALUES ($1, $2, $3, $4::"ItemSource")
               ON CONFLICT ("userId", "photoId") DO UPDATE SET "quantity" = $3"#,
        )
        .bind(&self.user)
        .bind(photo_id)
        .bind(quantity)
        .bind(source)
        .execute(self.pool())
        .await
        .unwrap();
    }

    pub async fn quantity(&self, photo_id: &str) -> i32 {
        sqlx::query_scalar::<_, i32>(r#"SELECT "quantity" FROM "InventoryItem" WHERE "userId" = $1 AND "photoId" = $2"#)
            .bind(&self.user)
            .bind(photo_id)
            .fetch_optional(self.pool())
            .await
            .unwrap()
            .unwrap_or(0)
    }

    /// `SELECT count(*) FROM <table> [WHERE …]`.
    pub async fn count(&self, table: &str, filter: &str) -> i64 {
        let sql = if filter.is_empty() { format!(r#"SELECT count(*) FROM "{table}""#) } else { format!(r#"SELECT count(*) FROM "{table}" WHERE {filter}"#) };
        sqlx::query_scalar(&sql).fetch_one(self.pool()).await.unwrap()
    }

    pub async fn exec(&self, sql: &str) {
        sqlx::query(sql).execute(self.pool()).await.unwrap();
    }

    /// Non-bonus photos of the demo series, by number: (id, rarity).
    pub async fn photos(&self) -> Vec<(String, String)> {
        sqlx::query_as(r#"SELECT "id", "rarity" FROM "Photo" WHERE "seriesId" = $1 AND "isBonus" = false ORDER BY "number""#)
            .bind(&self.demo.series_id)
            .fetch_all(self.pool())
            .await
            .unwrap()
    }

    pub async fn bonus_photo(&self) -> String {
        sqlx::query_scalar(r#"SELECT "id" FROM "Photo" WHERE "seriesId" = $1 AND "isBonus" = true"#)
            .bind(&self.demo.series_id)
            .fetch_one(self.pool())
            .await
            .unwrap()
    }

    pub async fn set_flag(&self, key: &str, enabled: bool) {
        sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ($1, $2, now()) ON CONFLICT ("key") DO UPDATE SET "enabled" = $2"#)
            .bind(key)
            .bind(enabled)
            .execute(self.pool())
            .await
            .unwrap();
        self.eco.flags().reset();
    }
}
