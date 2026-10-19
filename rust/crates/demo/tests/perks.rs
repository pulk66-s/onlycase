//! # Feature: the demo creators' subscriptions and streak goals
//!
//! Each demo creator gets their perks (DEMO_PERKS) once: a plan is identified by its name, a goal by its length, so
//! running the seed again only adds what is missing and never touches what members subscribed to or earned. A perk
//! whose drop does not exist is a seeding error.
//!
//! ## What is tested
//! `seed_perks` (src/demo_creators.rs).
//!
//! ## How
//! The collections and drops of `pigeon_corp` are written in SQL (default rarities and odds, like the TypeScript
//! test), then the perks are seeded, partly deleted, and seeded again.

mod common;

use common::setup;
use demo::demo_creators::{case_slug, demo_creators, demo_perks, seed_perks};
use draw_engine::config::{DrawConfig, ShardConfig};
use draw_engine::rarity::default_tiers;
use test_support::{create_user, new_id, NewUser};

async fn pigeon_corp(ctx: &common::Ctx, with_cases: bool) -> String {
    let spec = demo_creators().iter().find(|c| c.handle == "pigeon_corp").unwrap();
    let user = create_user(ctx.pool(), NewUser { email: "pigeon@test.local", username: "pigeon_corp", age_verified: true, ..Default::default() }).await;
    let creator = new_id();
    sqlx::query(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ($1, $2, 'pigeon_corp', '[Bot] Pigeon')"#)
        .bind(&creator)
        .bind(&user)
        .execute(ctx.pool())
        .await
        .unwrap();
    for s in &spec.series {
        let series = new_id();
        sqlx::query(r#"INSERT INTO "Series" ("id", "creatorId", "slug", "title", "status", "rarities", "shardConfig") VALUES ($1, $2, $3, $4, 'LIVE', $5, $6)"#)
            .bind(&series)
            .bind(&creator)
            .bind(&s.slug)
            .bind(&s.title)
            .bind(serde_json::to_value(default_tiers()).unwrap())
            .bind(serde_json::to_value(ShardConfig::default_config()).unwrap())
            .execute(ctx.pool())
            .await
            .unwrap();
        if !with_cases {
            continue;
        }
        for c in &s.cases {
            sqlx::query(r#"INSERT INTO "Case" ("id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "drawConfig") VALUES ($1, $2, $3, $4, $5, $6, $7)"#)
                .bind(new_id())
                .bind(&series)
                .bind(case_slug(&s.slug, &c.name))
                .bind(&c.name)
                .bind(c.price as i32)
                .bind((c.price * 9) as i32)
                .bind(serde_json::to_value(DrawConfig::default_config()).unwrap())
                .execute(ctx.pool())
                .await
                .unwrap();
        }
    }
    creator
}

/// The perks are created once (one free plan among them); after deleting a goal, a rerun adds only that one.
#[tokio::test]
async fn creates_a_demo_creators_plans_and_goals_once_and_only_adds_what_is_missing_on_a_rerun() {
    let ctx = setup().await;
    let creator = pigeon_corp(&ctx, true).await;
    let perks = demo_perks("pigeon_corp").unwrap();
    assert_eq!(seed_perks(&ctx.p, &creator, "pigeon_corp").await.unwrap(), perks.plans.len() + perks.goals.len());
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "SubscriptionPlan" WHERE "priceCents" = 0"#).await, 1);

    ctx.exec(&format!(r#"DELETE FROM "StreakGoal" WHERE "days" = {}"#, perks.goals[0].days)).await;
    assert_eq!(seed_perks(&ctx.p, &creator, "pigeon_corp").await.unwrap(), 1);
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "SubscriptionPlan""#).await, perks.plans.len() as i64);
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "StreakGoal""#).await, perks.goals.len() as i64);
}

/// Plans and goals land on the drop named in the spec, with its terms (description, price, frequency, cases, repeat).
#[tokio::test]
async fn perks_are_attached_to_their_drop_with_their_terms() {
    let ctx = setup().await;
    let creator = pigeon_corp(&ctx, true).await;
    seed_perks(&ctx.p, &creator, "pigeon_corp").await.unwrap();
    let perks = demo_perks("pigeon_corp").unwrap();
    let plan = &perks.plans[0];
    let row: (String, Option<String>, i32, i32, i32) = sqlx::query_as(
        r#"SELECT c."slug", p."description", p."priceCents", p."intervalDays", p."casesPerInterval" FROM "SubscriptionPlan" p JOIN "Case" c ON c."id" = p."caseId" WHERE p."name" = $1"#,
    )
    .bind(&plan.name)
    .fetch_one(ctx.pool())
    .await
    .unwrap();
    assert_eq!(row, (case_slug(&plan.series, &plan.case_name), plan.description.clone(), plan.price as i32, plan.every as i32, plan.cases as i32));
    for g in &perks.goals {
        let (slug, cases, repeat): (String, i32, bool) =
            sqlx::query_as(r#"SELECT c."slug", g."rewardCases", g."repeat" FROM "StreakGoal" g JOIN "Case" c ON c."id" = g."caseId" WHERE g."days" = $1"#)
                .bind(g.days as i32)
                .fetch_one(ctx.pool())
                .await
                .unwrap();
        assert_eq!((slug, cases as i64, repeat), (case_slug(&g.series, &g.case_name), g.cases, g.repeat.unwrap_or(false)));
    }
}

/// A creator without perks gets nothing; a perk whose drop is missing is an error naming it.
#[tokio::test]
async fn no_perks_for_unknown_handles_and_an_error_for_a_missing_drop() {
    let ctx = setup().await;
    let creator = pigeon_corp(&ctx, false).await;
    assert_eq!(seed_perks(&ctx.p, &creator, "nobody").await.unwrap(), 0);
    let err = seed_perks(&ctx.p, &creator, "pigeon_corp").await.unwrap_err().to_string();
    let plan = &demo_perks("pigeon_corp").unwrap().plans[0];
    assert_eq!(err, format!("pigeon_corp: no case {} in {}", plan.case_name, plan.series));
}
