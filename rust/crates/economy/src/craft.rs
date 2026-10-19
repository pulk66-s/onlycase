//! Crafting a case with shards (`src/server/craft.ts`).

use draw_engine::{case_craft_cost, DrawConfig, ShardConfig};
use serde::Serialize;
use serde_json::Value;

use crate::draw::{fulfill_in_tx, FulfillResult, SHARDS_PROVIDER};
use platform::error::{Error, ErrorCode, Result};
use crate::limit::assert_not_self_excluded;
use crate::purchases::{assert_client_seed_bound, invalid_idempotency_key, is_valid_idempotency_key, sellable_case};
use platform::db::new_id;
use crate::Economy;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CraftResult {
    #[serde(flatten)]
    pub result: FulfillResult,
    pub cost: i32,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct CraftedPurchase {
    id: String,
    provider: String,
    slug: String,
    draw_config: Value,
    shard_config: Value,
}

fn craft_cost_of(draw_config: &Value, shard_config: &Value) -> Result<i32> {
    Ok(case_craft_cost(&DrawConfig::parse(draw_config)?, &ShardConfig::parse(shard_config)?))
}

impl Economy {
    /// Spends the collection's shards to open the case once for free. It is a normal opening (same fair draw, pity and
    /// log) recorded as a purchase with provider "shards" and amount 0; the shards are debited in the same transaction.
    /// Idempotent per `idempotency_key`, like a purchase.
    pub async fn craft_case(&self, user_id: &str, case_slug: &str, idempotency_key: &str) -> Result<CraftResult> {
        if !is_valid_idempotency_key(idempotency_key) {
            return Err(invalid_idempotency_key());
        }
        if let Some(previous) = self.replay_craft(user_id, idempotency_key, case_slug).await? {
            return Ok(previous);
        }
        // Same rule as a purchase: the client seed is chosen after the server seed hash is published.
        assert_client_seed_bound(&mut *self.p.pool.acquire().await?, user_id).await?;

        match self.craft_tx(user_id, case_slug, idempotency_key).await {
            // Two requests with the same key at the same time: the second picks up the first one's result.
            Err(e) if e.is_unique_violation() => match self.replay_craft(user_id, idempotency_key, case_slug).await? {
                Some(again) => Ok(again),
                None => Err(e),
            },
            other => other,
        }
    }

    async fn craft_tx(&self, user_id: &str, case_slug: &str, idempotency_key: &str) -> Result<CraftResult> {
        let now = self.p.now();
        let mut tx = self.p.pool.begin().await?;
        let user: Option<(Option<chrono::NaiveDateTime>, Option<chrono::NaiveDateTime>)> =
            sqlx::query_as(r#"SELECT "ageVerifiedAt", "selfExcludedUntil" FROM "User" WHERE "id" = $1"#)
                .bind(user_id)
                .fetch_optional(&mut *tx)
                .await?;
        let (age_verified_at, self_excluded_until) = user.ok_or(Error::app(ErrorCode::UNAUTHENTICATED))?;
        self.p.flags.assert_age_verified(age_verified_at).await?;
        assert_not_self_excluded(self_excluded_until, now)?;

        let kase = sellable_case(&mut tx, case_slug, user_id, "You can't open your own draws.").await?;
        let purchase_id = new_id();
        sqlx::query(
            r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "status", "paidAt", "createdAt")
               VALUES ($1, $2, $3, 1, 0, $4, $5, 'PAID', $6, $6)"#,
        )
        .bind(&purchase_id)
        .bind(user_id)
        .bind(&kase.id)
        .bind(SHARDS_PROVIDER)
        .bind(idempotency_key)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        // Fails with INSUFFICIENT_SHARDS when the balance is too low: the whole transaction, purchase included, is rolled back.
        let result = fulfill_in_tx(&mut tx, &self.p, &purchase_id).await?;
        let (draw_config, shard_config): (Value, Value) =
            sqlx::query_as(r#"SELECT c."drawConfig", s."shardConfig" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."id" = $1"#)
                .bind(&kase.id)
                .fetch_one(&mut *tx)
                .await?;
        tx.commit().await?;
        Ok(CraftResult { result, cost: craft_cost_of(&draw_config, &shard_config)? })
    }

    async fn replay_craft(&self, user_id: &str, idempotency_key: &str, case_slug: &str) -> Result<Option<CraftResult>> {
        let p: Option<CraftedPurchase> = sqlx::query_as(
            r#"SELECT p."id", p."provider", c."slug", c."drawConfig", s."shardConfig"
               FROM "Purchase" p JOIN "Case" c ON c."id" = p."caseId" JOIN "Series" s ON s."id" = c."seriesId"
               WHERE p."userId" = $1 AND p."idempotencyKey" = $2"#,
        )
        .bind(user_id)
        .bind(idempotency_key)
        .fetch_optional(&self.p.pool)
        .await?;
        let Some(p) = p else { return Ok(None) };
        if p.provider != SHARDS_PROVIDER || p.slug != case_slug {
            return Err(Error::app(ErrorCode::IDEMPOTENCY_CONFLICT));
        }
        let result = self.fulfill_purchase(&p.id).await?;
        Ok(Some(CraftResult { result, cost: craft_cost_of(&p.draw_config, &p.shard_config)? }))
    }
}
