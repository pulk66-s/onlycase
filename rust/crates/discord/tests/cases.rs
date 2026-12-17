//! # Feature: opening cases from Discord (rust/crates/discord/src/cases.rs)
//!
//! A linked member opens, from the bot, the cases they already hold (a streak reward, referral credits) through the
//! site's own functions: their client seed first, one draw per click (a replayed click gives the same draw back), the
//! credit spent, the draw in their collection, shown as text. Nothing is bought here.
//!
//! ## How
//! A real database per test, the Golden Hour demo collection and a member who holds free cases.

use std::sync::Arc;

use discord::cases::{self, Source};
use discord::lang::Lang;
use platform::{ErrorCode, Platform, Settings};
use test_support::{create_demo_series, create_fan, new_id, DemoSeries, TestDb};

async fn setup() -> (TestDb, Arc<Platform>, DemoSeries, String) {
    let db = TestDb::new().await;
    let p = Arc::new(Platform::for_tests(db.pool.clone(), Settings::development()));
    let demo = create_demo_series(&p.pool, "", None).await;
    let fan = create_fan(&p.pool, "fan@x.test", "fan").await;
    (db, p, demo, fan)
}

/// A streak reward of `credits` cases of the demo collection.
async fn reward(p: &Platform, demo: &DemoSeries, fan: &str, credits: i32) -> String {
    let goal = new_id();
    sqlx::query(r#"INSERT INTO "StreakGoal" ("id", "creatorId", "caseId", "days", "rewardCases") VALUES ($1, $2, $3, 3, $4)"#)
        .bind(&goal)
        .bind(&demo.creator_id)
        .bind(&demo.case_id)
        .bind(credits)
        .execute(&p.pool)
        .await
        .unwrap();
    let id = new_id();
    sqlx::query(r#"INSERT INTO "StreakReward" ("id", "userId", "goalId", "caseId", "runStartDay", "milestone", "cases", "credits") VALUES ($1, $2, $3, $4, 1, 3, $5, $5)"#)
        .bind(&id)
        .bind(fan)
        .bind(&goal)
        .bind(&demo.case_id)
        .bind(credits)
        .execute(&p.pool)
        .await
        .unwrap();
    id
}

async fn count(p: &Platform, sql: &str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(&p.pool).await.unwrap()
}

#[tokio::test]
async fn a_streak_reward_opens_from_discord_once_per_click() {
    let (_db, p, demo, fan) = setup().await;
    let id = reward(&p, &demo, &fan, 2).await;

    let held = cases::openable(&p, &fan).await.unwrap();
    assert_eq!(held.len(), 1);
    assert_eq!((held[0].source.clone(), held[0].credits, held[0].case_name.as_str()), (Source::Streak(id.clone()), 2, "Case Golden Hour"));

    // No client seed yet: the member types theirs first.
    let source = Source::from_code(&held[0].source.code()).unwrap();
    let e = cases::open(&p, &fan, &source, &cases::key_of(1)).await.unwrap_err();
    assert!(cases::needs_seed(&e));
    assert!(cases::error_text(&e, Lang::Fr).is_some());
    let seed = cases::clean_seed("ma graine").unwrap();
    economy::Economy::new(p.clone()).set_client_seed(&fan, &seed).await.unwrap();

    let a = cases::open(&p, &fan, &source, &cases::key_of(2)).await.unwrap();
    assert_eq!(a.openings.len(), 1);
    // The same click again (Discord replays it): the same draw, nothing spent twice.
    let b = cases::open(&p, &fan, &source, &cases::key_of(2)).await.unwrap();
    assert_eq!(a.openings[0].nonce, b.openings[0].nonce);
    assert_eq!(count(&p, r#"SELECT count(*) FROM "Opening""#).await, 1);
    assert_eq!(cases::openable(&p, &fan).await.unwrap()[0].credits, 1);
    // A free opening: no money, no invoice.
    assert_eq!(count(&p, r#"SELECT count(*) FROM "Purchase" WHERE "amountCents" = 0 AND "provider" = 'streak'"#).await, 1);
    assert_eq!(count(&p, r#"SELECT count(*) FROM "Invoice""#).await, 0);

    // Shown as text: the photo's title and number, never its image.
    let lines = cases::draw_lines(&a, Lang::En);
    let d = &a.openings[0];
    assert!(lines[0].contains(&format!("{} #{}", d.photo.title, d.photo.number)), "{lines:?}");
    assert!(lines[0].contains("new!"));
    assert!(!lines.join(" ").contains("http"));

    cases::open(&p, &fan, &source, &cases::key_of(3)).await.unwrap();
    assert!(cases::openable(&p, &fan).await.unwrap().is_empty());
    let e = cases::open(&p, &fan, &source, &cases::key_of(4)).await.unwrap_err();
    assert_eq!(e.code(), Some(ErrorCode::NO_CREDITS));
}

#[tokio::test]
async fn the_sites_rules_still_apply() {
    let (_db, p, demo, fan) = setup().await;
    let id = reward(&p, &demo, &fan, 1).await;
    economy::Economy::new(p.clone()).set_client_seed(&fan, "seed").await.unwrap();
    let source = Source::Streak(id);

    sqlx::query(r#"UPDATE "User" SET "selfExcludedUntil" = now() + interval '30 days' WHERE "id" = $1"#).bind(&fan).execute(&p.pool).await.unwrap();
    let e = cases::open(&p, &fan, &source, &cases::key_of(10)).await.unwrap_err();
    assert_eq!(e.code(), Some(ErrorCode::SELF_EXCLUDED));
    sqlx::query(r#"UPDATE "User" SET "selfExcludedUntil" = NULL WHERE "id" = $1"#).bind(&fan).execute(&p.pool).await.unwrap();

    // A case taken off sale is neither listed nor opened.
    sqlx::query(r#"UPDATE "Case" SET "active" = false"#).execute(&p.pool).await.unwrap();
    assert!(cases::openable(&p, &fan).await.unwrap().is_empty());
    assert!(cases::on_sale(&p, &fan).await.unwrap().is_empty());
    let e = cases::open(&p, &fan, &source, &cases::key_of(11)).await.unwrap_err();
    assert_eq!(e.code(), Some(ErrorCode::CASE_UNAVAILABLE));

    // Someone else's reward isn't theirs to open.
    sqlx::query(r#"UPDATE "Case" SET "active" = true"#).execute(&p.pool).await.unwrap();
    let other = create_fan(&p.pool, "o@x.test", "other").await;
    economy::Economy::new(p.clone()).set_client_seed(&other, "seed").await.unwrap();
    let e = cases::open(&p, &other, &source, &cases::key_of(12)).await.unwrap_err();
    assert_eq!(e.code(), Some(ErrorCode::NOT_FOUND));
}

#[tokio::test]
async fn referral_credits_open_any_case_on_sale_but_ones_own() {
    let (_db, p, demo, fan) = setup().await;
    sqlx::query(r#"UPDATE "User" SET "referralCredits" = 1 WHERE "id" = $1"#).bind(&fan).execute(&p.pool).await.unwrap();
    economy::Economy::new(p.clone()).set_client_seed(&fan, "seed").await.unwrap();
    assert_eq!(cases::referral_credits(&p, &fan).await.unwrap(), 1);
    let sale = cases::on_sale(&p, &fan).await.unwrap();
    assert_eq!(sale.iter().map(|c| c.slug.as_str()).collect::<Vec<_>>(), vec![demo.case_slug.as_str()]);
    // The creator doesn't see their own case.
    assert!(cases::on_sale(&p, &demo.creator_user_id).await.unwrap().is_empty());

    let r = cases::open(&p, &fan, &Source::Referral(demo.case_slug.clone()), &cases::key_of(20)).await.unwrap();
    assert_eq!(r.openings.len(), 1);
    assert_eq!(cases::referral_credits(&p, &fan).await.unwrap(), 0);
}
