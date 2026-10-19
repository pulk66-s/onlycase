//! # Feature: a creator's sales dashboard
//!
//! Over the last N days, against the N days before: revenue (paid purchases only: crafts, subscriptions credits,
//! streak and referral openings are free), the creator's indicative share (`revenueShareBps`, rounded down), purchases,
//! openings, average basket, the audience (buyers, new buyers in the period, repeat rate, completed collections), a
//! zero-filled per-day curve (UTC days) and the 5 best sellers. Only for creators.
//!
//! ## What is tested
//! `creator_dashboard::creator_dashboard` (src/creator_dashboard.rs): the test of `src/server/dashboard.test.ts`
//! (creator part), then the previous period, the trends, free openings and the best-seller order.
//!
//! ## How
//! The demo collection and real purchases through the economy service; dates moved back in SQL to fill the previous
//! period. (The admin dashboard of the same TS file belongs to the moderation service.)

mod common;

use catalog::creator_dashboard::creator_dashboard;
use common::*;
use platform::ErrorCode;
use test_support::create_demo_series;

/// Port of "sums paid sales only, with the creator's share, audience and a zero-filled curve".
#[tokio::test]
async fn sums_paid_sales_with_share_audience_and_a_zero_filled_curve() {
    let ctx = setup().await;
    let demo = create_demo_series(&ctx.p.pool, "", None).await;
    let (a, b) = (new_user(&ctx.p, "ann@test.local", "ann").await, new_user(&ctx.p, "bob@test.local", "bob").await);
    open(&ctx, 1, "golden-hour", &a).await.unwrap();
    open(&ctx, 1, "golden-hour", &a).await.unwrap();
    open(&ctx, 10, "golden-hour", &b).await.unwrap();
    let d = creator_dashboard(&ctx.p, &demo.creator_user_id, 30).await.unwrap();
    assert_eq!(d.purchases, 3);
    assert_eq!(d.revenue_cents, 299 * 2 + 2690);
    assert_eq!(d.share_cents, (d.revenue_cents * 8000) / 10_000);
    assert_eq!(d.openings, 12);
    assert_eq!((d.audience.buyers, d.audience.new_buyers, d.audience.repeat_rate), (2, 2, 0.5));
    assert_eq!(d.daily_revenue.len(), 30);
    assert_eq!(d.daily_revenue.last().unwrap().value, d.revenue_cents as f64);
    assert!(d.daily_revenue[..29].iter().all(|x| x.value == 0.0));
    assert_eq!(d.daily_purchases.last().unwrap().value, 3.0);
    assert_eq!(d.best_sellers[0].purchases, 3);
    assert_eq!(d.best_sellers[0].name, "Golden Hour · Case Golden Hour");
    assert_eq!(d.revenue_trend, None);
    assert_eq!(d.average_basket_cents, ((299.0 * 2.0 + 2690.0) / 3.0_f64).round() as i64);
    let json = serde_json::to_value(&d).unwrap();
    assert_eq!(json["revenueTrend"], serde_json::Value::Null);
    assert_eq!(json["dailyRevenue"][0]["value"], 0);
}

/// Port of "is for creators only".
#[tokio::test]
async fn is_for_creators_only() {
    let ctx = setup().await;
    assert_eq!(code(creator_dashboard(&ctx.p, &ctx.buyer, 30).await), ErrorCode::CREATOR_REQUIRED);
}

/// Sales of the previous period feed the trends; free openings (shards craft) add openings but no revenue; an old buyer
/// is not "new"; completions are counted.
#[tokio::test]
async fn previous_period_trends_free_openings_and_completions() {
    let ctx = setup().await;
    let demo = create_demo_series(&ctx.p.pool, "", None).await;
    let a = new_user(&ctx.p, "ann@test.local", "ann").await;
    open(&ctx, 1, "golden-hour", &a).await.unwrap();
    open(&ctx, 1, "golden-hour", &a).await.unwrap();
    // Both purchases (and their openings) happened 40 days ago: previous period.
    exec(&ctx, r#"UPDATE "Purchase" SET "createdAt" = now() - interval '40 days'"#).await;
    exec(&ctx, r#"ALTER TABLE "Opening" DISABLE TRIGGER "Opening_append_only""#).await;
    exec(&ctx, r#"UPDATE "Opening" SET "createdAt" = now() - interval '40 days'"#).await;
    exec(&ctx, r#"ALTER TABLE "Opening" ENABLE TRIGGER "Opening_append_only""#).await;
    open(&ctx, 1, "golden-hour", &a).await.unwrap();
    open(&ctx, 1, "golden-hour", &a).await.unwrap();
    open(&ctx, 1, "golden-hour", &a).await.unwrap();
    // A craft: an opening, but no sale.
    exec(&ctx, &format!(r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES ('{a}', '{}', 500) ON CONFLICT ("userId", "seriesId") DO UPDATE SET "balance" = 500"#, demo.series_id)).await;
    economy::Economy::new(ctx.p.clone()).craft_case(&a, "golden-hour", "craft-key-123").await.unwrap();
    exec(&ctx, &format!(r#"INSERT INTO "SeriesCompletion" ("userId", "seriesId") VALUES ('{a}', '{}')"#, demo.series_id)).await;

    let d = creator_dashboard(&ctx.p, &demo.creator_user_id, 30).await.unwrap();
    assert_eq!((d.purchases, d.revenue_cents, d.openings), (3, 897, 4));
    assert_eq!(d.purchases_trend, Some(0.5)); // 3 against 2
    assert_eq!(d.revenue_trend, Some((897.0 - 598.0) / 598.0));
    assert_eq!(d.openings_trend, Some(1.0)); // 4 against 2
    assert_eq!((d.audience.buyers, d.audience.new_buyers, d.audience.repeat_rate, d.audience.completions), (1, 0, 1.0, 1));
    // A shorter window.
    let week = creator_dashboard(&ctx.p, &demo.creator_user_id, 7).await.unwrap();
    assert_eq!((week.days, week.daily_revenue.len(), week.purchases_trend), (7, 7, None));
}

/// Best sellers: by revenue, 5 at most, named "collection · drop".
#[tokio::test]
async fn best_sellers_by_revenue_five_at_most() {
    let ctx = setup().await;
    let demo = create_demo_series(&ctx.p.pool, "", None).await;
    for i in 0..6 {
        exec(&ctx, &format!(
            r#"INSERT INTO "Case" ("id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "drawConfig")
               SELECT 'k{i}', "seriesId", 'drop-{i}', 'Drop {i}', {}, 9000, "drawConfig" FROM "Case" WHERE "id" = '{}'"#, 100 + i * 100, demo.case_id
        )).await;
    }
    let a = new_user(&ctx.p, "ann@test.local", "ann").await;
    for i in 0..6 {
        open(&ctx, 1, &format!("drop-{i}"), &a).await.unwrap();
    }
    let d = creator_dashboard(&ctx.p, &demo.creator_user_id, 30).await.unwrap();
    let names: Vec<&str> = d.best_sellers.iter().map(|b| b.name.as_str()).collect();
    assert_eq!(names, vec!["Golden Hour · Drop 5", "Golden Hour · Drop 4", "Golden Hour · Drop 3", "Golden Hour · Drop 2", "Golden Hour · Drop 1"]);
    assert_eq!(d.best_sellers[0].revenue_cents, 600);
}
