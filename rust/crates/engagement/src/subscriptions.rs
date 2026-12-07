//! Creator subscriptions (`src/server/subscriptions.ts`). A creator offers plans ("every 7 days, 2 openings of this drop for
//! 4.99 €"). Each billing period is a `Purchase` of kind SUBSCRIPTION (spending limit, invoice, receipt like any sale) whose
//! fulfilment credits the subscription with its cases (that part lives in the economy service). The subscriber opens them
//! whenever they like: each opening is a normal fair draw recorded as a free purchase (provider "subscription").
//! A free plan (0 €) works the same way, its periods recorded with the "free" provider.

use std::collections::HashMap;

use catalog::creator::require_creator;
use catalog::creator_rules::{is_free_plan, plan_issue, PlanTerms, MAX_ACTIVE_PLANS};
use chrono::NaiveDateTime;
use economy::draw::{fulfill_in_tx, FulfillResult, FREE_PLAN_PROVIDER, SUBSCRIPTION_PROVIDER};
use economy::limit::{apply_due_limit, assert_not_self_excluded};
use economy::purchases::{weekly_spend_cents, Purchase};
use economy::revenue_share::{creator_share_of_sales, ShareConfig};
use economy::test_budget::charge_test_budget;
use economy::Economy;
use platform::db::new_id;
use platform::text::{js_len, js_trim};
use platform::time::iso;
use mail::mails::{subscription_cancelled, CancellationInfo};
use platform::i18n::as_locale;
use platform::{vars, AppState, Error, ErrorCode, Flag, Platform, Result};
use serde::Serialize;
use sqlx::PgConnection;

use crate::util::{assert_client_seed_bound, case_available, check_key, check_quantity, cover_url, is_write_conflict, trimmed_slice};

const DAY_MS: i64 = 86_400_000;

/* ---------- Creator side: plans ---------- */

#[derive(Debug, Clone)]
pub struct PlanInput {
    pub case_id: String,
    pub name: String,
    pub description: Option<String>,
    pub price_cents: i64,
    pub interval_days: i64,
    pub cases_per_interval: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct PlanRow {
    pub id: String,
    pub creator_id: String,
    pub case_id: String,
    pub name: String,
    pub description: Option<String>,
    pub price_cents: i32,
    pub interval_days: i32,
    pub cases_per_interval: i32,
    pub active: bool,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
}

const PLAN_COLUMNS: &str = r#""id", "creatorId", "caseId", "name", "description", "priceCents", "intervalDays", "casesPerInterval", "active", "createdAt""#;

/// `cleanName`: 2 to 60 characters once trimmed.
fn clean_name(name: &str) -> Result<String> {
    let n = js_trim(name);
    if js_len(n) < 2 || js_len(n) > 60 {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Subscription name: 2 to 60 characters."));
    }
    Ok(n.to_string())
}

fn check_terms(price_cents: i64, interval_days: i64, cases_per_interval: i64) -> Result<()> {
    let terms = PlanTerms { price_cents: price_cents as f64, interval_days: interval_days as f64, cases_per_interval: cases_per_interval as f64 };
    match plan_issue(terms) {
        Some((template, vars)) => Err(Error::with_vars(ErrorCode::INVALID_PRICE, template, vars)),
        None => Ok(()),
    }
}

async fn check_active_plan_count(p: &Platform, creator_id: &str) -> Result<()> {
    let open: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "SubscriptionPlan" WHERE "creatorId" = $1 AND "active" = true"#).bind(creator_id).fetch_one(&p.pool).await?;
    if open >= MAX_ACTIVE_PLANS {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "You can offer at most {max} subscriptions at the same time.", vars! { "max" => MAX_ACTIVE_PLANS }));
    }
    Ok(())
}

/// `createPlan`: on one of the creator's own drops, with bounded terms, a handful open at once.
pub async fn create_plan(p: &Platform, user_id: &str, input: PlanInput) -> Result<PlanRow> {
    let creator = require_creator(p, user_id).await?;
    let case_id: Option<String> = sqlx::query_scalar(r#"SELECT c."id" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."id" = $1 AND s."creatorId" = $2"#)
        .bind(&input.case_id)
        .bind(&creator.id)
        .fetch_optional(&p.pool)
        .await?;
    let case_id = case_id.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let name = clean_name(&input.name)?;
    check_terms(input.price_cents, input.interval_days, input.cases_per_interval)?;
    check_active_plan_count(p, &creator.id).await?;
    Ok(sqlx::query_as(&format!(
        r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "description", "priceCents", "intervalDays", "casesPerInterval", "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING {PLAN_COLUMNS}"#
    ))
    .bind(new_id())
    .bind(&creator.id)
    .bind(&case_id)
    .bind(&name)
    .bind(trimmed_slice(input.description.as_deref(), 300))
    .bind(input.price_cents as i32)
    .bind(input.interval_days as i32)
    .bind(input.cases_per_interval as i32)
    .bind(p.now())
    .fetch_one(&p.pool)
    .await?)
}

async fn owned_plan(p: &Platform, user_id: &str, plan_id: &str) -> Result<PlanRow> {
    let creator = require_creator(p, user_id).await?;
    let plan: Option<PlanRow> = sqlx::query_as(&format!(r#"SELECT {PLAN_COLUMNS} FROM "SubscriptionPlan" WHERE "id" = $1 AND "creatorId" = $2"#))
        .bind(plan_id)
        .bind(&creator.id)
        .fetch_optional(&p.pool)
        .await?;
    plan.ok_or(Error::app(ErrorCode::NOT_FOUND))
}

/// What a plan edit carries. `description: Some(None)` clears it; `None` leaves it as it is.
#[derive(Debug, Clone, Default)]
pub struct PlanUpdate {
    pub name: Option<String>,
    pub description: Option<Option<String>>,
    pub price_cents: Option<i64>,
    pub interval_days: Option<i64>,
    pub cases_per_interval: Option<i64>,
    pub active: Option<bool>,
}

/// `updatePlan`: current subscribers keep the terms they agreed to; withdrawing (`active: false`) closes it to new
/// subscribers and stops renewals at the end of the current periods.
pub async fn update_plan(p: &Platform, user_id: &str, plan_id: &str, input: PlanUpdate) -> Result<()> {
    let plan = owned_plan(p, user_id, plan_id).await?;
    let price = input.price_cents.unwrap_or(i64::from(plan.price_cents));
    let interval = input.interval_days.unwrap_or(i64::from(plan.interval_days));
    let cases = input.cases_per_interval.unwrap_or(i64::from(plan.cases_per_interval));
    check_terms(price, interval, cases)?;
    if input.active == Some(true) && !plan.active {
        check_active_plan_count(p, &plan.creator_id).await?;
    }
    let name = input.name.as_deref().map(clean_name).transpose()?;
    let description = input.description.as_ref().map(|d| trimmed_slice(d.as_deref(), 300));
    sqlx::query(
        r#"UPDATE "SubscriptionPlan" SET "priceCents" = $2, "intervalDays" = $3, "casesPerInterval" = $4,
           "name" = COALESCE($5, "name"), "description" = CASE WHEN $6 THEN $7 ELSE "description" END, "active" = COALESCE($8, "active")
           WHERE "id" = $1"#,
    )
    .bind(plan_id)
    .bind(price as i32)
    .bind(interval as i32)
    .bind(cases as i32)
    .bind(name)
    .bind(description.is_some())
    .bind(description.flatten())
    .bind(input.active)
    .execute(&p.pool)
    .await?;
    Ok(())
}

/// `deletePlan`: only a plan nobody ever subscribed to can be deleted; otherwise it is withdrawn.
pub async fn delete_plan(p: &Platform, user_id: &str, plan_id: &str) -> Result<()> {
    owned_plan(p, user_id, plan_id).await?;
    let subscribers: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Subscription" WHERE "planId" = $1"#).bind(plan_id).fetch_one(&p.pool).await?;
    if subscribers > 0 {
        return Err(Error::msg(ErrorCode::SERIES_LOCKED, "This subscription already has subscribers: withdraw it instead of deleting it."));
    }
    sqlx::query(r#"DELETE FROM "SubscriptionPlan" WHERE "id" = $1"#).bind(plan_id).execute(&p.pool).await?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanCase {
    pub id: String,
    pub name: String,
    pub series_title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatorPlan {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub active: bool,
    pub price_cents: i32,
    pub interval_days: i32,
    pub cases_per_interval: i32,
    pub case: PlanCase,
    pub subscribers: i64,
    pub gross_cents: i64,
    pub creator_share_cents: i64,
}

/// `listCreatorPlans`: the creator's plans for the studio, with their active subscribers and what they brought in.
pub async fn list_creator_plans(p: &Platform, creator_id: &str, revenue_share_bps: i32) -> Result<Vec<CreatorPlan>> {
    #[allow(clippy::type_complexity)]
    let plans: Vec<(String, String, Option<String>, bool, i32, i32, i32, String, String, String)> = sqlx::query_as(
        r#"SELECT pl."id", pl."name", pl."description", pl."active", pl."priceCents", pl."intervalDays", pl."casesPerInterval", c."id", c."name", s."title"
           FROM "SubscriptionPlan" pl JOIN "Case" c ON c."id" = pl."caseId" JOIN "Series" s ON s."id" = c."seriesId"
           WHERE pl."creatorId" = $1 ORDER BY pl."createdAt" ASC"#,
    )
    .bind(creator_id)
    .fetch_all(&p.pool)
    .await?;
    let ids: Vec<String> = plans.iter().map(|p| p.0.clone()).collect();
    let active: HashMap<String, i64> = sqlx::query_as::<_, (String, i64)>(
        r#"SELECT "planId", count(*) FROM "Subscription" WHERE "planId" = ANY($1) AND "status" = 'ACTIVE' GROUP BY "planId""#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .collect();
    // Per (plan, amount, invoice net): the creator's share is taken per payment, excluding VAT and PSP fees.
    let mut revenue: HashMap<String, Vec<(i64, Option<i64>, i64)>> = HashMap::new();
    for (plan_id, amount, net, n) in sqlx::query_as::<_, (String, i64, Option<i64>, i64)>(
        r#"SELECT s."planId", p."amountCents"::bigint, i."netCents"::bigint, count(*)
           FROM "Purchase" p JOIN "Subscription" s ON s."id" = p."subscriptionId" LEFT JOIN "Invoice" i ON i."purchaseId" = p."id"
           WHERE p."kind" = 'SUBSCRIPTION' AND p."status" = 'FULFILLED' AND s."planId" = ANY($1)
           GROUP BY 1, 2, 3"#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?
    {
        revenue.entry(plan_id).or_default().push((amount, net, n));
    }
    let share_cfg = ShareConfig::from_settings(&p.settings);
    Ok(plans
        .into_iter()
        .map(|(id, name, description, active_flag, price, interval, cases, case_id, case_name, series_title)| {
            let rows = revenue.get(&id).map(Vec::as_slice).unwrap_or_default();
            let gross: i64 = rows.iter().map(|(amount, _, n)| amount * n).sum();
            CreatorPlan {
                subscribers: active.get(&id).copied().unwrap_or(0),
                gross_cents: gross,
                creator_share_cents: creator_share_of_sales(rows, revenue_share_bps, &share_cfg),
                id,
                name,
                description,
                active: active_flag,
                price_cents: price,
                interval_days: interval,
                cases_per_interval: cases,
                case: PlanCase { id: case_id, name: case_name, series_title },
            }
        })
        .collect())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicPlanCase {
    pub slug: String,
    pub name: String,
    pub price_cents: i32,
    pub series_title: String,
    pub cover_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicPlan {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub price_cents: i32,
    pub interval_days: i32,
    pub cases_per_interval: i32,
    pub case: PublicPlanCase,
}

/// `listPublicPlans`: plans members can subscribe to right now (open, their drop on sale), cheapest first.
pub async fn list_public_plans(p: &Platform, creator_id: Option<&str>, case_id: Option<&str>) -> Result<Vec<PublicPlan>> {
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, Option<String>, i32, i32, i32, String, String, i32, String, String, Option<String>)> = sqlx::query_as(
        r#"SELECT pl."id", pl."name", pl."description", pl."priceCents", pl."intervalDays", pl."casesPerInterval",
                  c."slug", c."name", c."priceCents", s."title", s."slug", s."coverKey"
           FROM "SubscriptionPlan" pl JOIN "Case" c ON c."id" = pl."caseId" JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId"
           WHERE pl."active" = true AND c."active" = true AND s."status" = 'LIVE' AND cr."active" = true
             AND ($1::text IS NULL OR pl."creatorId" = $1) AND ($2::text IS NULL OR pl."caseId" = $2)
           ORDER BY pl."priceCents" ASC"#,
    )
    .bind(creator_id)
    .bind(case_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, name, description, price, interval, cases, slug, case_name, case_price, title, series_slug, cover)| PublicPlan {
            id,
            name,
            description,
            price_cents: price,
            interval_days: interval,
            cases_per_interval: cases,
            case: PublicPlanCase { slug, name: case_name, price_cents: case_price, series_title: title, cover_url: cover_url(&series_slug, cover.as_deref()) },
        })
        .collect())
}

/* ---------- Member side ---------- */

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ChargeableUser {
    age_verified_at: Option<NaiveDateTime>,
    withdrawal_waived_at: Option<NaiveDateTime>,
    self_excluded_until: Option<NaiveDateTime>,
    weekly_spend_limit_cents: Option<i32>,
    banned_at: Option<NaiveDateTime>,
    deleted_at: Option<NaiveDateTime>,
}

/// `lockChargeableUser`: locks the user (two simultaneous charges cannot exceed the limit together) and checks they may
/// be charged `amount_cents`. Nothing to charge (free plan): no withdrawal waiver or spending limit, but age verification
/// and self-exclusion still apply.
async fn lock_chargeable_user(conn: &mut PgConnection, p: &Platform, user_id: &str, amount_cents: i32) -> Result<()> {
    let now = p.now();
    apply_due_limit(&mut *conn, user_id, now).await?;
    let user: Option<ChargeableUser> = sqlx::query_as(
        r#"SELECT "ageVerifiedAt", "withdrawalWaivedAt", "selfExcludedUntil", "weeklySpendLimitCents", "bannedAt", "deletedAt"
           FROM "User" WHERE "id" = $1 FOR UPDATE"#,
    )
    .bind(user_id)
    .fetch_optional(&mut *conn)
    .await?;
    let user = match user {
        Some(u) if u.banned_at.is_none() && u.deleted_at.is_none() => u,
        _ => return Err(Error::app(ErrorCode::UNAUTHENTICATED)),
    };
    p.flags.assert_age_verified(user.age_verified_at).await?;
    assert_not_self_excluded(user.self_excluded_until, now)?;
    if amount_cents == 0 {
        return Ok(());
    }
    if user.withdrawal_waived_at.is_none() {
        return Err(Error::msg(
            ErrorCode::WITHDRAWAL_WAIVER_REQUIRED,
            "Confirm that you want immediate delivery and waive your right of withdrawal before your first purchase.",
        ));
    }
    if let Some(limit) = user.weekly_spend_limit_cents {
        if weekly_spend_cents(&mut *conn, user_id, now).await? + i64::from(amount_cents) > i64::from(limit) {
            return Err(Error::app(ErrorCode::SPEND_LIMIT_REACHED));
        }
    }
    Ok(())
}

/// A billing period of a subscription (a `Purchase` of kind SUBSCRIPTION), as `subscribe` returns it.
#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub struct Period {
    pub id: String,
    pub user_id: String,
    pub case_id: String,
    pub quantity: i32,
    pub amount_cents: i32,
    pub provider: String,
    pub status: String,
    pub kind: String,
    pub idempotency_key: String,
    pub created_at: NaiveDateTime,
    pub subscription_id: Option<String>,
}

impl Period {
    /// The purchase the economy's checkout takes.
    pub fn purchase(&self) -> Purchase {
        Purchase {
            id: self.id.clone(),
            user_id: self.user_id.clone(),
            case_id: self.case_id.clone(),
            quantity: self.quantity,
            amount_cents: self.amount_cents,
            provider: self.provider.clone(),
            status: self.status.clone(),
            kind: self.kind.clone(),
            idempotency_key: self.idempotency_key.clone(),
            created_at: self.created_at,
        }
    }
}

const PERIOD_COLUMNS: &str = r#"p."id", p."userId", p."caseId", p."quantity", p."amountCents", p."provider", p."status"::text AS "status",
    p."kind"::text AS "kind", p."idempotencyKey", p."createdAt", p."subscriptionId""#;

pub struct SubscribeInput<'a> {
    pub user_id: &'a str,
    pub plan_id: &'a str,
    pub idempotency_key: &'a str,
    pub provider: &'a str,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct PlanForSale {
    active: bool,
    case_id: String,
    price_cents: i32,
    interval_days: i32,
    cases_per_interval: i32,
    plan_creator_user_id: String,
    case_active: bool,
    series_status: String,
    case_creator_active: bool,
}

/// `subscribe`: records the first billing period (a pending purchase) to be paid with `checkout_subscription`. Idempotent
/// per key. Subscribing again after a subscription ended reuses it (credits left included).
pub async fn subscribe(p: &Platform, input: SubscribeInput<'_>) -> Result<Period> {
    check_key(input.idempotency_key)?;
    if let Some(previous) = find_period_by_key(p, input.user_id, input.idempotency_key, input.plan_id).await? {
        return Ok(previous);
    }
    match subscribe_tx(p, &input).await {
        Err(e) if e.is_unique_violation() => match find_period_by_key(p, input.user_id, input.idempotency_key, input.plan_id).await? {
            Some(again) => Ok(again),
            None => Err(e),
        },
        other => other,
    }
}

async fn subscribe_tx(p: &Platform, input: &SubscribeInput<'_>) -> Result<Period> {
    let (user_id, plan_id) = (input.user_id, input.plan_id);
    let mut tx = p.pool.begin().await?;
    let plan: Option<PlanForSale> = sqlx::query_as(
        r#"SELECT pl."active", pl."caseId", pl."priceCents", pl."intervalDays", pl."casesPerInterval", pc."userId" AS "planCreatorUserId",
                  c."active" AS "caseActive", s."status"::text AS "seriesStatus", sc."active" AS "caseCreatorActive"
           FROM "SubscriptionPlan" pl JOIN "Creator" pc ON pc."id" = pl."creatorId" JOIN "Case" c ON c."id" = pl."caseId"
           JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" sc ON sc."id" = s."creatorId" WHERE pl."id" = $1"#,
    )
    .bind(plan_id)
    .fetch_optional(&mut *tx)
    .await?;
    let plan = plan.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if !plan.active || !case_available(plan.case_active, &plan.series_status, plan.case_creator_active) {
        return Err(Error::msg(ErrorCode::PLAN_UNAVAILABLE, "This subscription is no longer offered."));
    }
    if plan.plan_creator_user_id == user_id {
        return Err(Error::msg(ErrorCode::OWN_CASE, "You can't subscribe to your own drops."));
    }
    lock_chargeable_user(&mut tx, p, user_id, plan.price_cents).await?;

    let existing: Option<String> = sqlx::query_scalar(r#"SELECT "status"::text FROM "Subscription" WHERE "userId" = $1 AND "planId" = $2"#)
        .bind(user_id)
        .bind(plan_id)
        .fetch_optional(&mut *tx)
        .await?;
    if existing.as_deref() == Some("ACTIVE") {
        return Err(Error::msg(ErrorCode::ALREADY_SUBSCRIBED, "You are already subscribed to this plan."));
    }
    let provider = if is_free_plan(f64::from(plan.price_cents)) { FREE_PLAN_PROVIDER } else { input.provider };
    charge_test_budget(&mut tx, &p.settings, user_id, provider, plan.price_cents).await?;
    let subscription_id: String = sqlx::query_scalar(
        r#"INSERT INTO "Subscription" ("id", "userId", "planId", "priceCents", "intervalDays", "casesPerInterval", "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT ("userId", "planId") DO UPDATE SET "priceCents" = EXCLUDED."priceCents", "intervalDays" = EXCLUDED."intervalDays",
             "casesPerInterval" = EXCLUDED."casesPerInterval", "status" = 'INCOMPLETE', "cancelAtPeriodEnd" = false
           RETURNING "id""#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(plan_id)
    .bind(plan.price_cents)
    .bind(plan.interval_days)
    .bind(plan.cases_per_interval)
    .bind(p.now())
    .fetch_one(&mut *tx)
    .await?;
    let period: Period = sqlx::query_as(&format!(
        r#"INSERT INTO "Purchase" AS p ("id", "userId", "caseId", "kind", "subscriptionId", "quantity", "amountCents", "provider", "idempotencyKey", "createdAt")
           VALUES ($1, $2, $3, 'SUBSCRIPTION', $4, $5, $6, $7, $8, $9) RETURNING {PERIOD_COLUMNS}"#
    ))
    .bind(new_id())
    .bind(user_id)
    .bind(&plan.case_id)
    .bind(&subscription_id)
    .bind(plan.cases_per_interval)
    .bind(plan.price_cents)
    .bind(provider)
    .bind(input.idempotency_key)
    .bind(p.now())
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(period)
}

async fn find_period_by_key(p: &Platform, user_id: &str, idempotency_key: &str, plan_id: &str) -> Result<Option<Period>> {
    let row: Option<(Option<String>, Period)> = sqlx::query_as::<_, PeriodWithPlan>(&format!(
        r#"SELECT s."planId", {PERIOD_COLUMNS} FROM "Purchase" p LEFT JOIN "Subscription" s ON s."id" = p."subscriptionId"
           WHERE p."userId" = $1 AND p."idempotencyKey" = $2"#
    ))
    .bind(user_id)
    .bind(idempotency_key)
    .fetch_optional(&p.pool)
    .await?
    .map(|r| (r.plan_id, r.period));
    match row {
        None => Ok(None),
        Some((sub_plan, period)) if period.kind != "SUBSCRIPTION" || sub_plan.as_deref() != Some(plan_id) => Err(Error::app(ErrorCode::IDEMPOTENCY_CONFLICT)),
        Some((_, period)) => Ok(Some(period)),
    }
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct PeriodWithPlan {
    plan_id: Option<String>,
    #[sqlx(flatten)]
    period: Period,
}

/// (status, plan active) of the member's own subscription, else `NOT_FOUND`.
async fn owned_subscription(p: &Platform, user_id: &str, subscription_id: &str) -> Result<(String, bool)> {
    let row: Option<(String, bool)> = sqlx::query_as(
        r#"SELECT s."status"::text, pl."active" FROM "Subscription" s JOIN "SubscriptionPlan" pl ON pl."id" = s."planId" WHERE s."id" = $1 AND s."userId" = $2"#,
    )
    .bind(subscription_id)
    .bind(user_id)
    .fetch_optional(&p.pool)
    .await?;
    row.ok_or(Error::app(ErrorCode::NOT_FOUND))
}

/// `cancelSubscription`: at the end of the current period (credited cases stay usable). A subscription never paid ends at once.
/// With the flag subscriptionCancellation, the member then gets the confirmation L.215-1-1 C. conso asks for (an email): when
/// it was received, the date it takes effect and its effects. Only the request that actually cancelled sends it; a failed
/// email is logged and never undoes the cancellation.
pub async fn cancel_subscription(p: &Platform, user_id: &str, subscription_id: &str) -> Result<()> {
    let (status, _) = owned_subscription(p, user_id, subscription_id).await?;
    let now = p.now();
    let effective_at: Option<NaiveDateTime> = if status == "ACTIVE" {
        sqlx::query_scalar::<_, Option<NaiveDateTime>>(
            r#"UPDATE "Subscription" SET "cancelAtPeriodEnd" = true WHERE "id" = $1 AND "status" = 'ACTIVE' AND NOT "cancelAtPeriodEnd" RETURNING "currentPeriodEnd""#,
        )
        .bind(subscription_id)
        .fetch_optional(&p.pool)
        .await?
        .map(|end| end.unwrap_or(now))
    } else if status == "INCOMPLETE" {
        let ended = sqlx::query(r#"UPDATE "Subscription" SET "status" = 'ENDED', "endedAt" = $2, "endReason" = 'CANCELED' WHERE "id" = $1 AND "status" = 'INCOMPLETE'"#)
            .bind(subscription_id)
            .bind(now)
            .execute(&p.pool)
            .await?;
        (ended.rows_affected() > 0).then_some(now)
    } else {
        None
    };
    let Some(effective_at) = effective_at else { return Ok(()) };
    if !p.flags.is_enabled(Flag::SubscriptionCancellation).await? {
        return Ok(());
    }
    if let Err(e) = notify_cancellation(p, subscription_id, now, effective_at, status == "INCOMPLETE").await {
        eprintln!("subscription cancellation mail failed {subscription_id} {e:?}");
    }
    Ok(())
}

/// The cancellation confirmation (flag subscriptionCancellation), in the member's language.
async fn notify_cancellation(p: &Platform, subscription_id: &str, received_at: NaiveDateTime, effective_at: NaiveDateTime, immediate: bool) -> Result<()> {
    let (credits, price_cents, email, locale, deleted, plan, creator): (i32, i32, String, String, bool, String, String) = sqlx::query_as(
        r#"SELECT s."credits", s."priceCents", u."email", u."locale", u."deletedAt" IS NOT NULL, pl."name", c."displayName"
           FROM "Subscription" s JOIN "User" u ON u."id" = s."userId" JOIN "SubscriptionPlan" pl ON pl."id" = s."planId"
           JOIN "Creator" c ON c."id" = pl."creatorId" WHERE s."id" = $1"#,
    )
    .bind(subscription_id)
    .fetch_one(&p.pool)
    .await?;
    if deleted {
        return Ok(());
    }
    let info = CancellationInfo {
        reference: subscription_id.to_string(), plan, creator, credits: credits.into(), free: price_cents == 0, received_at, effective_at, immediate,
    };
    mail::send_mail(p, subscription_cancelled(p, &email, &info, as_locale(Some(&locale)))).await
}

/// `resumeSubscription`: undoes a cancellation before the period ends.
pub async fn resume_subscription(p: &Platform, user_id: &str, subscription_id: &str) -> Result<()> {
    let (status, plan_active) = owned_subscription(p, user_id, subscription_id).await?;
    if status != "ACTIVE" {
        return Err(Error::msg(ErrorCode::PLAN_UNAVAILABLE, "This subscription has ended: subscribe again from the creator's page."));
    }
    if !plan_active {
        return Err(Error::msg(ErrorCode::PLAN_UNAVAILABLE, "This subscription is no longer offered."));
    }
    sqlx::query(r#"UPDATE "Subscription" SET "cancelAtPeriodEnd" = false WHERE "id" = $1"#).bind(subscription_id).execute(&p.pool).await?;
    Ok(())
}

/// An opening from credits: the draws, and the credits left.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OpenResult {
    #[serde(flatten)]
    pub result: FulfillResult,
    pub credits: i32,
}

/// `openFromSubscription`: opens `quantity` cases credited by a subscription. Idempotent per key.
/// Lock order: Subscription → Purchase → …
pub async fn open_from_subscription(p: &Platform, user_id: &str, subscription_id: &str, quantity: i64, idempotency_key: &str) -> Result<OpenResult> {
    check_quantity(quantity)?;
    check_key(idempotency_key)?;
    if let Some(previous) = replay_opening(p, user_id, subscription_id, idempotency_key).await? {
        return Ok(previous);
    }
    assert_client_seed_bound(&mut *p.pool.acquire().await?, user_id).await?;
    match open_tx(p, user_id, subscription_id, quantity as i32, idempotency_key).await {
        Err(e) if e.is_unique_violation() => match replay_opening(p, user_id, subscription_id, idempotency_key).await? {
            Some(again) => Ok(again),
            None => Err(e),
        },
        other => other,
    }
}

async fn open_tx(p: &Platform, user_id: &str, subscription_id: &str, quantity: i32, idempotency_key: &str) -> Result<OpenResult> {
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let sub: Option<(i32, String)> = sqlx::query_as(r#"SELECT "credits", "planId" FROM "Subscription" WHERE "id" = $1 AND "userId" = $2 FOR UPDATE"#)
        .bind(subscription_id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;
    let (credits, plan_id) = sub.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let user: Option<(Option<NaiveDateTime>, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "ageVerifiedAt", "selfExcludedUntil" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&mut *tx).await?;
    let (age, excluded) = user.ok_or(Error::app(ErrorCode::UNAUTHENTICATED))?;
    p.flags.assert_age_verified(age).await?;
    assert_not_self_excluded(excluded, now)?;
    if credits < quantity {
        return Err(Error::msg(ErrorCode::NO_CREDITS, "Not enough cases left on this subscription."));
    }
    let (case_id, case_active, status, creator_active): (String, bool, String, bool) = sqlx::query_as(
        r#"SELECT c."id", c."active", s."status"::text, cr."active" FROM "SubscriptionPlan" pl JOIN "Case" c ON c."id" = pl."caseId"
           JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId" WHERE pl."id" = $1"#,
    )
    .bind(&plan_id)
    .fetch_one(&mut *tx)
    .await?;
    if !case_available(case_active, &status, creator_active) {
        return Err(Error::app(ErrorCode::CASE_UNAVAILABLE));
    }
    sqlx::query(r#"UPDATE "Subscription" SET "credits" = "credits" - $2 WHERE "id" = $1"#).bind(subscription_id).bind(quantity).execute(&mut *tx).await?;
    let purchase_id = new_id();
    sqlx::query(
        r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "subscriptionId", "quantity", "amountCents", "provider", "idempotencyKey", "status", "paidAt", "createdAt")
           VALUES ($1, $2, $3, $4, $5, 0, $6, $7, 'PAID', $8, $8)"#,
    )
    .bind(&purchase_id)
    .bind(user_id)
    .bind(&case_id)
    .bind(subscription_id)
    .bind(quantity)
    .bind(SUBSCRIPTION_PROVIDER)
    .bind(idempotency_key)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    let result = fulfill_in_tx(&mut tx, p, &purchase_id).await?;
    tx.commit().await?;
    Ok(OpenResult { result, credits: credits - quantity })
}

async fn replay_opening(p: &Platform, user_id: &str, subscription_id: &str, idempotency_key: &str) -> Result<Option<OpenResult>> {
    let row: Option<(String, String, Option<String>)> =
        sqlx::query_as(r#"SELECT "id", "provider", "subscriptionId" FROM "Purchase" WHERE "userId" = $1 AND "idempotencyKey" = $2"#)
            .bind(user_id)
            .bind(idempotency_key)
            .fetch_optional(&p.pool)
            .await?;
    let Some((id, provider, sub)) = row else { return Ok(None) };
    if provider != SUBSCRIPTION_PROVIDER || sub.as_deref() != Some(subscription_id) {
        return Err(Error::app(ErrorCode::IDEMPOTENCY_CONFLICT));
    }
    let mut tx = p.pool.begin().await?;
    let result = fulfill_in_tx(&mut tx, p, &id).await?;
    tx.commit().await?;
    let credits: i32 = sqlx::query_scalar(r#"SELECT "credits" FROM "Subscription" WHERE "id" = $1"#).bind(subscription_id).fetch_one(&p.pool).await?;
    Ok(Some(OpenResult { result, credits }))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MyPlan {
    pub id: String,
    pub name: String,
    pub offered: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyCreator {
    pub handle: String,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyCase {
    pub slug: String,
    pub name: String,
    pub available: bool,
    pub series_title: String,
    pub cover_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MySubscription {
    pub id: String,
    pub status: String,
    pub cancel_at_period_end: bool,
    pub credits: i32,
    pub price_cents: i32,
    pub interval_days: i32,
    pub cases_per_interval: i32,
    #[serde(with = "iso::option")]
    pub current_period_end: Option<NaiveDateTime>,
    #[serde(with = "iso::option")]
    pub ended_at: Option<NaiveDateTime>,
    pub end_reason: Option<String>,
    pub plan: MyPlan,
    pub creator: MyCreator,
    pub case: MyCase,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct MySubscriptionRow {
    id: String,
    status: String,
    cancel_at_period_end: bool,
    credits: i32,
    price_cents: i32,
    interval_days: i32,
    cases_per_interval: i32,
    current_period_end: Option<NaiveDateTime>,
    ended_at: Option<NaiveDateTime>,
    end_reason: Option<String>,
    plan_id: String,
    plan_name: String,
    plan_active: bool,
    handle: String,
    display_name: String,
    case_slug: String,
    case_name: String,
    case_active: bool,
    series_status: String,
    case_creator_active: bool,
    series_title: String,
    series_slug: String,
    cover_key: Option<String>,
}

/// `listMySubscriptions`: the member's subscriptions (renewing the due ones first): active, with cases left, or ended
/// in the last 30 days. Newest first.
pub async fn list_my_subscriptions(p: &AppState, user_id: &str) -> Result<Vec<MySubscription>> {
    renew_due_subscriptions(p, Some(user_id)).await?;
    let rows: Vec<MySubscriptionRow> = sqlx::query_as(
        r#"SELECT s."id", s."status"::text AS "status", s."cancelAtPeriodEnd", s."credits", s."priceCents", s."intervalDays", s."casesPerInterval",
                  s."currentPeriodEnd", s."endedAt", s."endReason", pl."id" AS "planId", pl."name" AS "planName", pl."active" AS "planActive",
                  pc."handle", pc."displayName", c."slug" AS "caseSlug", c."name" AS "caseName", c."active" AS "caseActive",
                  se."status"::text AS "seriesStatus", sc."active" AS "caseCreatorActive", se."title" AS "seriesTitle", se."slug" AS "seriesSlug", se."coverKey"
           FROM "Subscription" s JOIN "SubscriptionPlan" pl ON pl."id" = s."planId" JOIN "Creator" pc ON pc."id" = pl."creatorId"
           JOIN "Case" c ON c."id" = pl."caseId" JOIN "Series" se ON se."id" = c."seriesId" JOIN "Creator" sc ON sc."id" = se."creatorId"
           WHERE s."userId" = $1 AND (s."status" = 'ACTIVE' OR s."credits" > 0 OR (s."status" = 'ENDED' AND s."endedAt" >= $2))
           ORDER BY s."createdAt" DESC"#,
    )
    .bind(user_id)
    .bind(p.now() - chrono::Duration::milliseconds(30 * DAY_MS))
    .fetch_all(&p.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| MySubscription {
            plan: MyPlan { id: r.plan_id, name: r.plan_name, offered: r.plan_active },
            creator: MyCreator { handle: r.handle, display_name: r.display_name },
            case: MyCase {
                available: case_available(r.case_active, &r.series_status, r.case_creator_active),
                slug: r.case_slug,
                name: r.case_name,
                series_title: r.series_title,
                cover_url: cover_url(&r.series_slug, r.cover_key.as_deref()),
            },
            id: r.id,
            status: r.status,
            cancel_at_period_end: r.cancel_at_period_end,
            credits: r.credits,
            price_cents: r.price_cents,
            interval_days: r.interval_days,
            cases_per_interval: r.cases_per_interval,
            current_period_end: r.current_period_end,
            ended_at: r.ended_at,
            end_reason: r.end_reason,
        })
        .collect())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionCredits {
    pub id: String,
    pub credits: i32,
    pub plan_name: String,
}

/// `subscriptionCreditsFor`: the member's subscriptions that can open this case (for the case page).
pub async fn subscription_credits_for(p: &Platform, user_id: &str, case_id: &str) -> Result<Vec<SubscriptionCredits>> {
    let rows: Vec<(String, i32, String)> = sqlx::query_as(
        r#"SELECT s."id", s."credits", pl."name" FROM "Subscription" s JOIN "SubscriptionPlan" pl ON pl."id" = s."planId"
           WHERE s."userId" = $1 AND s."credits" > 0 AND pl."caseId" = $2"#,
    )
    .bind(user_id)
    .bind(case_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(rows.into_iter().map(|(id, credits, plan_name)| SubscriptionCredits { id, credits, plan_name }).collect())
}

/* ---------- Renewals ---------- */

/// `endReasonOf`: why a renewal could not be charged, from the error that blocked it.
pub fn end_reason_of(e: &Error) -> &'static str {
    match e.code() {
        Some(ErrorCode::SELF_EXCLUDED) => "SELF_EXCLUDED",
        Some(ErrorCode::SPEND_LIMIT_REACHED) => "SPEND_LIMIT_REACHED",
        Some(ErrorCode::PLAN_UNAVAILABLE) => "PLAN_WITHDRAWN",
        Some(ErrorCode::CASE_UNAVAILABLE) => "CASE_UNAVAILABLE",
        Some(ErrorCode::UNAUTHENTICATED | ErrorCode::AGE_NOT_VERIFIED | ErrorCode::WITHDRAWAL_WAIVER_REQUIRED) => "ACCOUNT_CLOSED",
        _ => "PAYMENT_FAILED",
    }
}

async fn end_subscription(conn: &mut PgConnection, now: NaiveDateTime, id: &str, reason: &str) -> Result<()> {
    sqlx::query(r#"UPDATE "Subscription" SET "status" = 'ENDED', "endedAt" = $2, "endReason" = $3, "cancelAtPeriodEnd" = false WHERE "id" = $1"#)
        .bind(id)
        .bind(now)
        .bind(reason)
        .execute(conn)
        .await?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct RenewalSweep {
    pub renewed: usize,
    pub ended: usize,
}

/// `renewDueSubscriptions`: bills the next period of every active subscription whose period is over, or ends it. Safe to
/// run from several places at once (each period has a deterministic idempotency key). Runs periodically (the jobs
/// runner) and when a member lists their subscriptions. At most 500 per sweep.
pub async fn renew_due_subscriptions(p: &AppState, user_id: Option<&str>) -> Result<RenewalSweep> {
    let due: Vec<String> = sqlx::query_scalar(
        r#"SELECT "id" FROM "Subscription" WHERE "status" = 'ACTIVE' AND "currentPeriodEnd" <= $1 AND ($2::text IS NULL OR "userId" = $2) ORDER BY "id" ASC LIMIT 500"#,
    )
    .bind(p.now())
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    let mut sweep = RenewalSweep { renewed: 0, ended: 0 };
    for id in due {
        match renew_one(p, &id).await {
            Ok(true) => sweep.renewed += 1,
            Ok(false) => sweep.ended += 1,
            Err(e) => eprintln!("subscription renewal failed {id} {e:?}"),
        }
    }
    Ok(sweep)
}

/// Two renewals of the same subscription at once can collide in the database: run it again, it is idempotent.
async fn retry_on_write_conflict<T, F, Fut>(mut f: F) -> Result<T>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T>>,
{
    let mut attempt = 1;
    loop {
        match f().await {
            Err(e) if attempt < 3 && is_write_conflict(&e) => attempt += 1,
            other => return other,
        }
    }
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct DueSubscription {
    id: String,
    status: String,
    current_period_end: Option<NaiveDateTime>,
    cancel_at_period_end: bool,
    price_cents: i32,
    cases_per_interval: i32,
    plan_active: bool,
    case_id: String,
    case_active: bool,
    series_status: String,
    creator_active: bool,
}

/// One renewal attempt in a transaction: the period's purchase, or `None` when there is nothing to bill.
async fn renew_tx(p: &AppState, subscription_id: &str, user_id: &str) -> Result<Option<Period>> {
    let mut tx = p.pool.begin().await?;
    // Lock order: User → Subscription (the user lock is taken by lock_chargeable_user for the spending limit).
    let sub: DueSubscription = sqlx::query_as(
        r#"SELECT s."id", s."status"::text AS "status", s."currentPeriodEnd", s."cancelAtPeriodEnd", s."priceCents", s."casesPerInterval",
                  pl."active" AS "planActive", c."id" AS "caseId", c."active" AS "caseActive", se."status"::text AS "seriesStatus", cr."active" AS "creatorActive"
           FROM "Subscription" s JOIN "SubscriptionPlan" pl ON pl."id" = s."planId" JOIN "Case" c ON c."id" = pl."caseId"
           JOIN "Series" se ON se."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = se."creatorId" WHERE s."id" = $1"#,
    )
    .bind(subscription_id)
    .fetch_one(&mut *tx)
    .await?;
    let now = p.now();
    let Some(period_end) = sub.current_period_end.filter(|end| sub.status == "ACTIVE" && *end <= now) else { return Ok(None) };
    if sub.cancel_at_period_end {
        end_subscription(&mut tx, now, &sub.id, "CANCELED").await?;
        tx.commit().await?;
        return Ok(None);
    }
    if !sub.plan_active {
        return Err(Error::app(ErrorCode::PLAN_UNAVAILABLE));
    }
    if !case_available(sub.case_active, &sub.series_status, sub.creator_active) {
        return Err(Error::app(ErrorCode::CASE_UNAVAILABLE));
    }
    lock_chargeable_user(&mut tx, p, user_id, sub.price_cents).await?;
    // One key per period. Once we hold the user lock, a renewal of this period that started first has committed its
    // billing period: stop here instead of locking the subscription it is crediting.
    let idempotency_key = format!("renew-{}-{}", sub.id, platform::time::millis(&period_end));
    let exists: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Purchase" WHERE "userId" = $1 AND "idempotencyKey" = $2"#)
        .bind(user_id)
        .bind(&idempotency_key)
        .fetch_optional(&mut *tx)
        .await?;
    if exists.is_some() {
        tx.commit().await?;
        return Ok(None);
    }
    sqlx::query(r#"SELECT 1 FROM "Subscription" WHERE "id" = $1 FOR UPDATE"#).bind(&sub.id).execute(&mut *tx).await?;
    let provider = if is_free_plan(f64::from(sub.price_cents)) { FREE_PLAN_PROVIDER } else { economy::payments::payment_provider_name(&p.settings)? };
    // TEST_BUDGET=1: a renewal the play budget can't cover ends the subscription (PAYMENT_FAILED).
    charge_test_budget(&mut tx, &p.settings, user_id, provider, sub.price_cents).await?;
    let period: Period = sqlx::query_as(&format!(
        r#"INSERT INTO "Purchase" AS p ("id", "userId", "caseId", "kind", "subscriptionId", "quantity", "amountCents", "provider", "idempotencyKey", "createdAt")
           VALUES ($1, $2, $3, 'SUBSCRIPTION', $4, $5, $6, $7, $8, $9) RETURNING {PERIOD_COLUMNS}"#
    ))
    .bind(new_id())
    .bind(user_id)
    .bind(&sub.case_id)
    .bind(&sub.id)
    .bind(sub.cases_per_interval)
    .bind(sub.price_cents)
    .bind(provider)
    .bind(&idempotency_key)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(period))
}

/// `renewOne`: true when the subscription was renewed, false when it ended (or someone else already handled it).
async fn renew_one(p: &AppState, subscription_id: &str) -> Result<bool> {
    let user_id: String = sqlx::query_scalar(r#"SELECT "userId" FROM "Subscription" WHERE "id" = $1"#).bind(subscription_id).fetch_one(&p.pool).await?;
    let period = match retry_on_write_conflict(|| renew_tx(p, subscription_id, &user_id)).await {
        Ok(period) => period,
        // Another renewal of the same period got there first, or kept colliding: leave it to that one or the next sweep.
        Err(e) if is_write_conflict(&e) || e.is_unique_violation() => return Ok(false),
        Err(e) => {
            end_subscription(&mut *p.pool.acquire().await?, p.now(), subscription_id, end_reason_of(&e)).await?;
            return Ok(false);
        }
    };
    let Some(period) = period else { return Ok(false) };
    let economy = Economy::new(p.clone());
    let purchase = period.purchase();
    match retry_on_write_conflict(|| economy.checkout_subscription(&purchase)).await {
        Ok(_) => Ok(true),
        Err(e) => {
            eprintln!("subscription renewal payment failed {subscription_id} {e:?}");
            sqlx::query(r#"UPDATE "Purchase" SET "status" = 'FAILED' WHERE "id" = $1"#).bind(&period.id).execute(&p.pool).await?;
            end_subscription(&mut *p.pool.acquire().await?, p.now(), subscription_id, "PAYMENT_FAILED").await?;
            Ok(false)
        }
    }
}
