//! # Feature: paying a subscription's billing period
//!
//! A subscription is billed per period (a purchase of kind SUBSCRIPTION). Once the period is paid, the subscription
//! becomes ACTIVE, moves to its next period and is credited with the period's cases (opened later). A renewal follows on
//! from the previous period; the first period, a subscription that had ended, or a renewal late by more than a whole
//! period (missed periods are never billed afterwards) starts now. Confirming is idempotent: a replayed webhook
//! credits nothing more. A free plan's period has nothing to pay and is confirmed at once, whatever payment provider is
//! configured, and gets no invoice, receipt or spending; a paid one is a sale (invoice, receipt, weekly spending).
//!
//! ## What is tested
//! `confirm_subscription_payment`, `credit_subscription_in_tx` (src/purchases.rs) and `checkout_subscription`
//! (src/payments.rs): the payment parts of `src/server/subscriptions.test.ts` (crediting, renewal periods, replay, free
//! plans), then every branch.
//!
//! ## How
//! Plans, subscriptions and period purchases written in SQL (subscribing and renewing are the engagement service's);
//! the clock is frozen (`p.clock`) to compare period dates exactly.

mod common;

use chrono::Duration;
use common::{code, setup, setup_with, Ctx};
use economy::payments::SubscriptionCheckout;
use economy::purchases::Purchase;
use economy::{ErrorCode, Settings};

struct Sub {
    id: String,
}

/// A plan (price, days, cases per period) and a subscription to it, in the given status and period end.
async fn subscription(ctx: &Ctx, price: i32, days: i32, cases: i32, status: &str, period_end: Option<&str>) -> Sub {
    let (user, creator, case) = (&ctx.user, &ctx.demo.creator_id, &ctx.demo.case_id);
    let n = ctx.count("SubscriptionPlan", "").await;
    ctx.exec(&format!(
        r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "priceCents", "intervalDays", "casesPerInterval")
           VALUES ('plan{n}', '{creator}', '{case}', 'Weekly fan', {price}, {days}, {cases})"#
    ))
    .await;
    let end = period_end.map(|e| format!("'{e}'::timestamp")).unwrap_or_else(|| "NULL".into());
    ctx.exec(&format!(
        r#"INSERT INTO "Subscription" ("id", "userId", "planId", "status", "priceCents", "intervalDays", "casesPerInterval", "currentPeriodEnd")
           VALUES ('sub{n}', '{user}', 'plan{n}', '{status}', {price}, {days}, {cases}, {end})"#
    ))
    .await;
    Sub { id: format!("sub{n}") }
}

/// A period purchase of the subscription (PENDING, provider and amount given).
async fn period(ctx: &Ctx, sub: &Sub, provider: &str, amount: i32, cases: i32) -> Purchase {
    let id = format!("period-{}", common::key());
    ctx.exec(&format!(
        r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "kind", "status", "subscriptionId", "createdAt")
           VALUES ('{id}', '{}', '{}', {cases}, {amount}, '{provider}', '{id}', 'SUBSCRIPTION', 'PENDING', '{}', now())"#,
        ctx.user, ctx.demo.case_id, sub.id
    ))
    .await;
    sqlx::query_as(&format!(r#"SELECT {} FROM "Purchase" p WHERE p."id" = $1"#, economy_purchase_columns()))
        .bind(&id)
        .fetch_one(ctx.pool())
        .await
        .unwrap()
}

fn economy_purchase_columns() -> &'static str {
    r#"p."id", p."userId", p."caseId", p."quantity", p."amountCents", p."provider", p."status"::text AS "status", p."kind"::text AS "kind", p."idempotencyKey", p."createdAt""#
}

#[derive(sqlx::FromRow, Debug)]
#[sqlx(rename_all = "camelCase")]
struct SubRow {
    status: String,
    credits: i32,
    current_period_start: Option<chrono::NaiveDateTime>,
    current_period_end: Option<chrono::NaiveDateTime>,
    ended_at: Option<chrono::NaiveDateTime>,
    end_reason: Option<String>,
}

async fn read(ctx: &Ctx, sub: &Sub) -> SubRow {
    sqlx::query_as(r#"SELECT "status"::text AS "status", "credits", "currentPeriodStart", "currentPeriodEnd", "endedAt", "endReason" FROM "Subscription" WHERE "id" = $1"#)
        .bind(&sub.id)
        .fetch_one(ctx.pool())
        .await
        .unwrap()
}

fn freeze(ctx: &Ctx) -> chrono::NaiveDateTime {
    let now = platform::time::now_ms();
    ctx.eco.platform().clock.set(now);
    now
}

/* ---------- Ported from subscriptions.test.ts ---------- */

/// The first period (4.99 € for 2 cases a week) is charged: the subscription is ACTIVE with 2 credits and a 7-day period
/// starting now; the period is FULFILLED; it is a sale (invoice naming the plan, receipt, 4.99 € of weekly spending);
/// nothing is drawn yet.
#[tokio::test]
async fn charges_the_first_period_activates_the_subscription_and_credits_its_cases() {
    let ctx = setup().await;
    let now = freeze(&ctx);
    let sub = subscription(&ctx, 499, 7, 2, "INCOMPLETE", None).await;
    let charge = period(&ctx, &sub, "mock", 499, 2).await;
    assert_eq!(ctx.eco.checkout_subscription(&charge).await.unwrap(), SubscriptionCheckout::Paid);
    let s = read(&ctx, &sub).await;
    assert_eq!((s.status.as_str(), s.credits), ("ACTIVE", 2));
    assert_eq!((s.current_period_start, s.current_period_end), (Some(now), Some(now + Duration::days(7))));
    let (status, amount, quantity): (String, i32, i32) =
        sqlx::query_as(r#"SELECT "status"::text, "amountCents", "quantity" FROM "Purchase" WHERE "id" = $1"#).bind(&charge.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((status.as_str(), amount, quantity), ("FULFILLED", 499, 2));
    let description: String = sqlx::query_scalar(r#"SELECT "description" FROM "Invoice" WHERE "purchaseId" = $1"#).bind(&charge.id).fetch_one(ctx.pool()).await.unwrap();
    assert!(description.contains("Weekly fan"));
    assert_eq!(ctx.eco.weekly_spend_cents(&ctx.user).await.unwrap(), 499);
    assert_eq!(ctx.count("Opening", "").await, 0);
    assert_eq!(ctx.eco.platform().mailer.sent().iter().filter(|m| m.subject.contains("OC-")).count(), 1);
}

/// Checking out the same period twice (replayed webhook) credits nothing more: still 2 credits, one receipt.
#[tokio::test]
async fn a_replayed_payment_credits_nothing_more() {
    let ctx = setup().await;
    let sub = subscription(&ctx, 499, 7, 2, "INCOMPLETE", None).await;
    let charge = period(&ctx, &sub, "mock", 499, 2).await;
    ctx.eco.checkout_subscription(&charge).await.unwrap();
    ctx.eco.checkout_subscription(&charge).await.unwrap();
    assert!(!ctx.eco.confirm_subscription_payment(&charge.id, "again").await.unwrap());
    assert_eq!(read(&ctx, &sub).await.credits, 2);
    assert_eq!(ctx.eco.platform().mailer.sent().iter().filter(|m| m.subject.contains("OC-")).count(), 1);
}

/// A renewal of an ACTIVE subscription whose period just ended starts exactly where the previous one ended, and the
/// credits accumulate (2 + 2).
#[tokio::test]
async fn a_renewal_follows_on_from_the_previous_period_and_accumulates_credits() {
    let ctx = setup().await;
    let now = freeze(&ctx);
    let end = now - Duration::seconds(1);
    let sub = subscription(&ctx, 499, 7, 2, "ACTIVE", Some(&end.to_string())).await;
    ctx.exec(&format!(r#"UPDATE "Subscription" SET "credits" = 2 WHERE "id" = '{}'"#, sub.id)).await;
    ctx.eco.checkout_subscription(&period(&ctx, &sub, "mock", 499, 2).await).await.unwrap();
    let s = read(&ctx, &sub).await;
    assert_eq!((s.credits, s.current_period_start, s.current_period_end), (4, Some(end), Some(end + Duration::days(7))));
    assert_eq!(ctx.count("Invoice", "").await, 1);
}

/// After a long outage (a daily plan whose period ended 5 days ago), the missed periods are not billed: the new period
/// starts now.
#[tokio::test]
async fn missed_periods_are_not_billed_the_new_period_starts_now() {
    let ctx = setup().await;
    let now = freeze(&ctx);
    let sub = subscription(&ctx, 499, 1, 2, "ACTIVE", Some(&(now - Duration::days(5)).to_string())).await;
    ctx.eco.checkout_subscription(&period(&ctx, &sub, "mock", 499, 2).await).await.unwrap();
    let s = read(&ctx, &sub).await;
    assert_eq!((s.current_period_start, s.current_period_end), (Some(now), Some(now + Duration::days(1))));
}

/// A free plan's period (provider "free", 0 €) is confirmed at once even with TEST_BUDGET=1 and no budget at all: the
/// subscription is ACTIVE with its credit, the period FULFILLED at 0 €, no invoice, no email, no spending.
#[tokio::test]
async fn free_plans_credit_their_cases_without_payment_invoice_or_spending() {
    let ctx = setup_with(Settings::development().with("TEST_BUDGET", "1")).await;
    let sub = subscription(&ctx, 0, 7, 1, "INCOMPLETE", None).await;
    let charge = period(&ctx, &sub, "free", 0, 1).await;
    assert_eq!(ctx.eco.checkout_subscription(&charge).await.unwrap(), SubscriptionCheckout::Paid);
    let s = read(&ctx, &sub).await;
    assert_eq!((s.status.as_str(), s.credits), ("ACTIVE", 1));
    let (status, provider_ref): (String, Option<String>) =
        sqlx::query_as(r#"SELECT "status"::text, "providerRef" FROM "Purchase" WHERE "id" = $1"#).bind(&charge.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((status, provider_ref), ("FULFILLED".to_string(), Some(format!("free_{}", charge.id))));
    assert_eq!(ctx.count("Invoice", "").await, 0);
    assert!(ctx.eco.platform().mailer.sent().is_empty());
    assert_eq!(ctx.eco.weekly_spend_cents(&ctx.user).await.unwrap(), 0);
}

/* ---------- Every branch ---------- */

/// A free plan is confirmed even when no payment provider is configured at all.
#[tokio::test]
async fn free_plans_need_no_payment_provider() {
    let ctx = setup_with(Settings::development().without("PAYMENT_PROVIDER")).await;
    let sub = subscription(&ctx, 0, 7, 1, "INCOMPLETE", None).await;
    assert_eq!(ctx.eco.checkout_subscription(&period(&ctx, &sub, "free", 0, 1).await).await.unwrap(), SubscriptionCheckout::Paid);
}

/// A paid period without a usable provider: PAYMENT_PROVIDER_UNAVAILABLE (with "No payment provider configured" when
/// mock is refused, as in production without play money; without message for another provider), nothing credited.
#[tokio::test]
async fn a_paid_period_needs_a_payment_provider() {
    let ctx = setup_with(Settings::development().with("NODE_ENV", "production").with("SEED_MASTER_KEY", &"1".repeat(64))).await;
    let sub = subscription(&ctx, 499, 7, 2, "INCOMPLETE", None).await;
    let err = ctx.eco.checkout_subscription(&period(&ctx, &sub, "mock", 499, 2).await).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::PAYMENT_PROVIDER_UNAVAILABLE), "No payment provider configured".to_string()));
    let err = ctx.eco.checkout_subscription(&period(&ctx, &sub, "ccbill", 499, 2).await).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::PAYMENT_PROVIDER_UNAVAILABLE), "PAYMENT_PROVIDER_UNAVAILABLE".to_string()));
    assert_eq!(read(&ctx, &sub).await.credits, 0);
}

/// A subscription that had ENDED and is paid again starts now and forgets why it ended.
#[tokio::test]
async fn an_ended_subscription_starts_again_now() {
    let ctx = setup().await;
    let now = freeze(&ctx);
    let sub = subscription(&ctx, 499, 7, 2, "ENDED", Some(&(now + Duration::days(3)).to_string())).await;
    ctx.exec(&format!(r#"UPDATE "Subscription" SET "endedAt" = now(), "endReason" = 'CANCELLED' WHERE "id" = '{}'"#, sub.id)).await;
    ctx.eco.checkout_subscription(&period(&ctx, &sub, "mock", 499, 2).await).await.unwrap();
    let s = read(&ctx, &sub).await;
    assert_eq!((s.status.as_str(), s.current_period_start, s.ended_at, s.end_reason), ("ACTIVE", Some(now), None, None));
}

/// Exactly one whole period late (end + interval = now): the new period starts now; a little less late: it follows on.
#[tokio::test]
async fn the_late_renewal_boundary() {
    let ctx = setup().await;
    let now = freeze(&ctx);
    let late = subscription(&ctx, 499, 1, 2, "ACTIVE", Some(&(now - Duration::days(1)).to_string())).await;
    ctx.eco.checkout_subscription(&period(&ctx, &late, "mock", 499, 2).await).await.unwrap();
    assert_eq!(read(&ctx, &late).await.current_period_start, Some(now));
    let end = now - Duration::days(1) + Duration::milliseconds(1);
    let on_time = subscription(&ctx, 499, 1, 2, "ACTIVE", Some(&end.to_string())).await;
    ctx.exec(r#"DELETE FROM "RateLimitHit""#).await;
    ctx.eco.checkout_subscription(&period(&ctx, &on_time, "mock", 499, 2).await).await.unwrap();
    assert_eq!(read(&ctx, &on_time).await.current_period_start, Some(end));
}

/// A purchase of cases, an unknown purchase: NOT_FOUND; a FAILED period: PURCHASE_NOT_PAID "Purchase is FAILED"; an
/// already PAID (not yet credited) period is credited without touching its payment.
#[tokio::test]
async fn only_a_payable_subscription_period_is_confirmed() {
    let ctx = setup().await;
    let k = common::key();
    let cases = ctx.eco.create_purchase(ctx.purchase(1, &k)).await.unwrap();
    assert_eq!(code(ctx.eco.confirm_subscription_payment(&cases.id, "x").await), ErrorCode::NOT_FOUND);
    assert_eq!(code(ctx.eco.confirm_subscription_payment("nope", "x").await), ErrorCode::NOT_FOUND);
    let sub = subscription(&ctx, 499, 7, 2, "INCOMPLETE", None).await;
    let failed = period(&ctx, &sub, "mock", 499, 2).await;
    ctx.exec(&format!(r#"UPDATE "Purchase" SET "status" = 'FAILED' WHERE "id" = '{}'"#, failed.id)).await;
    let err = ctx.eco.confirm_subscription_payment(&failed.id, "x").await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::PURCHASE_NOT_PAID), "Purchase is FAILED".to_string()));
    let paid = period(&ctx, &sub, "mock", 499, 2).await;
    ctx.exec(&format!(r#"UPDATE "Purchase" SET "status" = 'PAID', "providerRef" = 'first' WHERE "id" = '{}'"#, paid.id)).await;
    assert!(ctx.eco.confirm_subscription_payment(&paid.id, "second").await.unwrap());
    let provider_ref: Option<String> = sqlx::query_scalar(r#"SELECT "providerRef" FROM "Purchase" WHERE "id" = $1"#).bind(&paid.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(provider_ref.as_deref(), Some("first"));
    assert_eq!(read(&ctx, &sub).await.credits, 2);
}

/// Two simultaneous confirmations of a period: credited once, and only one of them says it credited.
#[tokio::test]
async fn simultaneous_confirmations_credit_once() {
    let ctx = setup().await;
    let sub = subscription(&ctx, 499, 7, 2, "INCOMPLETE", None).await;
    let charge = period(&ctx, &sub, "mock", 499, 2).await;
    let (a, b) = tokio::join!(ctx.eco.confirm_subscription_payment(&charge.id, "a"), ctx.eco.confirm_subscription_payment(&charge.id, "b"));
    assert_eq!([a.unwrap(), b.unwrap()].iter().filter(|x| **x).count(), 1);
    assert_eq!(read(&ctx, &sub).await.credits, 2);
}
