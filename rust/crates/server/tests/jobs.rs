//! # Feature: the server's background jobs
//!
//! What the Node server did in `src/instrumentation.ts`: at start-up, with `SUPER_ADMIN_EMAIL` set, every other
//! moderator is demoted (back to CREATOR with an active creator profile, else USER) and the count is logged; every 5
//! minutes (and once at start) the subscriptions whose period is over are renewed or ended; every hour (and once at
//! start) the demo fans check in; every 10 minutes « Top créateurs » is computed again once 6 h (Paris) has passed; every day (and once at start) the retention purge runs, a dry run while its flag is
//! off. A failing run is logged and never stops its loop. `JOBS=0` turns the periodic jobs
//! off on an HTTP-only instance.
//!
//! ## What is tested
//! `server::jobs::{on_startup, renewals_once, demo_fans_once, retention_once, top_creators_once, every, start, enabled}` (src/jobs.rs).
//!
//! ## How
//! A test database per test, rows written in SQL, the clock frozen with `p.clock.set`; the loop is exercised with a
//! 10 ms period and jobs that fail or panic.

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use common::{setup, setup_with};
use server::jobs;
use test_support::{create_demo_series, create_fan, create_user, NewUser};

/// With SUPER_ADMIN_EMAIL, the other ADMINs are demoted (CREATOR if they run an active creator profile, else USER) and
/// counted; without it nothing happens.
#[tokio::test]
async fn startup_demotes_the_other_moderators() {
    let ctx = setup_with(&[("SUPER_ADMIN_EMAIL", " Boss@Test.local ")]).await;
    let pool = &ctx.db.pool;
    let boss = create_user(pool, NewUser { email: "boss@test.local", username: "boss", ..Default::default() }).await;
    let other = create_user(pool, NewUser { email: "other@test.local", username: "other", ..Default::default() }).await;
    let demo = create_demo_series(pool, "", None).await;
    for id in [&boss, &other, &demo.creator_user_id] {
        sqlx::query(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = $1"#).bind(id).execute(pool).await.unwrap();
    }
    assert_eq!(jobs::on_startup(&ctx.p).await, 2);
    let roles: Vec<(String, String)> = sqlx::query_as(r#"SELECT "username", "role"::text FROM "User" ORDER BY "username""#).fetch_all(pool).await.unwrap();
    assert_eq!(roles, vec![("boss".into(), "ADMIN".into()), ("lunarivera".into(), "CREATOR".into()), ("other".into(), "USER".into())]);

    let none = setup().await;
    create_user(&none.db.pool, NewUser { email: "a@test.local", username: "a", ..Default::default() }).await;
    sqlx::query(r#"UPDATE "User" SET "role" = 'ADMIN'"#).execute(&none.db.pool).await.unwrap();
    assert_eq!(jobs::on_startup(&none.p).await, 0);
}

/// One sweep ends a subscription whose period is over and whose plan was withdrawn; a broken database is logged, not fatal.
#[tokio::test]
async fn the_renewal_sweep_handles_due_subscriptions() {
    let ctx = setup().await;
    let pool = &ctx.db.pool;
    let demo = create_demo_series(pool, "", None).await;
    let fan = create_fan(pool, "fan@test.local", "fan").await;
    sqlx::query(
        r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "priceCents", "intervalDays", "casesPerInterval", "active")
           VALUES ('plan', $1, $2, 'Club', 499, 7, 2, false)"#,
    )
    .bind(&demo.creator_id)
    .bind(&demo.case_id)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        r#"INSERT INTO "Subscription" ("id", "userId", "planId", "status", "priceCents", "intervalDays", "casesPerInterval", "currentPeriodStart", "currentPeriodEnd")
           VALUES ('sub', $1, 'plan', 'ACTIVE', 499, 7, 2, now() - interval '8 days', now() - interval '1 day')"#,
    )
    .bind(&fan)
    .execute(pool)
    .await
    .unwrap();
    assert!(jobs::renewals_once(&ctx.p).await);
    let (status, reason): (String, Option<String>) =
        sqlx::query_as(r#"SELECT "status"::text, "endReason" FROM "Subscription" WHERE "id" = 'sub'"#).fetch_one(pool).await.unwrap();
    assert_eq!((status.as_str(), reason.as_deref()), ("ENDED", Some("PLAN_WITHDRAWN")));

    sqlx::query(r#"DROP TABLE "Subscription" CASCADE"#).execute(pool).await.unwrap();
    assert!(!jobs::renewals_once(&ctx.p).await);
}

/// One demo fans run checks the existing demo fans in for today; without demo fans it does nothing.
#[tokio::test]
async fn the_demo_fans_job_checks_them_in_for_today() {
    let ctx = setup().await;
    let pool = &ctx.db.pool;
    let now = chrono::NaiveDate::from_ymd_opt(2026, 10, 19).unwrap().and_hms_opt(12, 0, 0).unwrap();
    ctx.p.clock.set(now);
    let today = engagement::rules::streak::streak_day(now);
    let demo = create_demo_series(pool, "", None).await;
    sqlx::query(r#"UPDATE "Creator" SET "handle" = 'gerard_mobilier' WHERE "id" = $1"#).bind(&demo.creator_id).execute(pool).await.unwrap();
    sqlx::query(r#"INSERT INTO "StreakGoal" ("id", "creatorId", "caseId", "days", "rewardCases") VALUES ('goal', $1, $2, 3, 1)"#)
        .bind(&demo.creator_id)
        .bind(&demo.case_id)
        .execute(pool)
        .await
        .unwrap();
    assert!(jobs::demo_fans_once(&ctx.p).await);
    assert_eq!(sqlx::query_scalar::<_, i64>(r#"SELECT count(*) FROM "CreatorStreak""#).fetch_one(pool).await.unwrap(), 0);

    demo::demo_fans::run_demo_fans(&ctx.p, true, Some(today - 1)).await.unwrap();
    assert!(jobs::demo_fans_once(&ctx.p).await);
    let last: Vec<i32> = sqlx::query_scalar(r#"SELECT "lastDay" FROM "CreatorStreak""#).fetch_all(pool).await.unwrap();
    assert!(!last.is_empty() && last.iter().all(|d| *d == today), "{last:?}");
}

/// The loop runs at once and then every period; a run that fails or panics is logged and the next ones still happen.
#[tokio::test]
async fn a_failing_run_never_stops_the_loop() {
    let runs = Arc::new(AtomicUsize::new(0));
    let counter = runs.clone();
    let handle = jobs::every("test job", Duration::from_millis(10), move || {
        let n = counter.fetch_add(1, Ordering::SeqCst);
        async move {
            match n % 3 {
                0 => panic!("boom"),
                1 => Err::<(), &str>("failed"),
                _ => Ok(()),
            }
        }
    });
    tokio::time::sleep(Duration::from_millis(200)).await;
    handle.abort();
    assert!(runs.load(Ordering::SeqCst) >= 6, "{} runs", runs.load(Ordering::SeqCst));
}

/// `start` runs both jobs right away (here: the demo fans check in at once).
#[tokio::test]
async fn start_runs_the_jobs_right_away() {
    let ctx = setup().await;
    let pool = &ctx.db.pool;
    let demo = create_demo_series(pool, "", None).await;
    sqlx::query(r#"UPDATE "Creator" SET "handle" = 'gerard_mobilier' WHERE "id" = $1"#).bind(&demo.creator_id).execute(pool).await.unwrap();
    let today = engagement::rules::streak::streak_day(ctx.p.now());
    demo::demo_fans::run_demo_fans(&ctx.p, true, Some(today - 1)).await.unwrap();
    let handles = jobs::start(ctx.p.clone());
    let mut done = false;
    for _ in 0..100 {
        let n: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "CreatorStreak" WHERE "lastDay" = $1"#).bind(today).fetch_one(pool).await.unwrap();
        if n > 0 {
            done = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    for h in handles {
        h.abort();
    }
    assert!(done, "the demo fans did not check in");
}

/// `JOBS=0` turns the periodic jobs off; unset or anything else keeps them.
#[test]
fn jobs_can_be_turned_off() {
    let s = platform::Settings::development();
    assert!(jobs::enabled(&s));
    assert!(!jobs::enabled(&s.clone().with("JOBS", "0")));
    assert!(jobs::enabled(&s.with("JOBS", "1")));
}

/// The daily retention pass: a dry run while `retentionPurge` is off (the expired session stays), a real one once it is on;
/// a broken database is logged, not fatal.
#[tokio::test]
async fn the_retention_job_deletes_only_with_its_flag_on() {
    let ctx = setup().await;
    let pool = &ctx.db.pool;
    let fan = create_fan(pool, "fan@test.local", "fan").await;
    sqlx::query(r#"INSERT INTO "Session" ("id", "tokenHash", "userId", "expiresAt") VALUES ('old', 'h-old', $1, now() - interval '30 days')"#).bind(&fan).execute(pool).await.unwrap();
    let sessions = || async { sqlx::query_scalar::<_, i64>(r#"SELECT count(*) FROM "Session" WHERE "id" = 'old'"#).fetch_one(pool).await.unwrap() };
    assert!(jobs::retention_once(&ctx.p).await);
    assert_eq!(sessions().await, 1);
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('retentionPurge', true, now())"#).execute(pool).await.unwrap();
    ctx.p.flags.reset();
    assert!(jobs::retention_once(&ctx.p).await);
    assert_eq!(sessions().await, 0);

    sqlx::query(r#"DROP TABLE "Session" CASCADE"#).execute(pool).await.unwrap();
    assert!(!jobs::retention_once(&ctx.p).await);
}

/// « Top créateurs »: nothing right after start-up (the first request computes it), then computed again once 6 h (Paris)
/// has passed, once a day.
#[tokio::test]
async fn the_top_creators_job_computes_after_6_am() {
    let ctx = setup().await;
    let at = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap().naive_utc();
    ctx.p.clock.set(at("2026-11-27T10:00:00Z"));
    catalog::top_creators::reset_top_creators_cache(&ctx.p).await;
    assert!(!jobs::top_creators_once(&ctx.p).await);
    ctx.p.clock.set(at("2026-11-28T05:05:00Z"));
    assert!(jobs::top_creators_once(&ctx.p).await);
    assert!(!jobs::top_creators_once(&ctx.p).await);
    assert_eq!(catalog::top_creators::top_snapshot(&ctx.p).await.unwrap().computed_at, at("2026-11-28T05:05:00Z"));
}
