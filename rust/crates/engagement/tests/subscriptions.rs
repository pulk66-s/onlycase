//! # Feature: creator subscriptions
//!
//! A creator offers plans on their drops ("every 7 days, 2 openings for 4.99 €", or free). Subscribing records a billing
//! period (a sale: spending limit, invoice) that credits the subscription with cases once paid; the subscriber opens them
//! whenever they like, as normal fair draws that are not sales. Renewals bill the next period once (deterministic key),
//! following on from the previous one, never billing missed periods, and end the subscription instead of charging when
//! it was cancelled or something forbids it (spending limit, self-exclusion, plan withdrawn, drop off sale, closed account,
//! payment impossible). A plan can be edited without changing the terms of current subscribers, withdrawn, and deleted
//! only without subscribers.
//!
//! ## What is tested
//! `subscriptions::*` (src/subscriptions.rs), with the payment side of the economy (`checkout_subscription`).
//! Port of every test of `src/server/subscriptions.test.ts`, plus every branch of the TS.
//!
//! ## How
//! The demo collection (`common::setup`) and its creator; plans created through the service; periods moved into the past
//! in SQL to make them due; concurrent sweeps with `tokio::join!`.

mod common;

use common::{code, key, setup, setup_with, Ctx};
use economy::purchases::weekly_spend_cents;
use engagement::subscriptions::*;
use platform::{Error, ErrorCode, Settings};

fn plan_input(ctx: &Ctx) -> PlanInput {
    PlanInput { case_id: ctx.demo.case_id.clone(), name: "Weekly fan".into(), description: None, price_cents: 499, interval_days: 7, cases_per_interval: 2 }
}

async fn plan(ctx: &Ctx, patch: impl FnOnce(&mut PlanInput)) -> Result<PlanRow, Error> {
    let mut input = plan_input(ctx);
    patch(&mut input);
    create_plan(&ctx.p, &ctx.demo.creator_user_id, input).await
}

async fn subscribe_as(ctx: &Ctx, user: &str, plan_id: &str) -> Result<Period, Error> {
    let k = key();
    subscribe(&ctx.p, SubscribeInput { user_id: user, plan_id, idempotency_key: &k, provider: "mock" }).await
}

/// Subscribes and pays the first period; returns the subscription id.
async fn subscribe_and_pay(ctx: &Ctx, user: &str, plan_id: &str) -> String {
    let period = subscribe_as(ctx, user, plan_id).await.unwrap();
    ctx.eco().checkout_subscription(&period.purchase()).await.unwrap();
    period.subscription_id.unwrap()
}

/// (status, credits, cancelAtPeriodEnd, endReason) of a subscription.
async fn sub(ctx: &Ctx, id: &str) -> (String, i32, bool, Option<String>) {
    sqlx::query_as(r#"SELECT "status"::text, "credits", "cancelAtPeriodEnd", "endReason" FROM "Subscription" WHERE "id" = $1"#).bind(id).fetch_one(ctx.pool()).await.unwrap()
}

/// Moves the subscription's period into the past so that it is due for renewal.
async fn expire(ctx: &Ctx, id: &str) {
    ctx.exec(&format!(r#"UPDATE "Subscription" SET "currentPeriodEnd" = now() - interval '1 second' WHERE "id" = '{id}'"#)).await;
}

async fn renew(ctx: &Ctx) -> RenewalSweep {
    renew_due_subscriptions(&ctx.p, None).await.unwrap()
}

/* ---------- plans ---------- */

/// Created by the creator on their own drops with bounded price (0 or 0.99 € to 199.99 €), frequency (1 to 90 days),
/// cases (1 to 30) and name (2 to 60 characters); someone else's drop is not found.
#[tokio::test]
async fn plans_are_created_on_own_drops_with_bounded_terms() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    assert_eq!((p.price_cents, p.interval_days, p.cases_per_interval, p.active), (499, 7, 2, true));
    assert_eq!(code(plan(&ctx, |i| i.price_cents = 10).await), ErrorCode::INVALID_PRICE);
    assert_eq!(code(plan(&ctx, |i| i.interval_days = 0).await), ErrorCode::INVALID_PRICE);
    assert_eq!(code(plan(&ctx, |i| i.interval_days = 91).await), ErrorCode::INVALID_PRICE);
    assert_eq!(code(plan(&ctx, |i| i.cases_per_interval = 31).await), ErrorCode::INVALID_PRICE);
    assert_eq!(code(plan(&ctx, |i| i.name = "x".into()).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(plan(&ctx, |i| i.name = "y".repeat(61)).await), ErrorCode::INVALID_INPUT);

    let other = ctx.other_creator("_o").await;
    let mut input = plan_input(&ctx);
    input.name = "Steal".into();
    assert_eq!(code(create_plan(&ctx.p, &other.creator_user_id, input).await), ErrorCode::NOT_FOUND);
}

/// Only an active creator offers plans (CREATOR_REQUIRED otherwise).
#[tokio::test]
async fn only_creators_offer_plans() {
    let ctx = setup().await;
    assert_eq!(code(create_plan(&ctx.p, &ctx.fan, plan_input(&ctx)).await), ErrorCode::CREATOR_REQUIRED);
}

/// The name is trimmed, the description trimmed and cut at 300 characters (empty → none).
#[tokio::test]
async fn names_and_descriptions_are_cleaned() {
    let ctx = setup().await;
    let p = plan(&ctx, |i| {
        i.name = "  Fan club  ".into();
        i.description = Some(format!("  {}  ", "d".repeat(400)));
    })
    .await
    .unwrap();
    assert_eq!(p.name, "Fan club");
    assert_eq!(p.description.unwrap().len(), 300);
    let blank = plan(&ctx, |i| {
        i.name = "Blank".into();
        i.description = Some("   ".into());
        i.interval_days = 3;
    })
    .await
    .unwrap();
    assert_eq!(blank.description, None);
}

/// At most 5 plans open at once; several plans coexist; reopening a sixth is refused too.
#[tokio::test]
async fn plans_are_limited_to_five_open_at_once() {
    let ctx = setup().await;
    for i in 0..5 {
        plan(&ctx, |p| {
            p.name = format!("Plan {i}");
            p.interval_days = i + 1;
        })
        .await
        .unwrap();
    }
    assert_eq!(code(plan(&ctx, |p| p.name = "Sixth".into()).await), ErrorCode::INVALID_INPUT);
    assert_eq!(list_public_plans(&ctx.p, None, Some(&ctx.demo.case_id)).await.unwrap().len(), 5);

    let first: String = ctx.scalar(r#"SELECT "id" FROM "SubscriptionPlan" ORDER BY "createdAt" LIMIT 1"#).await;
    update_plan(&ctx.p, &ctx.demo.creator_user_id, &first, PlanUpdate { active: Some(false), ..Default::default() }).await.unwrap();
    plan(&ctx, |p| p.name = "Replacement".into()).await.unwrap();
    let reopen = update_plan(&ctx.p, &ctx.demo.creator_user_id, &first, PlanUpdate { active: Some(true), ..Default::default() }).await;
    assert_eq!(code(reopen), ErrorCode::INVALID_INPUT);
}

/// Editing keeps current subscribers' terms; a plan with subscribers can't be deleted but can be withdrawn; an empty
/// one is deleted.
#[tokio::test]
async fn plans_are_edited_withdrawn_and_deleted_only_without_subscribers() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let s = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    update_plan(&ctx.p, &ctx.demo.creator_user_id, &p.id, PlanUpdate { price_cents: Some(999), cases_per_interval: Some(5), ..Default::default() }).await.unwrap();
    let (price, cases): (i32, i32) = sqlx::query_as(r#"SELECT "priceCents", "casesPerInterval" FROM "Subscription" WHERE "id" = $1"#).bind(&s).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((price, cases), (499, 2));

    assert_eq!(code(delete_plan(&ctx.p, &ctx.demo.creator_user_id, &p.id).await), ErrorCode::SERIES_LOCKED);
    update_plan(&ctx.p, &ctx.demo.creator_user_id, &p.id, PlanUpdate { active: Some(false), ..Default::default() }).await.unwrap();
    assert!(list_public_plans(&ctx.p, None, Some(&ctx.demo.case_id)).await.unwrap().is_empty());

    let empty = plan(&ctx, |i| i.name = "Nobody".into()).await.unwrap();
    delete_plan(&ctx.p, &ctx.demo.creator_user_id, &empty.id).await.unwrap();
    assert_eq!(ctx.count("SubscriptionPlan", "").await, 1);
}

/// An edit is checked like a creation; name and description are cleaned; `description: null` clears it, absent keeps it;
/// someone else's plan is not found.
#[tokio::test]
async fn plan_edits_are_checked_and_cleaned() {
    let ctx = setup().await;
    let p = plan(&ctx, |i| i.description = Some("Keep me".into())).await.unwrap();
    let creator = ctx.demo.creator_user_id.clone();
    assert_eq!(code(update_plan(&ctx.p, &creator, &p.id, PlanUpdate { interval_days: Some(100), ..Default::default() }).await), ErrorCode::INVALID_PRICE);
    assert_eq!(code(update_plan(&ctx.p, &creator, &p.id, PlanUpdate { name: Some(" a ".into()), ..Default::default() }).await), ErrorCode::INVALID_INPUT);
    update_plan(&ctx.p, &creator, &p.id, PlanUpdate { name: Some("  Renamed ".into()), ..Default::default() }).await.unwrap();
    let (name, description): (String, Option<String>) = sqlx::query_as(r#"SELECT "name", "description" FROM "SubscriptionPlan" WHERE "id" = $1"#).bind(&p.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((name.as_str(), description.as_deref()), ("Renamed", Some("Keep me")));
    update_plan(&ctx.p, &creator, &p.id, PlanUpdate { description: Some(None), ..Default::default() }).await.unwrap();
    let description: Option<String> = ctx.scalar(&format!(r#"SELECT "description" FROM "SubscriptionPlan" WHERE "id" = '{}'"#, p.id)).await;
    assert_eq!(description, None);

    let other = ctx.other_creator("_o").await;
    assert_eq!(code(update_plan(&ctx.p, &other.creator_user_id, &p.id, PlanUpdate::default()).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(delete_plan(&ctx.p, &other.creator_user_id, &p.id).await), ErrorCode::NOT_FOUND);
}

/// The studio shows each plan's active subscribers, gross revenue and the creator's 80 % share of it excluding VAT (rounded down).
#[tokio::test]
async fn plans_report_subscribers_and_revenue() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    let rows = list_creator_plans(&ctx.p, &ctx.demo.creator_id, 8000).await.unwrap();
    assert_eq!((rows[0].subscribers, rows[0].gross_cents, rows[0].creator_share_cents), (1, 499, 332)); // 80 % of 4,16 € excl. VAT (was 3,99 €)
    assert_eq!(rows[0].case.name, "Case Golden Hour");
}

/// Public plans: open plans whose drop is on sale (case active, collection live, creator active), cheapest first.
#[tokio::test]
async fn public_plans_only_list_what_can_be_bought() {
    let ctx = setup().await;
    plan(&ctx, |i| i.price_cents = 999).await.unwrap();
    plan(&ctx, |i| {
        i.name = "Cheap".into();
        i.price_cents = 199;
        i.interval_days = 3;
    })
    .await
    .unwrap();
    let plans = list_public_plans(&ctx.p, Some(&ctx.demo.creator_id), None).await.unwrap();
    assert_eq!(plans.iter().map(|p| p.price_cents).collect::<Vec<_>>(), vec![199, 999]);
    assert_eq!(plans[0].case.slug, ctx.demo.case_slug);
    assert_eq!(plans[0].case.cover_url, None);
    ctx.exec(r#"UPDATE "Case" SET "active" = false"#).await;
    assert!(list_public_plans(&ctx.p, Some(&ctx.demo.creator_id), None).await.unwrap().is_empty());
    ctx.exec(r#"UPDATE "Case" SET "active" = true"#).await;
    ctx.exec(r#"UPDATE "Creator" SET "active" = false"#).await;
    assert!(list_public_plans(&ctx.p, None, Some(&ctx.demo.case_id)).await.unwrap().is_empty());
}

/* ---------- subscribing ---------- */

/// The first period is charged (a sale with its invoice and counted as spending), the subscription becomes ACTIVE for
/// 7 days with 2 credits, and nothing is drawn yet.
#[tokio::test]
async fn subscribing_charges_the_first_period_and_credits_its_cases() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let s = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    assert_eq!(sub(&ctx, &s).await, ("ACTIVE".into(), 2, false, None));
    let days: f64 = ctx.scalar(&format!(r#"SELECT EXTRACT(EPOCH FROM ("currentPeriodEnd" - "currentPeriodStart"))::float8 / 86400 FROM "Subscription" WHERE "id" = '{s}'"#)).await;
    assert_eq!(days, 7.0);
    let (status, amount, quantity, purchase): (String, i32, i32, String) =
        sqlx::query_as(r#"SELECT "status"::text, "amountCents", "quantity", "id" FROM "Purchase" WHERE "subscriptionId" = $1 AND "kind" = 'SUBSCRIPTION'"#)
            .bind(&s)
            .fetch_one(ctx.pool())
            .await
            .unwrap();
    assert_eq!((status.as_str(), amount, quantity), ("FULFILLED", 499, 2));
    let description: String = ctx.scalar(&format!(r#"SELECT "description" FROM "Invoice" WHERE "purchaseId" = '{purchase}'"#)).await;
    assert!(description.contains("Weekly fan"), "{description}");
    assert_eq!(weekly_spend_cents(&mut ctx.pool().acquire().await.unwrap(), &ctx.fan, ctx.p.now()).await.unwrap(), 499);
    assert_eq!(ctx.count("Opening", "").await, 0);
}

/// Same key = same period; a replayed confirmation credits nothing more; a second active subscription is refused.
#[tokio::test]
async fn subscribing_is_idempotent_and_refuses_a_second_active_subscription() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let k = key();
    let input = || SubscribeInput { user_id: &ctx.fan, plan_id: &p.id, idempotency_key: &k, provider: "mock" };
    let a = subscribe(&ctx.p, input()).await.unwrap();
    let b = subscribe(&ctx.p, input()).await.unwrap();
    assert_eq!(a.id, b.id);
    ctx.eco().checkout_subscription(&a.purchase()).await.unwrap();
    ctx.eco().checkout_subscription(&a.purchase()).await.unwrap();
    assert_eq!(sub(&ctx, a.subscription_id.as_deref().unwrap()).await.1, 2);
    assert_eq!(code(subscribe_as(&ctx, &ctx.fan, &p.id).await), ErrorCode::ALREADY_SUBSCRIBED);
}

/// Two simultaneous requests with the same key create one period.
#[tokio::test]
async fn simultaneous_subscriptions_with_the_same_key_create_one_period() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let k = key();
    let input = || SubscribeInput { user_id: &ctx.fan, plan_id: &p.id, idempotency_key: &k, provider: "mock" };
    let (a, b) = tokio::join!(subscribe(&ctx.p, input()), subscribe(&ctx.p, input()));
    assert_eq!(a.unwrap().id, b.unwrap().id);
    assert_eq!(ctx.count("Purchase", "").await, 1);
}

/// A malformed key, a key already used for something else, an unknown plan.
#[tokio::test]
async fn subscribing_checks_its_key_and_plan() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let bad = subscribe(&ctx.p, SubscribeInput { user_id: &ctx.fan, plan_id: &p.id, idempotency_key: "short", provider: "mock" }).await;
    assert_eq!(code(bad), ErrorCode::IDEMPOTENCY_CONFLICT);
    let other = plan(&ctx, |i| {
        i.name = "Other".into();
        i.interval_days = 3;
    })
    .await
    .unwrap();
    let k = key();
    subscribe(&ctx.p, SubscribeInput { user_id: &ctx.fan, plan_id: &p.id, idempotency_key: &k, provider: "mock" }).await.unwrap();
    let reused = subscribe(&ctx.p, SubscribeInput { user_id: &ctx.fan, plan_id: &other.id, idempotency_key: &k, provider: "mock" }).await;
    assert_eq!(code(reused), ErrorCode::IDEMPOTENCY_CONFLICT);
    assert_eq!(code(subscribe_as(&ctx, &ctx.fan, "nope").await), ErrorCode::NOT_FOUND);
}

/// Spending limit, self-exclusion, own drop, withdrawn plan, drop off sale, waiver not given, banned account.
#[tokio::test]
async fn subscribing_respects_the_rules_of_a_purchase() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let poor = ctx.buyer("p@test.local", "poor").await;
    ctx.exec(&format!(r#"UPDATE "User" SET "weeklySpendLimitCents" = 300 WHERE "id" = '{poor}'"#)).await;
    assert_eq!(code(subscribe_as(&ctx, &poor, &p.id).await), ErrorCode::SPEND_LIMIT_REACHED);

    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() + interval '1 day' WHERE "id" = '{}'"#, ctx.fan)).await;
    assert_eq!(code(subscribe_as(&ctx, &ctx.fan, &p.id).await), ErrorCode::SELF_EXCLUDED);
    assert_eq!(code(subscribe_as(&ctx, &ctx.demo.creator_user_id, &p.id).await), ErrorCode::OWN_CASE);

    let unwaived = ctx.member("u@test.local", "unwaived", true).await;
    assert_eq!(code(subscribe_as(&ctx, &unwaived, &p.id).await), ErrorCode::WITHDRAWAL_WAIVER_REQUIRED);
    let banned = ctx.buyer("b@test.local", "banned").await;
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{banned}'"#)).await;
    assert_eq!(code(subscribe_as(&ctx, &banned, &p.id).await), ErrorCode::UNAUTHENTICATED);

    let fan = ctx.buyer("f@test.local", "fan2").await;
    ctx.exec(r#"UPDATE "Case" SET "active" = false"#).await;
    assert_eq!(code(subscribe_as(&ctx, &fan, &p.id).await), ErrorCode::PLAN_UNAVAILABLE);
    ctx.exec(r#"UPDATE "Case" SET "active" = true"#).await;
    update_plan(&ctx.p, &ctx.demo.creator_user_id, &p.id, PlanUpdate { active: Some(false), ..Default::default() }).await.unwrap();
    assert_eq!(code(subscribe_as(&ctx, &fan, &p.id).await), ErrorCode::PLAN_UNAVAILABLE);
}

/* ---------- opening credited cases ---------- */

/// A normal draw that debits the credits, never below zero; a replay returns the same draw without using a credit; no
/// invoice and no spending for these openings.
#[tokio::test]
async fn opening_credits_draws_debits_and_never_goes_negative() {
    let ctx = setup().await;
    let s = subscribe_and_pay(&ctx, &ctx.fan, &plan(&ctx, |_| {}).await.unwrap().id).await;
    let k = key();
    let r = open_from_subscription(&ctx.p, &ctx.fan, &s, 1, &k).await.unwrap();
    assert_eq!((r.result.openings.len(), r.credits), (1, 1));
    let again = open_from_subscription(&ctx.p, &ctx.fan, &s, 1, &k).await.unwrap();
    assert_eq!(again.result.openings[0].photo.id, r.result.openings[0].photo.id);
    assert_eq!(again.credits, 1);

    assert_eq!(code(open_from_subscription(&ctx.p, &ctx.fan, &s, 2, &key()).await), ErrorCode::NO_CREDITS);
    open_from_subscription(&ctx.p, &ctx.fan, &s, 1, &key()).await.unwrap();
    assert_eq!(code(open_from_subscription(&ctx.p, &ctx.fan, &s, 1, &key()).await), ErrorCode::NO_CREDITS);

    assert_eq!(ctx.count("Invoice", "").await, 1);
    assert_eq!(weekly_spend_cents(&mut ctx.pool().acquire().await.unwrap(), &ctx.fan, ctx.p.now()).await.unwrap(), 499);
    assert_eq!(ctx.count("Opening", &format!(r#""userId" = '{}'"#, ctx.fan)).await, 2);
    assert_eq!(ctx.count("Purchase", r#""provider" = 'subscription' AND "amountCents" = 0 AND "status" = 'FULFILLED'"#).await, 2);
}

/// Reserved to the subscriber; blocked during self-exclusion.
#[tokio::test]
async fn opening_credits_is_reserved_to_the_subscriber() {
    let ctx = setup().await;
    let s = subscribe_and_pay(&ctx, &ctx.fan, &plan(&ctx, |_| {}).await.unwrap().id).await;
    let other = ctx.buyer("o@test.local", "other").await;
    assert_eq!(code(open_from_subscription(&ctx.p, &other, &s, 1, &key()).await), ErrorCode::NOT_FOUND);
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() + interval '1 day' WHERE "id" = '{}'"#, ctx.fan)).await;
    assert_eq!(code(open_from_subscription(&ctx.p, &ctx.fan, &s, 1, &key()).await), ErrorCode::SELF_EXCLUDED);
}

/// Ten credits open at once.
#[tokio::test]
async fn several_credits_open_at_once() {
    let ctx = setup().await;
    let s = subscribe_and_pay(&ctx, &ctx.fan, &plan(&ctx, |i| i.cases_per_interval = 10).await.unwrap().id).await;
    let r = open_from_subscription(&ctx.p, &ctx.fan, &s, 10, &key()).await.unwrap();
    assert_eq!((r.result.openings.len(), r.credits), (10, 0));
}

/// 1 to 10 at a time; a valid key; a client seed; the drop on sale; a key of another opening is a conflict.
#[tokio::test]
async fn opening_credits_checks_quantity_key_seed_and_drop() {
    let ctx = setup().await;
    let s = subscribe_and_pay(&ctx, &ctx.fan, &plan(&ctx, |_| {}).await.unwrap().id).await;
    assert_eq!(code(open_from_subscription(&ctx.p, &ctx.fan, &s, 0, &key()).await), ErrorCode::INVALID_QUANTITY);
    assert_eq!(code(open_from_subscription(&ctx.p, &ctx.fan, &s, 11, &key()).await), ErrorCode::INVALID_QUANTITY);
    assert_eq!(code(open_from_subscription(&ctx.p, &ctx.fan, &s, 1, "bad").await), ErrorCode::IDEMPOTENCY_CONFLICT);
    let k = key();
    ctx.buy(&ctx.fan, 1).await;
    let used: String = ctx.scalar(&format!(r#"SELECT "idempotencyKey" FROM "Purchase" WHERE "userId" = '{}' AND "provider" = 'mock' AND "kind" = 'CASES'"#, ctx.fan)).await;
    assert_eq!(code(open_from_subscription(&ctx.p, &ctx.fan, &s, 1, &used).await), ErrorCode::IDEMPOTENCY_CONFLICT);
    ctx.exec(r#"UPDATE "Case" SET "active" = false"#).await;
    assert_eq!(code(open_from_subscription(&ctx.p, &ctx.fan, &s, 1, &k).await), ErrorCode::CASE_UNAVAILABLE);
    ctx.exec(r#"UPDATE "Case" SET "active" = true"#).await;
    ctx.exec(&format!(r#"UPDATE "ServerSeed" SET "clientSeed" = NULL WHERE "userId" = '{}'"#, ctx.fan)).await;
    assert_eq!(code(open_from_subscription(&ctx.p, &ctx.fan, &s, 1, &k).await), ErrorCode::CLIENT_SEED_REQUIRED);
}

/* ---------- cancel, resume ---------- */

/// A paid subscription is cancelled at the end of its period (and the cancellation undone); a never-paid one ends at once;
/// an ended subscription or a withdrawn plan can't be resumed; someone else's subscription is not found.
#[tokio::test]
async fn cancel_and_resume() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let s = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    cancel_subscription(&ctx.p, &ctx.fan, &s).await.unwrap();
    assert!(sub(&ctx, &s).await.2);
    resume_subscription(&ctx.p, &ctx.fan, &s).await.unwrap();
    assert!(!sub(&ctx, &s).await.2);
    let other = ctx.buyer("o@test.local", "other").await;
    assert_eq!(code(cancel_subscription(&ctx.p, &other, &s).await), ErrorCode::NOT_FOUND);

    update_plan(&ctx.p, &ctx.demo.creator_user_id, &p.id, PlanUpdate { active: Some(false), ..Default::default() }).await.unwrap();
    assert_eq!(code(resume_subscription(&ctx.p, &ctx.fan, &s).await), ErrorCode::PLAN_UNAVAILABLE);

    update_plan(&ctx.p, &ctx.demo.creator_user_id, &p.id, PlanUpdate { active: Some(true), ..Default::default() }).await.unwrap();
    let fan = ctx.buyer("f@test.local", "fan2").await;
    let unpaid = subscribe_as(&ctx, &fan, &p.id).await.unwrap().subscription_id.unwrap();
    cancel_subscription(&ctx.p, &fan, &unpaid).await.unwrap();
    assert_eq!(sub(&ctx, &unpaid).await, ("ENDED".into(), 0, false, Some("CANCELED".into())));
    assert_eq!(code(resume_subscription(&ctx.p, &fan, &unpaid).await), ErrorCode::PLAN_UNAVAILABLE);
    cancel_subscription(&ctx.p, &fan, &unpaid).await.unwrap(); // ended: nothing happens
}

/// Flag subscriptionCancellation (L.215-1-1 C. conso): the cancellation is confirmed by email once, by the request that
/// actually cancelled (paid or never paid); nothing is sent while the flag is off. The text is checked by the mail goldens.
#[tokio::test]
async fn a_cancellation_is_confirmed_by_email_with_the_flag() {
    let ctx = setup().await;
    let mails = r#""kind" = 'SUBSCRIPTION_CANCELLED' AND "status" = 'SENT'"#;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let s = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    cancel_subscription(&ctx.p, &ctx.fan, &s).await.unwrap();
    assert_eq!(ctx.count("EmailLog", mails).await, 0);

    resume_subscription(&ctx.p, &ctx.fan, &s).await.unwrap();
    ctx.set_flag("subscriptionCancellation", true).await;
    cancel_subscription(&ctx.p, &ctx.fan, &s).await.unwrap();
    cancel_subscription(&ctx.p, &ctx.fan, &s).await.unwrap(); // already cancelled: nothing sent
    assert!(sub(&ctx, &s).await.2);
    assert_eq!(ctx.count("EmailLog", mails).await, 1);

    let fan = ctx.buyer("f@test.local", "fan2").await;
    let unpaid = subscribe_as(&ctx, &fan, &p.id).await.unwrap().subscription_id.unwrap();
    cancel_subscription(&ctx.p, &fan, &unpaid).await.unwrap();
    assert_eq!(sub(&ctx, &unpaid).await, ("ENDED".into(), 0, false, Some("CANCELED".into())));
    assert_eq!(ctx.count("EmailLog", &format!(r#"{mails} AND "to" = 'f@test.local'"#)).await, 1);
}

/* ---------- renewals ---------- */

/// Two sweeps at once bill the next period once, following on from the previous one; credits accumulate; each period
/// has its invoice.
#[tokio::test]
async fn renewals_bill_the_next_period_once() {
    let ctx = setup().await;
    let s = subscribe_and_pay(&ctx, &ctx.fan, &plan(&ctx, |_| {}).await.unwrap().id).await;
    expire(&ctx, &s).await;
    let end: chrono::NaiveDateTime = ctx.scalar(&format!(r#"SELECT "currentPeriodEnd" FROM "Subscription" WHERE "id" = '{s}'"#)).await;
    let (a, b) = tokio::join!(renew_due_subscriptions(&ctx.p, None), renew_due_subscriptions(&ctx.p, None));
    assert_eq!(a.unwrap().renewed + b.unwrap().renewed, 1);
    assert_eq!(sub(&ctx, &s).await, ("ACTIVE".into(), 4, false, None));
    let start: chrono::NaiveDateTime = ctx.scalar(&format!(r#"SELECT "currentPeriodStart" FROM "Subscription" WHERE "id" = '{s}'"#)).await;
    assert_eq!(start, end);
    assert_eq!(ctx.count("Purchase", &format!(r#""subscriptionId" = '{s}' AND "kind" = 'SUBSCRIPTION' AND "status" = 'FULFILLED'"#)).await, 2);
    assert_eq!(ctx.count("Invoice", "").await, 2);
}

/// After a long outage missed periods are not billed: one renewal, the new period starting now.
#[tokio::test]
async fn renewals_never_bill_missed_periods() {
    let ctx = setup().await;
    let s = subscribe_and_pay(&ctx, &ctx.fan, &plan(&ctx, |i| i.interval_days = 1).await.unwrap().id).await;
    ctx.exec(&format!(r#"UPDATE "Subscription" SET "currentPeriodEnd" = now() - interval '5 days' WHERE "id" = '{s}'"#)).await;
    renew(&ctx).await;
    assert_eq!(sub(&ctx, &s).await.1, 4);
    let future: bool = ctx.scalar(&format!(r#"SELECT "currentPeriodEnd" > now() FROM "Subscription" WHERE "id" = '{s}'"#)).await;
    assert!(future);
}

/// A cancellation stops renewals at the end of the period (credits stay usable); subscribing again reuses the
/// subscription and keeps the credit left.
#[tokio::test]
async fn renewals_stop_after_a_cancellation() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let s = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    cancel_subscription(&ctx.p, &ctx.fan, &s).await.unwrap();
    expire(&ctx, &s).await;
    renew(&ctx).await;
    assert_eq!(sub(&ctx, &s).await, ("ENDED".into(), 2, false, Some("CANCELED".into())));
    assert_eq!(ctx.count("Purchase", r#""kind" = 'SUBSCRIPTION'"#).await, 1);
    open_from_subscription(&ctx.p, &ctx.fan, &s, 1, &key()).await.unwrap();
    let again = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    assert_eq!(again, s);
    assert_eq!(sub(&ctx, &s).await, ("ACTIVE".into(), 3, false, None));
}

/// Ends instead of charging: spending limit, self-exclusion, withdrawn plan, disabled creator; only the first periods
/// were ever charged.
#[tokio::test]
async fn renewals_end_when_something_forbids_the_charge() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let s1 = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "weeklySpendLimitCents" = 600 WHERE "id" = '{}'"#, ctx.fan)).await;
    expire(&ctx, &s1).await;
    renew(&ctx).await;
    assert_eq!(sub(&ctx, &s1).await.3.as_deref(), Some("SPEND_LIMIT_REACHED"));

    let fan = ctx.buyer("f@test.local", "fan2").await;
    let s2 = subscribe_and_pay(&ctx, &fan, &p.id).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() + interval '1 day' WHERE "id" = '{fan}'"#)).await;
    expire(&ctx, &s2).await;
    renew(&ctx).await;
    assert_eq!(sub(&ctx, &s2).await.3.as_deref(), Some("SELF_EXCLUDED"));

    let fan2 = ctx.buyer("g@test.local", "fan3").await;
    let s3 = subscribe_and_pay(&ctx, &fan2, &p.id).await;
    update_plan(&ctx.p, &ctx.demo.creator_user_id, &p.id, PlanUpdate { active: Some(false), ..Default::default() }).await.unwrap();
    expire(&ctx, &s3).await;
    renew(&ctx).await;
    assert_eq!(sub(&ctx, &s3).await.3.as_deref(), Some("PLAN_WITHDRAWN"));

    update_plan(&ctx.p, &ctx.demo.creator_user_id, &p.id, PlanUpdate { active: Some(true), ..Default::default() }).await.unwrap();
    let fan3 = ctx.buyer("h@test.local", "fan4").await;
    let s4 = subscribe_and_pay(&ctx, &fan3, &p.id).await;
    catalog::creator::disable_creator(&ctx.p, &ctx.demo.creator_user_id).await.unwrap();
    expire(&ctx, &s4).await;
    renew(&ctx).await;
    assert_eq!(sub(&ctx, &s4).await.0, "ENDED");
    assert_eq!(ctx.count("Purchase", r#""kind" = 'SUBSCRIPTION'"#).await, 4);
}

/// The other end reasons: drop off sale (CASE_UNAVAILABLE), banned account (ACCOUNT_CLOSED), no payment provider in
/// production (PAYMENT_FAILED).
#[tokio::test]
async fn renewals_record_why_they_ended() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let s1 = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    ctx.exec(r#"UPDATE "Case" SET "active" = false"#).await;
    expire(&ctx, &s1).await;
    renew(&ctx).await;
    assert_eq!(sub(&ctx, &s1).await.3.as_deref(), Some("CASE_UNAVAILABLE"));
    ctx.exec(r#"UPDATE "Case" SET "active" = true"#).await;

    let fan = ctx.buyer("f@test.local", "fan2").await;
    let s2 = subscribe_and_pay(&ctx, &fan, &p.id).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{fan}'"#)).await;
    expire(&ctx, &s2).await;
    renew(&ctx).await;
    assert_eq!(sub(&ctx, &s2).await.3.as_deref(), Some("ACCOUNT_CLOSED"));

    let fan2 = ctx.buyer("g@test.local", "fan3").await;
    let s3 = subscribe_and_pay(&ctx, &fan2, &p.id).await;
    expire(&ctx, &s3).await;
    let prod = std::sync::Arc::new(platform::Platform::for_tests(ctx.pool().clone(), Settings::development().with("NODE_ENV", "production")));
    renew_due_subscriptions(&prod, None).await.unwrap();
    assert_eq!(sub(&ctx, &s3).await.3.as_deref(), Some("PAYMENT_FAILED"));
}

/// `endReasonOf`: the error that blocked a renewal → the reason recorded.
#[test]
fn end_reasons_follow_the_blocking_error() {
    let r = |c| end_reason_of(&Error::app(c));
    assert_eq!(r(ErrorCode::SELF_EXCLUDED), "SELF_EXCLUDED");
    assert_eq!(r(ErrorCode::SPEND_LIMIT_REACHED), "SPEND_LIMIT_REACHED");
    assert_eq!(r(ErrorCode::PLAN_UNAVAILABLE), "PLAN_WITHDRAWN");
    assert_eq!(r(ErrorCode::CASE_UNAVAILABLE), "CASE_UNAVAILABLE");
    for c in [ErrorCode::UNAUTHENTICATED, ErrorCode::AGE_NOT_VERIFIED, ErrorCode::WITHDRAWAL_WAIVER_REQUIRED] {
        assert_eq!(r(c), "ACCOUNT_CLOSED");
    }
    assert_eq!(r(ErrorCode::TEST_BUDGET_INSUFFICIENT), "PAYMENT_FAILED");
    assert_eq!(end_reason_of(&Error::internal("boom")), "PAYMENT_FAILED");
}

/// Listing the member's subscriptions renews the due ones first; it shows the plan, the creator and the drop.
#[tokio::test]
async fn renewals_happen_when_the_member_lists_their_subscriptions() {
    let ctx = setup().await;
    let s = subscribe_and_pay(&ctx, &ctx.fan, &plan(&ctx, |_| {}).await.unwrap().id).await;
    expire(&ctx, &s).await;
    let mine = list_my_subscriptions(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!((mine[0].id.as_str(), mine[0].status.as_str(), mine[0].credits), (s.as_str(), "ACTIVE", 4));
    assert_eq!((mine[0].plan.name.as_str(), mine[0].plan.offered, mine[0].case.available), ("Weekly fan", true, true));
    assert_eq!(mine[0].creator.handle, "lunarivera");
}

/// Listed: active, with credits left, or ended less than 30 days ago; never-paid ones (incomplete) are not.
#[tokio::test]
async fn the_member_list_keeps_recent_or_useful_subscriptions() {
    let ctx = setup().await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    let s = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    ctx.exec(&format!(r#"UPDATE "Subscription" SET "status" = 'ENDED', "credits" = 0, "endedAt" = now() - interval '29 days' WHERE "id" = '{s}'"#)).await;
    assert_eq!(list_my_subscriptions(&ctx.p, &ctx.fan).await.unwrap().len(), 1);
    ctx.exec(&format!(r#"UPDATE "Subscription" SET "endedAt" = now() - interval '31 days' WHERE "id" = '{s}'"#)).await;
    assert!(list_my_subscriptions(&ctx.p, &ctx.fan).await.unwrap().is_empty());
    let fan = ctx.buyer("f@test.local", "fan2").await;
    subscribe_as(&ctx, &fan, &p.id).await.unwrap();
    assert!(list_my_subscriptions(&ctx.p, &fan).await.unwrap().is_empty());
}

/// For the case page: the member's subscriptions with credits on this drop.
#[tokio::test]
async fn subscription_credits_for_a_case() {
    let ctx = setup().await;
    let s = subscribe_and_pay(&ctx, &ctx.fan, &plan(&ctx, |_| {}).await.unwrap().id).await;
    let credits = subscription_credits_for(&ctx.p, &ctx.fan, &ctx.demo.case_id).await.unwrap();
    assert_eq!(credits, vec![SubscriptionCredits { id: s, credits: 2, plan_name: "Weekly fan".into() }]);
    assert!(subscription_credits_for(&ctx.p, &ctx.fan, "other").await.unwrap().is_empty());
}

/// With TEST_BUDGET=1 periods are paid from the play budget (refused when too low); a renewal it can't cover ends the
/// subscription (PAYMENT_FAILED), credits kept.
#[tokio::test]
async fn renewals_are_paid_from_the_test_budget() {
    let ctx = setup_with(Settings::development().with("TEST_BUDGET", "1")).await;
    let p = plan(&ctx, |_| {}).await.unwrap();
    assert_eq!(code(subscribe_as(&ctx, &ctx.fan, &p.id).await), ErrorCode::TEST_BUDGET_INSUFFICIENT);
    ctx.exec(&format!(r#"UPDATE "User" SET "testBudgetCents" = 600 WHERE "id" = '{}'"#, ctx.fan)).await;
    let s = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    assert_eq!(ctx.scalar::<i32>(&format!(r#"SELECT "testBudgetCents" FROM "User" WHERE "id" = '{}'"#, ctx.fan)).await, 101);
    expire(&ctx, &s).await;
    renew(&ctx).await;
    assert_eq!(sub(&ctx, &s).await, ("ENDED".into(), 2, false, Some("PAYMENT_FAILED".into())));
}

/* ---------- free plans ---------- */

/// 0 € is allowed; below the paid minimum is not.
#[tokio::test]
async fn free_plans_can_be_offered_at_zero() {
    let ctx = setup().await;
    assert_eq!(plan(&ctx, |i| i.price_cents = 0).await.unwrap().price_cents, 0);
    assert_eq!(code(plan(&ctx, |i| i.price_cents = 50).await), ErrorCode::INVALID_PRICE);
}

/// Free: no payment, invoice, spending or withdrawal waiver, even with no play budget; renews for free.
#[tokio::test]
async fn free_plans_credit_without_any_payment() {
    let ctx = setup_with(Settings::development().with("TEST_BUDGET", "1")).await;
    let p = plan(&ctx, |i| {
        i.price_cents = 0;
        i.cases_per_interval = 1;
    })
    .await
    .unwrap();
    let fresh = ctx.member("f@test.local", "fresh", true).await;
    let s = subscribe_and_pay(&ctx, &fresh, &p.id).await;
    assert_eq!(sub(&ctx, &s).await.1, 1);
    let (status, amount, provider): (String, i32, String) =
        sqlx::query_as(r#"SELECT "status"::text, "amountCents", "provider" FROM "Purchase" WHERE "subscriptionId" = $1 AND "kind" = 'SUBSCRIPTION'"#)
            .bind(&s)
            .fetch_one(ctx.pool())
            .await
            .unwrap();
    assert_eq!((status.as_str(), amount, provider.as_str()), ("FULFILLED", 0, "free"));
    assert_eq!(ctx.count("Invoice", "").await, 0);
    expire(&ctx, &s).await;
    assert_eq!(renew(&ctx).await, RenewalSweep { renewed: 1, ended: 0 });
    assert_eq!(sub(&ctx, &s).await.1, 2);
    assert_eq!(open_from_subscription(&ctx.p, &fresh, &s, 2, &key()).await.unwrap().credits, 0);
    assert_eq!(ctx.count("Invoice", "").await, 0);
}

/// Free plans still require a verified age and stop on self-exclusion.
#[tokio::test]
async fn free_plans_still_require_age_and_stop_on_self_exclusion() {
    let ctx = setup().await;
    let p = plan(&ctx, |i| i.price_cents = 0).await.unwrap();
    let minor = ctx.member("m@test.local", "minor", false).await;
    assert_eq!(code(subscribe_as(&ctx, &minor, &p.id).await), ErrorCode::AGE_NOT_VERIFIED);
    let s = subscribe_and_pay(&ctx, &ctx.fan, &p.id).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() + interval '1 day' WHERE "id" = '{}'"#, ctx.fan)).await;
    expire(&ctx, &s).await;
    renew(&ctx).await;
    assert_eq!(sub(&ctx, &s).await.3.as_deref(), Some("SELF_EXCLUDED"));
}
