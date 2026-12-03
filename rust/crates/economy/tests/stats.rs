//! # Feature: published odds and a member's personal state on a case
//!
//! Each case page shows, without any personal data: the announced rates, the real long-term rates pity included
//! (simulated), the observed rates of all openings so far, the mean and distribution of openings needed for a
//! legendary (expected and observed), and an anonymous feed of the latest draws of the two rarest tiers. A signed-in
//! member also sees their own pity counters, the next legendary chance, their weekly spending and alert, and their
//! self-exclusion.
//!
//! ## What is tested
//! `get_case_stats`, `consolidated`, `histogram` and `get_user_case_state` (src/stats.rs).
//!
//! ## How
//! Real openings on the demo case (pity forced in SQL to obtain legendaries), a second demo case with pity disabled,
//! and state written in SQL for the member (limit, pending raise, exclusion). The exact simulated numbers are compared
//! with Node in `golden.rs`.

mod common;

use common::{code, setup};
use draw_engine::config::PityConfig;
use draw_engine::DrawConfig;
use economy::stats::{consolidated, get_case_stats, get_user_case_state, histogram};
use economy::ErrorCode;
use serde_json::{json, Value};

async fn case_config(ctx: &common::Ctx) -> Value {
    sqlx::query_scalar(r#"SELECT "drawConfig" FROM "Case" WHERE "id" = $1"#).bind(&ctx.demo.case_id).fetch_one(ctx.pool()).await.unwrap()
}

/// After a ×10: 10 openings counted over the rarities, the consolidated legendary rate is ~1.8 %, and the JSON holds no
/// member id (the TypeScript "public stats" test).
#[tokio::test]
async fn aggregates_draws_without_personal_data() {
    let ctx = setup().await;
    ctx.buy_and_open(10).await;
    let stats = get_case_stats(ctx.eco.platform(), &ctx.demo.case_slug, None).await.unwrap();
    assert_eq!(stats.total_openings, 10);
    assert_eq!(stats.rarities.iter().map(|r| r.observed_count).sum::<i64>(), 10);
    let legendary = stats.rarities.iter().find(|r| r.key == "LEGENDARY").unwrap();
    assert!((legendary.consolidated_rate - 0.018).abs() < 0.005);
    assert!(!serde_json::to_string(&stats).unwrap().contains(&ctx.user));
}

/// The JSON shape of the case page: case, pity (as configured), per rarity announced / consolidated / observed rates,
/// legendary mean and histograms (buckets of 5 up to 90).
#[tokio::test]
async fn the_stats_have_the_shape_of_the_case_page() {
    let ctx = setup().await;
    let stats = serde_json::to_value(get_case_stats(ctx.eco.platform(), &ctx.demo.case_slug, None).await.unwrap()).unwrap();
    assert_eq!(stats["case"], json!({ "slug": ctx.demo.case_slug, "name": "Case Golden Hour" }));
    assert_eq!(stats["pity"], json!({ "softStart": 75, "softStep": 0.06, "hard": 90, "rareEvery": 10 }));
    assert_eq!(stats["rarities"][0]["key"], "COMMON");
    assert_eq!(stats["rarities"][0]["baseRate"], 0.6);
    assert_eq!(stats["rarities"][0]["observedRate"], Value::Null, "no opening yet");
    assert_eq!(stats["totalOpenings"], 0);
    assert_eq!(stats["legendary"]["maxDraws"], 90);
    assert_eq!(stats["legendary"]["observedHistogram"], Value::Null, "no legendary yet");
    let expected = stats["legendary"]["expectedHistogram"].as_array().unwrap();
    assert_eq!(expected.len(), 18);
    assert_eq!((expected[0]["from"].clone(), expected[0]["to"].clone(), expected[17]["to"].clone()), (json!(1), json!(5), json!(90)));
    let shares: f64 = expected.iter().map(|b| b["share"].as_f64().unwrap()).sum();
    assert!((shares - 1.0).abs() < 1e-9);
    assert_eq!(stats["legendary"]["meanDraws"], json!(consolidated(&DrawConfig::default_config()).mean_draws_per_legendary.unwrap()));
    assert_eq!(stats["recentHighlights"], json!([]));
}

/// A legendary obtained at hard pity (90th opening) fills the last observed bucket (86–90) entirely, and shows in the
/// highlights with its photo; the observed rate of the legendary tier is then 1 (written `1`, as in JavaScript).
#[tokio::test]
async fn observed_legendaries_fill_the_histogram_and_the_highlights() {
    let ctx = setup().await;
    ctx.set_pity(89, 0).await;
    ctx.buy_and_open(1).await;
    let stats = serde_json::to_value(get_case_stats(ctx.eco.platform(), &ctx.demo.case_slug, None).await.unwrap()).unwrap();
    let observed = stats["legendary"]["observedHistogram"].as_array().unwrap();
    // Integral numbers are written like JavaScript writes them: `1` and `0`, not `1.0` and `0.0`.
    assert_eq!(observed.last().unwrap(), &json!({ "from": 86, "to": 90, "share": 1 }));
    assert!(observed[..17].iter().all(|b| b["share"] == json!(0)));
    let legendary = stats["rarities"].as_array().unwrap().iter().find(|r| r["key"] == "LEGENDARY").unwrap().clone();
    assert_eq!((legendary["observedCount"].clone(), legendary["observedRate"].clone()), (json!(1), json!(1)));
    let h = &stats["recentHighlights"][0];
    assert_eq!(h["rarity"], "LEGENDARY");
    assert_eq!(h["photo"], json!({ "number": 18, "title": "Golden Hour — Signature" }));
    assert!(h["createdAt"].as_str().unwrap().ends_with('Z'));
}

/// The highlight feed keeps only the two rarest tiers (Epic, Legendary), newest first, 10 at most.
#[tokio::test]
async fn highlights_keep_the_two_rarest_tiers_newest_first_ten_at_most() {
    let ctx = setup().await;
    for _ in 0..4 {
        ctx.buy_and_open(10).await;
    }
    let all: Vec<(String, chrono::NaiveDateTime)> =
        sqlx::query_as(r#"SELECT "rarity", "createdAt" FROM "Opening" WHERE "rarity" IN ('EPIC', 'LEGENDARY') ORDER BY "createdAt" DESC"#).fetch_all(ctx.pool()).await.unwrap();
    let stats = get_case_stats(ctx.eco.platform(), &ctx.demo.case_slug, None).await.unwrap();
    assert_eq!(stats.recent_highlights.len(), all.len().min(10));
    assert!(stats.recent_highlights.iter().all(|h| h.rarity == "EPIC" || h.rarity == "LEGENDARY"));
    assert!(stats.recent_highlights.windows(2).all(|w| w[0].created_at >= w[1].created_at));
}

/// With pity disabled (hard = 1 000 000): no maximum, no expected histogram, no observed histogram, no mean.
#[tokio::test]
async fn without_pity_there_is_no_maximum_nor_histogram() {
    let ctx = setup().await;
    let cfg = DrawConfig {
        rates: vec![0.6, 0.25, 0.1, 0.04, 0.01],
        pity: PityConfig { soft_start: 40, soft_step: 0.1, hard: 1_000_000, rare_every: 1_000_000, rare_from: None },
    };
    let demo = test_support::create_demo_series(ctx.pool(), "-np", Some(&cfg)).await;
    let stats = serde_json::to_value(get_case_stats(ctx.eco.platform(), &demo.case_slug, None).await.unwrap()).unwrap();
    assert_eq!(stats["legendary"], json!({ "meanDraws": null, "maxDraws": null, "expectedHistogram": [], "observedHistogram": null }));
}

/// An unknown case is NOT_FOUND.
#[tokio::test]
async fn an_unknown_case_is_not_found() {
    let ctx = setup().await;
    assert_eq!(code(get_case_stats(ctx.eco.platform(), "nope", None).await), ErrorCode::NOT_FOUND);
}

/// Buckets of 5 up to `max` (the last one shorter), weighted shares, and a gap beyond `max` in the last bucket.
#[test]
fn the_histogram_buckets_gaps_by_five() {
    let h = histogram(&[(1, 1.0), (5, 1.0), (6, 2.0), (12, 4.0), (500, 0.0)], 12);
    let summary: Vec<(i64, i64, f64)> = h.iter().map(|b| (b.from, b.to, b.share)).collect();
    assert_eq!(summary, vec![(1, 5, 0.25), (6, 10, 0.25), (11, 12, 0.5)]);
    assert!(histogram(&[], 10).iter().all(|b| b.share == 0.0));
}

/// A fresh member: no pity yet, legendary guaranteed in 90, Rare+ in 10, 1 % chance, no soft pity, nothing spent.
#[tokio::test]
async fn a_fresh_member_starts_with_empty_counters() {
    let ctx = setup().await;
    let s = serde_json::to_value(get_user_case_state(ctx.eco.platform(), &ctx.user, &ctx.demo.case_id, &case_config(&ctx).await).await.unwrap()).unwrap();
    assert_eq!(
        s,
        json!({
            "pity": { "sinceLegendary": 0, "sinceRare": 0 }, "legendaryGuaranteedIn": 90, "rareGuaranteedIn": 10, "nextLegendaryChance": 0.01,
            "softPityActive": false, "weeklySpentCents": 0, "weeklySpendLimitCents": null, "spendAlert": null, "selfExcludedUntil": null,
        })
    );
}

/// Under soft pity (80 openings without a legendary, 3 without Rare+): guaranteed in 10 and 7, the chance has grown.
#[tokio::test]
async fn soft_pity_shows_in_the_member_state() {
    let ctx = setup().await;
    ctx.set_pity(80, 3).await;
    let s = get_user_case_state(ctx.eco.platform(), &ctx.user, &ctx.demo.case_id, &case_config(&ctx).await).await.unwrap();
    assert_eq!((s.legendary_guaranteed_in, s.rare_guaranteed_in, s.soft_pity_active), (10, 7, true));
    assert!((s.next_legendary_chance - (0.01 + 0.06 * 6.0)).abs() < 1e-12);
}

/// Weekly spending, limit and alert: 26.90 € spent under a 30 € limit is NEAR_LIMIT; a pending raise whose date has
/// passed is applied first; a self-exclusion in the future is shown, one in the past is not.
#[tokio::test]
async fn spending_limit_alert_and_exclusion_show_in_the_member_state() {
    let ctx = setup().await;
    ctx.buy_and_open(10).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "weeklySpendLimitCents" = 3000, "selfExcludedUntil" = now() + interval '1 day' WHERE "id" = '{}'"#, ctx.user)).await;
    let cfg = case_config(&ctx).await;
    let p = ctx.eco.platform();
    let s = get_user_case_state(p, &ctx.user, &ctx.demo.case_id, &cfg).await.unwrap();
    assert_eq!((s.weekly_spent_cents, s.weekly_spend_limit_cents, s.spend_alert), (2690, Some(3000), Some("NEAR_LIMIT")));
    assert!(s.self_excluded_until.is_some());

    ctx.exec(&format!(
        r#"UPDATE "User" SET "pendingWeeklySpendLimitCents" = 50000, "pendingLimitAt" = now() - interval '1 minute', "selfExcludedUntil" = now() - interval '1 day' WHERE "id" = '{}'"#,
        ctx.user
    ))
    .await;
    let s = get_user_case_state(p, &ctx.user, &ctx.demo.case_id, &cfg).await.unwrap();
    assert_eq!((s.weekly_spend_limit_cents, s.spend_alert, s.self_excluded_until), (Some(50000), None, None));
}

async fn user_row(ctx: &common::Ctx, id: &str) -> platform::users::User {
    sqlx::query_as(&format!(r#"SELECT {} FROM "User" u WHERE u."id" = $1"#, platform::users::USER_COLUMNS)).bind(id).fetch_one(ctx.pool()).await.unwrap()
}

/// Authorization audit: a draft's odds are a 404 for everyone (like its case page); a case in review answers only its
/// creator and the moderators.
#[tokio::test]
async fn drafts_and_cases_in_review_are_not_public() {
    let ctx = setup().await;
    let p = ctx.eco.platform();
    let slug = &ctx.demo.case_slug;
    let (member, creator) = (user_row(&ctx, &ctx.user).await, user_row(&ctx, &ctx.demo.creator_user_id).await);
    ctx.exec(r#"UPDATE "Series" SET "status" = 'IN_REVIEW'"#).await;
    assert_eq!(code(get_case_stats(p, slug, None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(get_case_stats(p, slug, Some(&member)).await), ErrorCode::NOT_FOUND);
    assert!(get_case_stats(p, slug, Some(&creator)).await.is_ok());
    ctx.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, ctx.user)).await;
    assert!(get_case_stats(p, slug, Some(&user_row(&ctx, &ctx.user).await)).await.is_ok());
    ctx.exec(r#"UPDATE "Series" SET "status" = 'DRAFT'"#).await;
    assert_eq!(code(get_case_stats(p, slug, Some(&creator)).await), ErrorCode::NOT_FOUND);
}
