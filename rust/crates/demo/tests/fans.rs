//! # Feature: demo fans keep live streaks with the demo creators
//!
//! The demo members ("bot_…", our email, no password) check in every day on the demo creators' pages, through the same
//! code as a real member, so the streak screens and the creators' "members on a streak" show live data and the goals
//! are earned on the way. Seeding creates them with streaks of a planned length; the periodic sweep only brings
//! existing ones up to today (missed days replayed, up to 60), never creates anyone, and leaves alone real members
//! named "bot_…" and real creators with a demo handle. Idempotent within a day; a failing check-in does not stop the others.
//!
//! ## What is tested
//! `run_demo_fans` (src/demo_fans.rs).
//!
//! ## How
//! Two demo creators with a streak goal (`gerard_mobilier`: 3 days; `pigeon_corp`: 2 days, repeating) are written in
//! SQL, as in demo-fans.test.ts; days are streak day numbers passed explicitly (day 20 000).

mod common;

use common::setup;
use demo::demo_fans::run_demo_fans;
use demo::BOT_PREFIX;
use test_support::{create_user, NewUser};

const TODAY: i32 = 20_000;

async fn with_creators() -> common::Ctx {
    let ctx = setup().await;
    ctx.bot_creator("gerard_mobilier", 3, 1, false, BOT_PREFIX).await;
    ctx.bot_creator("pigeon_corp", 2, 1, true, BOT_PREFIX).await;
    ctx
}

/// Six fans are created with streaks of the planned length (12 and 30 days), creators missing from the database are not
/// followed, the goals are earned on the way (3, then 2 and 4 for the repeating one), and no fan has a password.
#[tokio::test]
async fn are_created_with_live_streaks_of_the_planned_length_earning_the_goals_on_the_way() {
    let ctx = with_creators().await;
    let r = run_demo_fans(&ctx.p, true, Some(TODAY)).await.unwrap();
    assert_eq!(r.fans, 6);
    assert_eq!(ctx.streak_of("bot_marcel", "gerard_mobilier").await, (12, TODAY));
    assert_eq!(ctx.streak_of("bot_huguette", "pigeon_corp").await, (30, TODAY));
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "CreatorStreak" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE c."handle" = 'nuagiste_agree'"#).await, 0);
    let mut marcel: Vec<(String, i32)> = sqlx::query_as(
        r#"SELECT c."handle", r."milestone" FROM "StreakReward" r JOIN "User" u ON u."id" = r."userId" JOIN "StreakGoal" g ON g."id" = r."goalId"
           JOIN "Creator" c ON c."id" = g."creatorId" WHERE u."username" = 'bot_marcel'"#,
    )
    .fetch_all(ctx.pool())
    .await
    .unwrap();
    marcel.sort();
    assert_eq!(marcel, vec![("gerard_mobilier".into(), 3), ("pigeon_corp".into(), 2), ("pigeon_corp".into(), 4)]);
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "User" WHERE "username" LIKE 'bot\_%' AND "passwordHash" IS NOT NULL"#).await, 0);
}

/// Same day again: no check-in. Next day: one check-in per streak. Without demo data, the sweep does nothing and creates no one.
#[tokio::test]
async fn check_in_once_a_day_and_the_sweep_creates_nobody() {
    let ctx = with_creators().await;
    run_demo_fans(&ctx.p, true, Some(TODAY)).await.unwrap();
    assert_eq!(run_demo_fans(&ctx.p, false, Some(TODAY)).await.unwrap().check_ins, 0);
    let next = run_demo_fans(&ctx.p, false, Some(TODAY + 1)).await.unwrap();
    assert_eq!(i64::from(next.check_ins), ctx.count(r#"SELECT count(*) FROM "CreatorStreak""#).await);
    assert_eq!(ctx.streak_of("bot_marcel", "gerard_mobilier").await, (13, TODAY + 1));

    let empty = setup().await;
    let r = run_demo_fans(&empty.p, false, Some(TODAY)).await.unwrap();
    assert_eq!((r.fans, r.check_ins), (0, 0));
    assert_eq!(empty.count(r#"SELECT count(*) FROM "User""#).await, 0);
}

/// Two days without the sweep are replayed (12 → 15); a real creator with a demo handle and a real member named
/// "bot_marcel" are left alone.
#[tokio::test]
async fn replay_missed_days_and_leave_real_members_and_real_creators_alone() {
    let ctx = with_creators().await;
    run_demo_fans(&ctx.p, true, Some(TODAY)).await.unwrap();
    run_demo_fans(&ctx.p, false, Some(TODAY + 3)).await.unwrap();
    assert_eq!(ctx.streak_of("bot_marcel", "gerard_mobilier").await, (15, TODAY + 3));

    let real = setup().await;
    real.bot_creator("gerard_mobilier", 3, 1, false, "").await;
    let member = create_user(real.pool(), NewUser { email: "marcel@example.com", username: "bot_marcel", age_verified: true, ..Default::default() }).await;
    run_demo_fans(&real.p, true, Some(TODAY)).await.unwrap();
    assert_eq!(real.count(r#"SELECT count(*) FROM "CreatorStreak""#).await, 0);
    let email: String = sqlx::query_scalar(r#"SELECT "email" FROM "User" WHERE "id" = $1"#).bind(&member).fetch_one(real.pool()).await.unwrap();
    assert_eq!(email, "marcel@example.com");
}

/// A streak broken for more than 60 days starts over at its planned length instead of replaying every missed day.
#[tokio::test]
async fn a_streak_broken_for_more_than_60_days_starts_over() {
    let ctx = with_creators().await;
    run_demo_fans(&ctx.p, true, Some(TODAY)).await.unwrap();
    let r = run_demo_fans(&ctx.p, false, Some(TODAY + 61)).await.unwrap();
    // bot_marcel / gerard_mobilier: 12 planned days, replayed from TODAY + 61 - 12 + 1.
    assert_eq!(ctx.streak_of("bot_marcel", "gerard_mobilier").await, (12, TODAY + 61));
    assert!(r.check_ins > 0);
}

/// An inactive demo creator is not followed; a fan whose account has a password is not a demo fan any more.
#[tokio::test]
async fn inactive_creators_and_fans_with_a_password_are_skipped() {
    let ctx = with_creators().await;
    ctx.exec(r#"UPDATE "Creator" SET "active" = false WHERE "handle" = 'pigeon_corp'"#).await;
    run_demo_fans(&ctx.p, true, Some(TODAY)).await.unwrap();
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "CreatorStreak" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE c."handle" = 'pigeon_corp'"#).await, 0);

    ctx.exec(r#"UPDATE "User" SET "passwordHash" = 'x' WHERE "username" = 'bot_marcel'"#).await;
    let r = run_demo_fans(&ctx.p, false, Some(TODAY + 1)).await.unwrap();
    assert_eq!(r.fans, 5);
    assert_eq!(ctx.streak_of("bot_marcel", "gerard_mobilier").await, (12, TODAY));
}

/// A check-in that fails (here: the creator's member account is the fan's own, so the streak is refused) is logged and
/// the other streaks still move.
#[tokio::test]
async fn a_failing_check_in_does_not_stop_the_others() {
    let ctx = with_creators().await;
    run_demo_fans(&ctx.p, true, Some(TODAY)).await.unwrap();
    // pigeon_corp now belongs to bot_marcel: their own check-in there fails.
    ctx.exec(r#"UPDATE "Creator" SET "userId" = (SELECT "id" FROM "User" WHERE "username" = 'bot_marcel') WHERE "handle" = 'pigeon_corp'"#).await;
    let r = run_demo_fans(&ctx.p, false, Some(TODAY + 1)).await.unwrap();
    assert_eq!(ctx.streak_of("bot_marcel", "gerard_mobilier").await, (13, TODAY + 1));
    assert_eq!(ctx.streak_of("bot_marcel", "pigeon_corp").await.1, TODAY);
    assert!(r.check_ins > 0);
}
