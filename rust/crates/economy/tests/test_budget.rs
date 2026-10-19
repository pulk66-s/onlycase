//! # Feature: the play-money budget of the closed beta
//!
//! With `TEST_BUDGET=1`, "mock" purchases stop being unlimited money: each account pays them from a budget granted by
//! the super admin on a justified request (1 € to 1 000 €, 10 to 500 characters of justification, one pending request
//! at a time). The super admin approves (the amount is credited) or refuses, once and for all, with an optional note.
//! Without the variable the budget doesn't exist (requests are NOT_FOUND). In production, "mock" is only accepted as
//! play money (`TEST_BUDGET=1` or `unlimited`), and such purchases get no invoice, receipt or spending alert.
//!
//! ## What is tested
//! `get_test_budget`, `request_test_budget`, `list_budget_requests`, `pending_budget_count`, `decide_budget_request`
//! (src/test_budget.rs), the charge inside a purchase, and `payment_provider_name` / `checkout` in production: the 8
//! tests of `src/server/test-budget.test.ts`, then the boundaries, the admin listing and the races.
//!
//! ## How
//! A fan ready to buy with `TEST_BUDGET=1` in the settings (`setup_with`), state written in SQL; the super admin is
//! checked through `platform::auth::require_super_admin` with a real session cookie.

mod common;

use axum::http::{header, HeaderMap, HeaderValue};
use common::{code, key, setup_with, Ctx};
use economy::payments::{payment_provider_name, CheckoutResult};
use economy::purchases::CreatePurchase;
use economy::test_budget::*;
use economy::{ErrorCode, Settings};
use serde_json::json;
use test_support::{create_session, create_user, now, NewUser};

fn budget() -> Settings {
    Settings::development().with("TEST_BUDGET", "1")
}

async fn buy(ctx: &Ctx, provider: &str) -> economy::Result<economy::purchases::Purchase> {
    let k = key();
    ctx.eco.create_purchase(CreatePurchase { provider, ..ctx.purchase(1, &k) }).await
}

async fn balance(ctx: &Ctx) -> i32 {
    sqlx::query_scalar(r#"SELECT "testBudgetCents" FROM "User" WHERE "id" = $1"#).bind(&ctx.user).fetch_one(ctx.pool()).await.unwrap()
}

/* ---------- Ported from test-budget.test.ts ---------- */

/// Without TEST_BUDGET, mock purchases go through, the budget reads `{ enabled: false }` and requests are NOT_FOUND.
#[tokio::test]
async fn stays_unlimited_when_the_flag_is_off() {
    let ctx = setup_with(Settings::development()).await;
    let p = ctx.eco.platform();
    assert_eq!(buy(&ctx, "mock").await.unwrap().status, "PENDING");
    assert_eq!(serde_json::to_value(get_test_budget(p, &ctx.user).await.unwrap()).unwrap(), json!({ "enabled": false }));
    assert_eq!(code(request_test_budget(p, &ctx.user, 1000.0, "I want to test the bundle").await), ErrorCode::NOT_FOUND);
}

/// Without budget the mock purchase is refused (402); a 50 € request can't be doubled while pending; approving it
/// credits 50 €, it can't be decided again, and the next purchase is paid from it.
#[tokio::test]
async fn refuses_a_mock_purchase_without_budget_then_pays_from_the_approved_budget() {
    let ctx = setup_with(budget()).await;
    let p = ctx.eco.platform();
    assert_eq!(code(buy(&ctx, "mock").await), ErrorCode::TEST_BUDGET_INSUFFICIENT);
    let req = request_test_budget(p, &ctx.user, 5000.0, "Testing the pity on golden hour").await.unwrap();
    assert_eq!(code(request_test_budget(p, &ctx.user, 1000.0, "A second one at once").await), ErrorCode::BUDGET_REQUEST_PENDING);
    assert_eq!(decide_budget_request(p, &req.id, true, Some("ok")).await.unwrap(), Decision { balance_cents: 5000 });
    assert_eq!(code(decide_budget_request(p, &req.id, false, None).await), ErrorCode::BUDGET_REQUEST_DECIDED);
    buy(&ctx, "mock").await.unwrap();
    assert_eq!(balance(&ctx).await, 5000 - 299);
}

/// A 5-character justification or a 100 000 € request is INVALID_INPUT; a refused request credits nothing and shows as
/// REJECTED with its note.
#[tokio::test]
async fn validates_the_request_and_credits_nothing_on_refusal() {
    let ctx = setup_with(budget()).await;
    let p = ctx.eco.platform();
    assert_eq!(code(request_test_budget(p, &ctx.user, 1000.0, "short").await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(request_test_budget(p, &ctx.user, 10_000_000.0, "A justification long enough").await), ErrorCode::INVALID_INPUT);
    let req = request_test_budget(p, &ctx.user, 1000.0, "A justification long enough").await.unwrap();
    decide_budget_request(p, &req.id, false, Some("not now")).await.unwrap();
    assert_eq!(balance(&ctx).await, 0);
    let b = serde_json::to_value(get_test_budget(p, &ctx.user).await.unwrap()).unwrap();
    assert_eq!((b["balanceCents"].clone(), b["requests"][0]["status"].clone(), b["requests"][0]["reviewNote"].clone()), (json!(0), json!("REJECTED"), json!("not now")));
}

/// Another provider never touches the budget.
#[tokio::test]
async fn doesnt_touch_the_budget_for_other_providers() {
    let ctx = setup_with(budget()).await;
    assert!(buy(&ctx, "shards-like").await.is_ok());
    assert_eq!(balance(&ctx).await, 0);
}

fn cookie(token: &str) -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(header::COOKIE, HeaderValue::from_str(&format!("oc_session={token}")).unwrap());
    h
}

/// Without SUPER_ADMIN_EMAIL, an ADMIN is not the super admin (NOT_FOUND); the configured address is.
#[tokio::test]
async fn only_the_super_admin_decides_not_another_admin() {
    let ctx = setup_with(budget()).await;
    let admin = create_user(ctx.pool(), NewUser { email: "mod@test.local", username: "mod", email_verified: true, ..Default::default() }).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{admin}'"#)).await;
    let token = create_session(ctx.pool(), &admin, now() + chrono::Duration::days(1)).await;
    assert_eq!(code(platform::auth::require_super_admin(ctx.eco.platform(), &cookie(&token)).await), ErrorCode::NOT_FOUND);

    let boss_platform = platform::Platform::for_tests(ctx.pool().clone(), budget().with("SUPER_ADMIN_EMAIL", "boss@test.local"));
    let boss = create_user(ctx.pool(), NewUser { email: "boss@test.local", username: "boss", email_verified: true, ..Default::default() }).await;
    let token = create_session(ctx.pool(), &boss, now() + chrono::Duration::days(1)).await;
    assert_eq!(platform::auth::require_super_admin(&boss_platform, &cookie(&token)).await.unwrap().id, boss);
}

fn production(test_budget: Option<&str>) -> Settings {
    let s = Settings::development().with("NODE_ENV", "production").with("SEED_MASTER_KEY", &"1".repeat(64));
    match test_budget {
        Some(v) => s.with("TEST_BUDGET", v),
        None => s,
    }
}

/// In production the mock provider exists only with TEST_BUDGET=1.
#[test]
fn only_accepts_the_mock_provider_with_test_budget_in_production() {
    assert_eq!(payment_provider_name(&production(Some("1"))).unwrap(), "mock");
    assert_eq!(payment_provider_name(&production(None)).unwrap_err().code(), Some(ErrorCode::PAYMENT_PROVIDER_UNAVAILABLE));
}

/// TEST_BUDGET=unlimited in production: mock accepted, the case is opened, no budget is charged.
#[tokio::test]
async fn accepts_the_mock_provider_with_unlimited_play_money_without_charging_any_budget() {
    let ctx = setup_with(production(Some("unlimited"))).await;
    let provider = ctx.eco.payment_provider_name().unwrap();
    let purchase = buy(&ctx, provider).await.unwrap();
    assert!(matches!(ctx.eco.checkout(&purchase).await.unwrap(), CheckoutResult::Fulfilled(_)));
    assert_eq!(balance(&ctx).await, 0);
}

/// Play money in production: the case is opened, no invoice and no email (receipt, spending alert).
#[tokio::test]
async fn opens_the_case_without_an_invoice_receipt_or_spending_alert() {
    let ctx = setup_with(production(Some("1"))).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "testBudgetCents" = 5000 WHERE "id" = '{}'"#, ctx.user)).await;
    let purchase = buy(&ctx, ctx.eco.payment_provider_name().unwrap()).await.unwrap();
    assert!(matches!(ctx.eco.checkout(&purchase).await.unwrap(), CheckoutResult::Fulfilled(_)));
    assert_eq!(ctx.count("Invoice", "").await, 0);
    assert!(ctx.eco.platform().mailer.sent().is_empty());
    assert!(economy::test_budget::is_play_money(ctx.eco.settings(), "mock"));
    assert!(!economy::test_budget::is_play_money(ctx.eco.settings(), "shards"));
}

/* ---------- Boundaries and details ---------- */

/// From 1 € (100) to 1 000 € (100 000) in whole cents ("Ask for between 1 € and 1000 €."); the justification is
/// trimmed and must keep 10 to 500 characters ("Explain why you need this budget (10 to 500 characters).").
#[tokio::test]
async fn the_request_bounds() {
    let ctx = setup_with(budget()).await;
    let p = ctx.eco.platform();
    let ok = "Ten chars!";
    for bad in [99.0, 100_001.0, 150.5] {
        let err = request_test_budget(p, &ctx.user, bad, ok).await.unwrap_err();
        assert_eq!(err.message(), "Ask for between 1 € and 1000 €.", "{bad}");
    }
    for bad in ["   Nine chr   ".to_string(), "x".repeat(501)] {
        let err = request_test_budget(p, &ctx.user, 100.0, &bad).await.unwrap_err();
        assert_eq!(err.message(), "Explain why you need this budget (10 to 500 characters).");
    }
    let req = request_test_budget(p, &ctx.user, 100.0, &format!("  {ok}  ")).await.unwrap();
    assert_eq!((req.amount_cents, req.justification.as_str(), req.status.as_str(), req.review_note.clone()), (100, ok, "PENDING", None));
    decide_budget_request(p, &req.id, false, None).await.unwrap();
    assert!(request_test_budget(p, &ctx.user, 100_000.0, &"x".repeat(500)).await.is_ok());
}

/// Two simultaneous requests: exactly one is recorded, the other is BUDGET_REQUEST_PENDING.
#[tokio::test]
async fn two_simultaneous_requests_record_one() {
    let ctx = setup_with(budget()).await;
    let p = ctx.eco.platform();
    let (a, b) = tokio::join!(request_test_budget(p, &ctx.user, 500.0, "First request text"), request_test_budget(p, &ctx.user, 600.0, "Second request text"));
    assert_eq!([a.is_ok(), b.is_ok()].iter().filter(|ok| **ok).count(), 1);
    assert_eq!(ctx.count("BudgetRequest", "").await, 1);
}

/// Two simultaneous approvals of one request credit it once.
#[tokio::test]
async fn two_simultaneous_decisions_credit_once() {
    let ctx = setup_with(budget()).await;
    let p = ctx.eco.platform();
    let req = request_test_budget(p, &ctx.user, 700.0, "Please some budget").await.unwrap();
    let (a, b) = tokio::join!(decide_budget_request(p, &req.id, true, None), decide_budget_request(p, &req.id, true, None));
    assert_eq!([a.is_ok(), b.is_ok()].iter().filter(|ok| **ok).count(), 1);
    assert_eq!(balance(&ctx).await, 700);
}

/// Deciding an unknown request is NOT_FOUND; the note is trimmed, cut at 300 characters, and an empty one is none;
/// the review date is set.
#[tokio::test]
async fn deciding_records_the_note_and_the_date() {
    let ctx = setup_with(budget()).await;
    let p = ctx.eco.platform();
    assert_eq!(code(decide_budget_request(p, "nope", true, None).await), ErrorCode::NOT_FOUND);
    let req = request_test_budget(p, &ctx.user, 700.0, "Please some budget").await.unwrap();
    decide_budget_request(p, &req.id, true, Some(&format!("  {}  ", "n".repeat(400)))).await.unwrap();
    let (note, reviewed): (Option<String>, Option<chrono::NaiveDateTime>) =
        sqlx::query_as(r#"SELECT "reviewNote", "reviewedAt" FROM "BudgetRequest" WHERE "id" = $1"#).bind(&req.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(note.map(|n| n.len()), Some(300));
    assert!(reviewed.is_some());
    let req = request_test_budget(p, &ctx.user, 700.0, "Please some budget").await.unwrap();
    decide_budget_request(p, &req.id, false, Some("   ")).await.unwrap();
    let note: Option<String> = sqlx::query_scalar(r#"SELECT "reviewNote" FROM "BudgetRequest" WHERE "id" = $1"#).bind(&req.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(note, None);
}

/// The member sees their 20 latest requests, newest first, dates in ISO.
#[tokio::test]
async fn the_member_sees_their_twenty_latest_requests() {
    let ctx = setup_with(budget()).await;
    let p = ctx.eco.platform();
    for i in 0..22 {
        ctx.exec(&format!(
            r#"INSERT INTO "BudgetRequest" ("id", "userId", "amountCents", "justification", "status", "createdAt") VALUES ('r{i}', '{}', 100, 'old one {i}', 'REJECTED', now() - interval '{i} minutes')"#,
            ctx.user
        ))
        .await;
    }
    let b = serde_json::to_value(get_test_budget(p, &ctx.user).await.unwrap()).unwrap();
    let requests = b["requests"].as_array().unwrap();
    assert_eq!(requests.len(), 20);
    assert_eq!((requests[0]["id"].clone(), requests[19]["id"].clone()), (json!("r0"), json!("r19")));
    assert!(requests[0]["createdAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(requests[0]["reviewedAt"], json!(null));
}

/// The admin list filters by status: pending oldest first, decided newest first, with the requester's username, email
/// and balance; the pending count follows.
#[tokio::test]
async fn the_admin_list_filters_by_status_and_shows_the_requester() {
    let ctx = setup_with(budget()).await;
    let p = ctx.eco.platform();
    let other = test_support::create_fan(ctx.pool(), "o@test.local", "o").await;
    for (i, (user, status)) in [(&ctx.user, "PENDING"), (&other, "PENDING"), (&other, "APPROVED"), (&ctx.user, "APPROVED")].iter().enumerate() {
        ctx.exec(&format!(
            r#"INSERT INTO "BudgetRequest" ("id", "userId", "amountCents", "justification", "status", "createdAt") VALUES ('r{i}', '{user}', 100, 'justification', '{status}', now() + interval '{i} minutes')"#
        ))
        .await;
    }
    ctx.exec(&format!(r#"UPDATE "User" SET "testBudgetCents" = 42 WHERE "id" = '{other}'"#)).await;
    let pending = list_budget_requests(p, "PENDING").await.unwrap();
    assert_eq!(pending.iter().map(|r| r.request.id.as_str()).collect::<Vec<_>>(), vec!["r0", "r1"]);
    assert_eq!(serde_json::to_value(&pending[1].user).unwrap(), json!({ "username": "o", "email": "o@test.local", "balanceCents": 42 }));
    let approved = list_budget_requests(p, "APPROVED").await.unwrap();
    assert_eq!(approved.iter().map(|r| r.request.id.as_str()).collect::<Vec<_>>(), vec!["r3", "r2"]);
    assert!(list_budget_requests(p, "REJECTED").await.unwrap().is_empty());
    assert_eq!(pending_budget_count(p).await.unwrap(), 2);
}

/// A budget request emails the moderators (`review-alerts.test.ts`): kind BUDGET_REQUESTED, the member and the amount
/// in the subject, the justification quoted, a link to the budgets tab; sent in the background.
#[tokio::test]
async fn a_request_emails_the_moderators() {
    let ctx = setup_with(budget().with("APP_URL", "http://app.test")).await;
    let admin = create_user(ctx.pool(), NewUser { email: "admin@test.local", username: "admin", ..Default::default() }).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN', "locale" = 'fr' WHERE "id" = '{admin}'"#)).await;
    let p = ctx.eco.platform();
    request_test_budget(p, &ctx.user, 2500.0, "To test the legendary animations").await.unwrap();
    let mut sent = Vec::new();
    for _ in 0..300 {
        sent = p.mailer.sent();
        if !sent.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].to, "admin@test.local");
    assert_eq!(sent[0].subject, "Demande de budget de test de @fan : 25,00\u{a0}€");
    assert!(sent[0].text.contains("« To test the legendary animations »"));
    assert!(sent[0].text.ends_with("http://app.test/#admin=budgets"));
    // The log row is written right after the delivery.
    let mut kind = None;
    for _ in 0..300 {
        kind = sqlx::query_scalar::<_, String>(r#"SELECT "kind" FROM "EmailLog""#).fetch_optional(ctx.pool()).await.unwrap();
        if kind.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let kind = kind.unwrap();
    assert_eq!(kind, "BUDGET_REQUESTED");
}
