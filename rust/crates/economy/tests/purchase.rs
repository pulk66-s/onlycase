//! # Feature: buying cases
//!
//! A member buys 1 case (unit price) or 10 (bundle price). Before any payment, the purchase goes through the legal and
//! responsible-gambling checks: verified age (unless the `ageVerification` flag is off), waiver of the right of
//! withdrawal, no self-exclusion, weekly spending limit (a raised limit only applies after 48 h), a client seed chosen
//! after the server seed hash was published, a case on sale that is not the buyer's own, and in closed beta the play
//! money budget. A double click or a retried request must never charge twice: the `Idempotency-Key` makes a purchase
//! unique per member.
//!
//! ## What is tested
//! `Economy::create_purchase`, `confirm_payment`, `checkout` and `payment_provider_name` (src/purchases.rs,
//! src/payments.rs, src/limit.rs, src/test_budget.rs): every refusal with its error code, prices, idempotency, and the
//! limit under concurrent purchases.
//!
//! ## How
//! Each test gets a fresh database with the demo collection and a fan ready to buy (`common::setup`). The state that a
//! rule depends on is then changed directly in SQL (limit, exclusion date, case status…) and the expected
//! `ErrorCode` checked. Races are real: several purchases are spawned on the multi-connection pool at the same time.

mod common;

use common::{code, key, setup, setup_with};
use economy::payments::payment_provider_name;
use economy::purchases::CreatePurchase;
use economy::{ErrorCode, Settings};
use test_support::{create_user, NewUser};

/// A member whose age is not verified cannot buy (AGE_NOT_VERIFIED).
#[tokio::test]
async fn rejects_a_user_whose_age_is_not_verified() {
    let ctx = setup().await;
    let minor = create_user(ctx.pool(), NewUser { email: "x@test.local", username: "x", withdrawal_waived: true, ..Default::default() }).await;
    ctx.eco.set_client_seed(&minor, "minor-seed").await.unwrap();
    let k = key();
    let buy = CreatePurchase { user_id: &minor, ..ctx.purchase(1, &k) };
    assert_eq!(code(ctx.eco.create_purchase(buy).await), ErrorCode::AGE_NOT_VERIFIED);
}

/// With the `ageVerification` flag off (no verification provider yet), the same member can buy.
#[tokio::test]
async fn skips_the_age_check_while_the_age_verification_flag_is_off() {
    let ctx = setup().await;
    ctx.set_flag("ageVerification", false).await;
    let minor = create_user(ctx.pool(), NewUser { email: "x@test.local", username: "x", withdrawal_waived: true, ..Default::default() }).await;
    ctx.eco.set_client_seed(&minor, "minor-seed").await.unwrap();
    let k = key();
    assert!(ctx.eco.create_purchase(CreatePurchase { user_id: &minor, ..ctx.purchase(1, &k) }).await.is_ok());
}

/// Only 1 or 10 cases can be bought at once (INVALID_QUANTITY).
#[tokio::test]
async fn rejects_a_quantity_other_than_1_or_10() {
    let ctx = setup().await;
    let k = key();
    assert_eq!(code(ctx.eco.create_purchase(ctx.purchase(3, &k)).await), ErrorCode::INVALID_QUANTITY);
}

/// 1 case costs the unit price (2.99 €), 10 the bundle price (26.90 €); a new purchase is PENDING, kind CASES.
#[tokio::test]
async fn uses_the_unit_price_or_the_bundle_price() {
    let ctx = setup().await;
    let (k1, k10) = (key(), key());
    let one = ctx.eco.create_purchase(ctx.purchase(1, &k1)).await.unwrap();
    let ten = ctx.eco.create_purchase(ctx.purchase(10, &k10)).await.unwrap();
    assert_eq!((one.amount_cents, ten.amount_cents), (299, 2690));
    assert_eq!((one.status.as_str(), one.kind.as_str(), one.provider.as_str()), ("PENDING", "CASES", "mock"));
}

/// Three simultaneous requests with the same key create one purchase; reusing the key for another quantity is a conflict.
#[tokio::test]
async fn is_idempotent_same_key_same_purchase_even_in_parallel() {
    let ctx = setup().await;
    let k = key();
    let tasks: Vec<_> = (0..3)
        .map(|_| {
            let (eco, user, slug, k) = (ctx.eco.clone(), ctx.user.clone(), ctx.demo.case_slug.clone(), k.clone());
            tokio::spawn(async move {
                eco.create_purchase(CreatePurchase { user_id: &user, case_slug: &slug, quantity: 1, idempotency_key: &k, provider: "mock" }).await
            })
        })
        .collect();
    let mut ids = Vec::new();
    for t in tasks {
        ids.push(t.await.unwrap().unwrap().id);
    }
    ids.dedup();
    assert_eq!(ids.len(), 1);
    assert_eq!(ctx.count("Purchase", "").await, 1);
    assert_eq!(code(ctx.eco.create_purchase(ctx.purchase(10, &k)).await), ErrorCode::IDEMPOTENCY_CONFLICT);
}

/// The key must be 8 to 128 characters from A-Z a-z 0-9 _ - (IDEMPOTENCY_CONFLICT).
#[tokio::test]
async fn rejects_a_malformed_idempotency_key() {
    let ctx = setup().await;
    for bad in ["short", "has spaces in it", &"x".repeat(129)] {
        assert_eq!(code(ctx.eco.create_purchase(ctx.purchase(1, bad)).await), ErrorCode::IDEMPOTENCY_CONFLICT);
    }
}

/// Six simultaneous 2.99 € purchases under a 10 € limit: exactly three go through (the user row is locked), the others get SPEND_LIMIT_REACHED.
#[tokio::test]
async fn applies_the_weekly_spending_limit_even_in_parallel() {
    let ctx = setup().await;
    ctx.exec(&format!(r#"UPDATE "User" SET "weeklySpendLimitCents" = 1000 WHERE "id" = '{}'"#, ctx.user)).await;
    let tasks: Vec<_> = (0..6)
        .map(|_| {
            let (eco, user, slug) = (ctx.eco.clone(), ctx.user.clone(), ctx.demo.case_slug.clone());
            tokio::spawn(async move {
                let k = key();
                eco.create_purchase(CreatePurchase { user_id: &user, case_slug: &slug, quantity: 1, idempotency_key: &k, provider: "mock" }).await
            })
        })
        .collect();
    let (mut ok, mut refused) = (0, Vec::new());
    for t in tasks {
        match t.await.unwrap() {
            Ok(_) => ok += 1,
            Err(e) => refused.push(e.code()),
        }
    }
    // 3 × €2.99 = €8.97 ≤ €10; the 4th would exceed it.
    assert_eq!(ok, 3);
    assert!(refused.iter().all(|c| *c == Some(ErrorCode::SPEND_LIMIT_REACHED)));
}

/// A raised limit is pending until its date: before it the old limit applies, after it the new one is applied and the pending value cleared.
#[tokio::test]
async fn a_raised_limit_only_applies_once_its_cooling_off_delay_is_over() {
    let ctx = setup().await;
    let set = |pending_at: &str| {
        format!(
            r#"UPDATE "User" SET "weeklySpendLimitCents" = 100, "pendingWeeklySpendLimitCents" = 10000, "pendingLimitAt" = {pending_at} WHERE "id" = '{}'"#,
            ctx.user
        )
    };
    ctx.exec(&set("now() + interval '1 hour'")).await;
    let k = key();
    assert_eq!(code(ctx.eco.create_purchase(ctx.purchase(1, &k)).await), ErrorCode::SPEND_LIMIT_REACHED);

    ctx.exec(&set("now() - interval '1 hour'")).await;
    assert!(ctx.eco.create_purchase(ctx.purchase(1, &k)).await.is_ok());
    let (limit, pending): (Option<i32>, Option<i32>) =
        sqlx::query_as(r#"SELECT "weeklySpendLimitCents", "pendingWeeklySpendLimitCents" FROM "User" WHERE "id" = $1"#)
            .bind(&ctx.user)
            .fetch_one(ctx.pool())
            .await
            .unwrap();
    assert_eq!((limit, pending), (Some(10000), None));
}

/// Without the waiver of the right of withdrawal (immediate delivery), no purchase (WITHDRAWAL_WAIVER_REQUIRED).
#[tokio::test]
async fn requires_the_withdrawal_waiver_before_the_first_purchase() {
    let ctx = setup().await;
    ctx.exec(&format!(r#"UPDATE "User" SET "withdrawalWaivedAt" = NULL WHERE "id" = '{}'"#, ctx.user)).await;
    let k = key();
    assert_eq!(code(ctx.eco.create_purchase(ctx.purchase(1, &k)).await), ErrorCode::WITHDRAWAL_WAIVER_REQUIRED);
}

/// During a self-exclusion, no purchase (SELF_EXCLUDED); once its date has passed, purchases work again.
#[tokio::test]
async fn refuses_a_self_excluded_member_until_the_end_of_the_exclusion() {
    let ctx = setup().await;
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() + interval '1 day' WHERE "id" = '{}'"#, ctx.user)).await;
    let k = key();
    assert_eq!(code(ctx.eco.create_purchase(ctx.purchase(1, &k)).await), ErrorCode::SELF_EXCLUDED);
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() - interval '1 second' WHERE "id" = '{}'"#, ctx.user)).await;
    assert!(ctx.eco.create_purchase(ctx.purchase(1, &k)).await.is_ok());
}

/// A member who has not chosen their client seed yet cannot buy (CLIENT_SEED_REQUIRED).
#[tokio::test]
async fn requires_a_client_seed_chosen_after_the_hash() {
    let ctx = setup().await;
    let other = test_support::create_fan(ctx.pool(), "o@test.local", "o").await;
    let k = key();
    assert_eq!(code(ctx.eco.create_purchase(CreatePurchase { user_id: &other, ..ctx.purchase(1, &k) }).await), ErrorCode::CLIENT_SEED_REQUIRED);
}

/// Unknown case: NOT_FOUND. Case inactive, collection not LIVE or creator inactive: CASE_UNAVAILABLE. The creator buying their own case: OWN_CASE.
#[tokio::test]
async fn refuses_unknown_and_unavailable_cases_and_the_creators_own_case() {
    let ctx = setup().await;
    let k = key();
    assert_eq!(code(ctx.eco.create_purchase(CreatePurchase { case_slug: "nope", ..ctx.purchase(1, &k) }).await), ErrorCode::NOT_FOUND);

    for (break_it, fix_it) in [
        (r#"UPDATE "Case" SET "active" = false"#, r#"UPDATE "Case" SET "active" = true"#),
        (r#"UPDATE "Series" SET "status" = 'SUSPENDED'"#, r#"UPDATE "Series" SET "status" = 'LIVE'"#),
        (r#"UPDATE "Creator" SET "active" = false"#, r#"UPDATE "Creator" SET "active" = true"#),
    ] {
        ctx.exec(break_it).await;
        assert_eq!(code(ctx.eco.create_purchase(ctx.purchase(1, &k)).await), ErrorCode::CASE_UNAVAILABLE, "{break_it}");
        ctx.exec(fix_it).await;
    }

    let creator = ctx.demo.creator_user_id.clone();
    ctx.exec(&format!(r#"UPDATE "User" SET "withdrawalWaivedAt" = now() WHERE "id" = '{creator}'"#)).await;
    ctx.eco.set_client_seed(&creator, "creator-seed").await.unwrap();
    assert_eq!(code(ctx.eco.create_purchase(CreatePurchase { user_id: &creator, ..ctx.purchase(1, &k) }).await), ErrorCode::OWN_CASE);
}

/// With TEST_BUDGET=1, a mock purchase is paid from the play budget: refused (402) when too low, debited otherwise.
#[tokio::test]
async fn test_budget_pays_mock_purchases_and_refuses_beyond_it() {
    let ctx = setup_with(Settings::development().with("TEST_BUDGET", "1")).await;
    let k = key();
    let refused = ctx.eco.create_purchase(ctx.purchase(1, &k)).await;
    assert_eq!(code(refused), ErrorCode::TEST_BUDGET_INSUFFICIENT);
    assert_eq!(ErrorCode::TEST_BUDGET_INSUFFICIENT.status(), 402);

    ctx.exec(&format!(r#"UPDATE "User" SET "testBudgetCents" = 500 WHERE "id" = '{}'"#, ctx.user)).await;
    ctx.eco.create_purchase(ctx.purchase(1, &k)).await.unwrap();
    let left: i32 = sqlx::query_scalar(r#"SELECT "testBudgetCents" FROM "User" WHERE "id" = $1"#).bind(&ctx.user).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(left, 201);
}

/// The mock provider works in development, and in production only as play money (TEST_BUDGET=1 or unlimited); no provider configured: PAYMENT_PROVIDER_UNAVAILABLE.
#[test]
fn mock_payments_are_refused_in_production_unless_they_are_play_money() {
    let prod = |test_budget: Option<&str>| match test_budget {
        Some(v) => Settings::development().with("NODE_ENV", "production").with("TEST_BUDGET", v),
        None => Settings::development().with("NODE_ENV", "production"),
    };
    assert_eq!(payment_provider_name(&Settings::development()).unwrap(), "mock");
    assert_eq!(payment_provider_name(&prod(None)).unwrap_err().code(), Some(ErrorCode::PAYMENT_PROVIDER_UNAVAILABLE));
    assert_eq!(payment_provider_name(&prod(Some("1"))).unwrap(), "mock");
    assert_eq!(payment_provider_name(&prod(Some("unlimited"))).unwrap(), "mock");
    let none = Settings::development().without("PAYMENT_PROVIDER");
    assert_eq!(payment_provider_name(&none).unwrap_err().code(), Some(ErrorCode::PAYMENT_PROVIDER_UNAVAILABLE));
}

/// A FAILED purchase cannot be confirmed by a (late) webhook: PURCHASE_NOT_PAID, "Purchase is FAILED".
#[tokio::test]
async fn a_failed_purchase_can_not_be_confirmed() {
    let ctx = setup().await;
    let k = key();
    let p = ctx.eco.create_purchase(ctx.purchase(1, &k)).await.unwrap();
    ctx.exec(&format!(r#"UPDATE "Purchase" SET "status" = 'FAILED' WHERE "id" = '{}'"#, p.id)).await;
    let err = ctx.eco.confirm_payment(&p.id, "ref").await.unwrap_err();
    assert_eq!(err.code(), Some(ErrorCode::PURCHASE_NOT_PAID));
    assert!(err.to_string().contains("Purchase is FAILED"));
}

/// The mock checkout confirms the payment at once: draws are dealt, the purchase is FULFILLED with reference mock_<id>.
#[tokio::test]
async fn checkout_with_the_mock_provider_deals_the_draws_at_once() {
    let ctx = setup().await;
    let k = key();
    let p = ctx.eco.create_purchase(ctx.purchase(10, &k)).await.unwrap();
    match ctx.eco.checkout(&p).await.unwrap() {
        economy::payments::CheckoutResult::Fulfilled(r) => assert_eq!(r.openings.len(), 10),
        other => panic!("expected draws, got {other:?}"),
    }
    let (status, provider_ref): (String, Option<String>) =
        sqlx::query_as(r#"SELECT "status"::text, "providerRef" FROM "Purchase" WHERE "id" = $1"#).bind(&p.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((status.as_str(), provider_ref), ("FULFILLED", Some(format!("mock_{}", p.id))));
}
