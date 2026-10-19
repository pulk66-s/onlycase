//! # Feature: spending alerts by email
//!
//! After each payment, the member is emailed when their spending of the last 7 days crosses an alert level: 80 % of
//! their weekly limit (NEAR_LIMIT), the limit itself (LIMIT_REACHED), or 100 € when they have no limit (HIGH_SPEND).
//! Each level is sent at most once per 7 days, only while the member keeps alerts on (`PUT /api/me/alerts`), never to a
//! deleted account, and a raised limit whose cooling-off delay is over is applied first.
//!
//! ## What is tested
//! `check_spend_alert` and `set_spend_alert_emails` (src/spend_alerts.rs), through real payments (`confirm_payment`
//! runs it) and directly: the 3 tests of `src/server/spend-alerts.test.ts`, then every level and rule.
//!
//! ## How
//! Purchases paid with the mock provider; emails read from the memory transport; the alert journal (`SpendAlert`)
//! and the limits written and read in SQL.

mod common;

use common::{setup, Ctx};
use economy::spend_alert::spend_alert_level;
use economy::spend_alerts::{check_spend_alert, set_spend_alert_emails};
use platform::mail_transport::OutgoingMail;

fn alerts(ctx: &Ctx) -> Vec<OutgoingMail> {
    ctx.eco.platform().mailer.sent().into_iter().filter(|m| m.subject.contains("Spending alert") || m.subject.contains("Alerte")).collect()
}

async fn limit(ctx: &Ctx, cents: i32) {
    ctx.exec(&format!(r#"UPDATE "User" SET "weeklySpendLimitCents" = {cents} WHERE "id" = '{}'"#, ctx.user)).await;
}

/* ---------- Ported from spend-alerts.test.ts ---------- */

/// 70 % of the limit: nothing; 80 %: NEAR_LIMIT; 100 %: LIMIT_REACHED.
#[test]
fn warns_at_80_percent_of_the_limit_then_when_it_is_reached() {
    assert_eq!(spend_alert_level(700, Some(1000)), None);
    assert_eq!(spend_alert_level(800, Some(1000)), Some("NEAR_LIMIT"));
    assert_eq!(spend_alert_level(1000, Some(1000)), Some("LIMIT_REACHED"));
}

/// Without a limit, 99.99 €: nothing, 100 €: HIGH_SPEND; a paused account (limit 0): nothing.
#[test]
fn warns_about_high_spending_without_a_limit_and_ignores_a_paused_account() {
    assert_eq!(spend_alert_level(9_999, None), None);
    assert_eq!(spend_alert_level(10_000, None), Some("HIGH_SPEND"));
    assert_eq!(spend_alert_level(0, Some(0)), None);
}

/// Limit = two cases: the first purchase (50 %) sends nothing, the second (100 %) one "reached" email; checking again
/// within the week sends nothing; with alerts off, nothing either.
#[tokio::test]
async fn emails_once_per_level_and_week_and_not_when_alerts_are_off() {
    let ctx = setup().await;
    limit(&ctx, 299 * 2).await;
    ctx.buy_and_open(1).await;
    assert!(alerts(&ctx).is_empty());
    ctx.buy_and_open(1).await;
    assert_eq!(alerts(&ctx).len(), 1);
    assert!(alerts(&ctx)[0].text.contains("reached"));
    check_spend_alert(ctx.eco.platform(), &ctx.user).await.unwrap();
    assert_eq!(alerts(&ctx).len(), 1);

    ctx.exec(r#"DELETE FROM "SpendAlert""#).await;
    set_spend_alert_emails(ctx.eco.platform(), &ctx.user, false).await.unwrap();
    check_spend_alert(ctx.eco.platform(), &ctx.user).await.unwrap();
    assert_eq!(alerts(&ctx).len(), 1);
}

/* ---------- Every level and rule ---------- */

/// 3 cases under a 10 € limit (89.7 %): one NEAR_LIMIT email ("close to your weekly limit"), recorded in the journal;
/// the 4th case is refused by the limit itself, so no LIMIT_REACHED.
#[tokio::test]
async fn near_the_limit_one_warning_is_sent() {
    let ctx = setup().await;
    limit(&ctx, 1000).await;
    for _ in 0..3 {
        ctx.buy_and_open(1).await;
    }
    let sent = alerts(&ctx);
    assert_eq!(sent.len(), 1);
    assert!(sent[0].text.contains("close to your weekly limit"), "{}", sent[0].text);
    assert_eq!(ctx.count("SpendAlert", r#""level" = 'NEAR_LIMIT'"#).await, 1);
}

/// NEAR_LIMIT then LIMIT_REACHED in the same week: two different levels, two emails.
#[tokio::test]
async fn each_level_is_sent_once_in_the_week() {
    let ctx = setup().await;
    limit(&ctx, 299 * 5).await;
    for _ in 0..5 {
        ctx.buy_and_open(1).await;
    }
    let levels: Vec<String> = sqlx::query_scalar(r#"SELECT "level" FROM "SpendAlert" ORDER BY "createdAt""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(levels, vec!["NEAR_LIMIT", "LIMIT_REACHED"]);
    assert_eq!(alerts(&ctx).len(), 2);
}

/// Without a limit, 4 bundles (107.60 €) send one HIGH_SPEND email ("you have not set a spending limit").
#[tokio::test]
async fn high_spending_without_a_limit_is_reported() {
    let ctx = setup().await;
    for _ in 0..4 {
        ctx.buy_and_open(10).await;
    }
    let sent = alerts(&ctx);
    assert_eq!(sent.len(), 1);
    assert!(sent[0].text.contains("have not set a spending limit"), "{}", sent[0].text);
}

/// The same level is sent again once the previous one is more than 7 days old.
#[tokio::test]
async fn the_same_level_is_sent_again_after_seven_days() {
    let ctx = setup().await;
    limit(&ctx, 299).await;
    ctx.buy_and_open(1).await;
    assert_eq!(alerts(&ctx).len(), 1);
    ctx.exec(r#"UPDATE "SpendAlert" SET "createdAt" = now() - interval '7 days 1 minute'"#).await;
    check_spend_alert(ctx.eco.platform(), &ctx.user).await.unwrap();
    assert_eq!(alerts(&ctx).len(), 2);
}

/// A deleted account gets nothing; a raised limit past its delay is applied before the level is computed.
#[tokio::test]
async fn deleted_accounts_get_nothing_and_due_limits_apply_first() {
    let ctx = setup().await;
    ctx.buy_and_open(1).await;
    ctx.exec(&format!(
        r#"UPDATE "User" SET "weeklySpendLimitCents" = 299, "pendingWeeklySpendLimitCents" = 100000, "pendingLimitAt" = now() - interval '1 minute' WHERE "id" = '{}'"#,
        ctx.user
    ))
    .await;
    check_spend_alert(ctx.eco.platform(), &ctx.user).await.unwrap();
    assert!(alerts(&ctx).is_empty(), "the raised limit applies: 2.99 € of 1 000 € is no alert");
    limit(&ctx, 299).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "deletedAt" = now() WHERE "id" = '{}'"#, ctx.user)).await;
    check_spend_alert(ctx.eco.platform(), &ctx.user).await.unwrap();
    assert!(alerts(&ctx).is_empty());
    check_spend_alert(ctx.eco.platform(), "nobody").await.unwrap();
}

/// The alert is written in the member's language.
#[tokio::test]
async fn the_alert_is_in_the_members_language() {
    let ctx = setup().await;
    ctx.exec(&format!(r#"UPDATE "User" SET "locale" = 'fr', "weeklySpendLimitCents" = 299 WHERE "id" = '{}'"#, ctx.user)).await;
    ctx.buy_and_open(1).await;
    let sent = ctx.eco.platform().mailer.sent();
    let alert = sent.iter().find(|m| !m.subject.contains("OC-")).expect("an alert");
    assert!(!alert.text.contains("You have reached"), "{}", alert.text);
}

/// Turning alerts off on an unknown account is an internal error (Prisma's update of a missing row).
#[tokio::test]
async fn turning_alerts_off_needs_an_account() {
    let ctx = setup().await;
    assert!(set_spend_alert_emails(ctx.eco.platform(), "nobody", false).await.unwrap_err().code().is_none());
}
