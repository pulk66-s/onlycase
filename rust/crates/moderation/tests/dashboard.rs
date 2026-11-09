//! # Feature: the moderators' dashboard
//!
//! What is waiting and for how long (collections in review — by submission date —, reported photos and how many are
//! urgent, message reports, beta access requests), how fast reports are handled over 30 days, the actions of the
//! last 7 days, and how the platform is doing: members (deleted ones excluded), active creators, live collections,
//! sign-ups, paid revenue (free providers excluded) and openings over 7 days with their trend against the 7 days
//! before, and 14 daily points (UTC days, 0 where nothing happened).
//!
//! ## What is tested
//! `admin_dashboard`, `fill_days`, `trend`, `js_num` (src/admin_dashboard.rs).
//!
//! ## How
//! The clock is frozen; rows are written in SQL with explicit dates relative to it (and one real purchase through
//! the economy for an opening); the JSON is compared value by value. Averages and trends are JavaScript numbers:
//! an integral value is written `3`, not `3.0`.

mod common;

use chrono::{Duration, NaiveDate};
use common::{set, setup};
use moderation::admin_dashboard::{admin_dashboard, fill_days, js_num, trend};
use serde_json::{json, Value};

/// `trend`: ratio of change, null without a previous value; `js_num` writes integral values without decimals.
#[test]
fn trend_and_js_numbers() {
    assert_eq!(trend(15.0, 10.0), Some(0.5));
    assert_eq!(trend(5.0, 0.0), None);
    assert_eq!(trend(0.0, 4.0), Some(-1.0));
    assert_eq!(js_num(3.0).to_string(), "3");
    assert_eq!(js_num(2.5).to_string(), "2.5");
}

/// `fillDays`: 14 consecutive UTC days ending today, values put on their day, 0 elsewhere.
#[test]
fn fill_days_covers_every_day_of_the_window() {
    let now = NaiveDate::from_ymd_opt(2026, 10, 18).unwrap().and_hms_opt(15, 30, 0).unwrap();
    let day = |d: u32| NaiveDate::from_ymd_opt(2026, 10, d).unwrap().and_hms_opt(0, 0, 0).unwrap().and_utc();
    let points = fill_days(&[(day(18), 4.0), (day(5), 2.0), (day(1), 9.0)], 14, now);
    assert_eq!(points.len(), 14);
    assert_eq!(points[0], ("2026-10-05".to_string(), 2.0));
    assert_eq!(points[13], ("2026-10-18".to_string(), 4.0));
    assert!(points[1..13].iter().all(|(_, v)| *v == 0.0));
}

/// With nothing waiting: zero queues, null ages and averages, and the trends are null.
#[tokio::test]
async fn an_empty_platform() {
    let ctx = setup().await;
    ctx.p.clock.set(test_support::now());
    let d = admin_dashboard(&ctx.p).await.unwrap();
    assert_eq!(d["queues"], json!({
        "pendingSeries": 0, "pendingSeriesOldestDays": null, "photoReports": 0, "urgentPhotoReports": 0, "photoReportsOldestDays": null,
        "seriesReports": 0, "urgentSeriesReports": 0, "seriesReportsOldestDays": null,
        "messageReports": 0, "messageReportsOldestDays": null, "accessRequests": 0, "accessRequestsOldestDays": null,
    }));
    assert_eq!(d["moderation"]["avgPhotoResolutionHours"], Value::Null);
    assert_eq!(d["moderation"]["avgSeriesResolutionHours"], Value::Null);
    assert_eq!(d["moderation"]["handledLast30Days"], 0);
    assert_eq!(d["moderation"]["actionsLast7Days"], json!({}));
    // admin, 3 fans and the creator signed up "today".
    assert_eq!(d["platform"]["users"], 5);
    assert_eq!(d["platform"]["newUsers7"], 5);
    assert_eq!(d["platform"]["newUsersTrend"], Value::Null);
    assert_eq!(d["platform"]["revenue7Cents"], 0);
    assert_eq!(d["daily"]["newUsers"].as_array().unwrap().len(), 14);
    assert_eq!(d["daily"]["newUsers"][13]["value"], 5);
}

/// Every figure with data dated relative to the frozen clock.
#[tokio::test]
async fn every_figure_of_a_busy_week() {
    let ctx = setup().await;
    let now = test_support::now();
    ctx.p.clock.set(now);
    let pool = ctx.pool();
    let at = |d: Duration| format!("'{}'", (now - d).format("%Y-%m-%d %H:%M:%S%.3f"));

    // Queues: a collection submitted 3 days ago (created 9 days ago), two reported photos (one urgent), oldest 5 days.
    set(pool, &format!(r#"UPDATE "Series" SET "status" = 'IN_REVIEW', "rightsAttestedAt" = {}, "createdAt" = {}"#, at(Duration::days(3)), at(Duration::days(9)))).await;
    let (f0, f1, photo, other) = (&ctx.fans[0], &ctx.fans[1], &ctx.photo, &ctx.other_photo);
    set(pool, &format!(r#"INSERT INTO "Report" ("id", "reporterId", "photoId", "reason", "createdAt") VALUES ('r1', '{f0}', '{photo}', 'COPYRIGHT', {})"#, at(Duration::days(5)))).await;
    set(pool, &format!(r#"INSERT INTO "Report" ("id", "reporterId", "photoId", "reason", "createdAt") VALUES ('r2', '{f1}', '{photo}', 'MINOR', {})"#, at(Duration::days(1)))).await;
    set(pool, &format!(r#"INSERT INTO "Report" ("id", "reporterId", "photoId", "reason", "createdAt") VALUES ('r3', '{f0}', '{other}', 'OTHER', {})"#, at(Duration::hours(1)))).await;
    // Resolved within 30 days: a photo report in 2 h, a message report in 4 h; one resolved 40 days ago does not count.
    set(pool, &format!(r#"INSERT INTO "Report" ("id", "reporterId", "photoId", "reason", "status", "createdAt", "resolvedAt") VALUES ('r4', '{f1}', '{other}', 'COPYRIGHT', 'ACTIONED', {}, {})"#, at(Duration::hours(12)), at(Duration::hours(10)))).await;
    let f2 = &ctx.fans[2];
    set(pool, &format!(r#"INSERT INTO "Report" ("id", "reporterId", "photoId", "reason", "status", "createdAt", "resolvedAt") VALUES ('r5', '{f2}', '{other}', 'COPYRIGHT', 'DISMISSED', {}, {})"#, at(Duration::days(41)), at(Duration::days(40)))).await;
    // Collection reports: two open on the same collection (one urgent, oldest 6 days), one resolved in 8 h.
    let series = &ctx.demo.series_id;
    set(pool, &format!(r#"INSERT INTO "SeriesReport" ("id", "reporterId", "seriesId", "reason", "createdAt") VALUES ('s1', '{f0}', '{series}', 'ILLEGAL', {})"#, at(Duration::days(6)))).await;
    set(pool, &format!(r#"INSERT INTO "SeriesReport" ("id", "reporterId", "seriesId", "reason", "createdAt") VALUES ('s2', '{f1}', '{series}', 'COPYRIGHT', {})"#, at(Duration::days(1)))).await;
    set(pool, &format!(r#"INSERT INTO "SeriesReport" ("id", "reporterId", "seriesId", "reason", "status", "createdAt", "resolvedAt") VALUES ('s3', '{f2}', '{series}', 'OTHER', 'DISMISSED', {}, {})"#, at(Duration::hours(9)), at(Duration::hours(1)))).await;
    let creator_id = &ctx.demo.creator_id;
    set(pool, &format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('c1', '{f0}', '{creator_id}')"#)).await;
    let reported = &ctx.demo.creator_user_id;
    set(pool, &format!(r#"INSERT INTO "MessageReport" ("id", "reporterId", "reportedUserId", "conversationId", "reason", "createdAt") VALUES ('m1', '{f0}', '{reported}', 'c1', 'SPAM', {})"#, at(Duration::days(2)))).await;
    set(pool, &format!(r#"INSERT INTO "MessageReport" ("id", "reporterId", "reportedUserId", "conversationId", "reason", "status", "createdAt", "resolvedAt") VALUES ('m2', '{f1}', '{reported}', 'c1', 'SPAM', 'ACTIONED', {}, {})"#, at(Duration::hours(6)), at(Duration::hours(2)))).await;
    set(pool, &format!(r#"INSERT INTO "AccessRequest" ("id", "email", "firstName", "lastName", "createdAt") VALUES ('a1', 'x@y.fr', 'X', 'X', {})"#, at(Duration::days(4)))).await;
    set(pool, r#"INSERT INTO "AccessRequest" ("id", "email", "firstName", "lastName", "status") VALUES ('a2', 'z@y.fr', 'Z', 'Z', 'APPROVED')"#).await;
    // Journal of the last 7 days (an older entry does not count).
    for (id, action, ago) in [("j1", "HIDE_PHOTO", 1), ("j2", "HIDE_PHOTO", 2), ("j3", "BAN_USER", 3), ("j4", "BAN_USER", 8)] {
        set(pool, &format!(r#"INSERT INTO "ModerationLog" ("id", "action", "targetType", "targetId", "targetLabel", "createdAt") VALUES ('{id}', '{action}', 'photo', 'x', 'x', {})"#, at(Duration::days(ago)))).await;
    }
    // Platform: one banned, one hidden photo, a deleted member, members of the week before.
    set(pool, &format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, ctx.fans[2])).await;
    set(pool, &format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{other}'"#)).await;
    let gone = common::member(pool, "gone").await;
    set(pool, &format!(r#"UPDATE "User" SET "deletedAt" = now() WHERE "id" = '{gone}'"#)).await;
    for name in ["old1", "old2"] {
        let u = common::member(pool, name).await;
        set(pool, &format!(r#"UPDATE "User" SET "createdAt" = {} WHERE "id" = '{u}'"#, at(Duration::days(10)))).await;
    }
    // Revenue: a real paid opening today (2.99 €) through the economy, a paid purchase 10 days ago (1.00 €), a craft
    // (free provider) that never counts.
    set(pool, r#"UPDATE "Series" SET "status" = 'LIVE'"#).await;
    let eco = economy::Economy::new(ctx.p.clone());
    set(pool, &format!(r#"UPDATE "User" SET "withdrawalWaivedAt" = now() WHERE "id" = '{f0}'"#)).await;
    eco.set_client_seed(f0, "seed").await.unwrap();
    let purchase = eco
        .create_purchase(economy::purchases::CreatePurchase { user_id: f0, case_slug: "golden-hour", quantity: 1, idempotency_key: "dash-key-1", provider: "mock" })
        .await
        .unwrap();
    eco.confirm_payment(&purchase.id, "ref").await.unwrap();
    let case_id = &ctx.demo.case_id;
    set(pool, &format!(r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "status", "createdAt") VALUES ('old', '{f1}', '{case_id}', 1, 100, 'mock', 'old-key-1', 'FULFILLED', {})"#, at(Duration::days(10)))).await;
    set(pool, &format!(r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "status", "createdAt") VALUES ('free', '{f1}', '{case_id}', 1, 0, 'shards', 'free-key-1', 'FULFILLED', {})"#, at(Duration::days(1)))).await;
    set(pool, r#"UPDATE "Series" SET "status" = 'IN_REVIEW'"#).await;

    let d = admin_dashboard(&ctx.p).await.unwrap();
    assert_eq!(d["queues"], json!({
        "pendingSeries": 1, "pendingSeriesOldestDays": 3, "photoReports": 2, "urgentPhotoReports": 1, "photoReportsOldestDays": 5,
        "seriesReports": 1, "urgentSeriesReports": 1, "seriesReportsOldestDays": 6,
        "messageReports": 1, "messageReportsOldestDays": 2, "accessRequests": 1, "accessRequestsOldestDays": 4,
    }));
    assert_eq!(d["moderation"]["avgPhotoResolutionHours"], json!(2));
    assert_eq!(d["moderation"]["avgSeriesResolutionHours"], json!(8));
    assert_eq!(d["moderation"]["avgMessageResolutionHours"], json!(4));
    assert_eq!(d["moderation"]["handledLast30Days"], 3);
    assert_eq!(d["moderation"]["actionsLast7Days"], json!({ "HIDE_PHOTO": 2, "BAN_USER": 1 }));
    assert_eq!((d["moderation"]["banned"].clone(), d["moderation"]["hiddenPhotos"].clone(), d["moderation"]["suspendedSeries"].clone()), (json!(1), json!(1), json!(0)));
    let pl = &d["platform"];
    assert_eq!(pl["users"], 7, "deleted members excluded");
    assert_eq!(pl["newUsers7"], 5);
    assert_eq!(pl["newUsersTrend"], json!(1.5));
    assert_eq!((pl["creators"].clone(), pl["liveSeries"].clone()), (json!(1), json!(0)));
    assert_eq!((pl["revenue7Cents"].clone(), pl["purchases7"].clone(), pl["revenueTrend"].clone()), (json!(299), json!(1), json!(1.99)));
    assert_eq!((pl["openings7"].clone(), pl["openingsTrend"].clone()), (json!(1), Value::Null));
    let revenue = d["daily"]["revenueCents"].as_array().unwrap();
    assert_eq!(revenue[13]["value"], 299);
    assert_eq!(revenue[3]["value"], 100);
    assert_eq!(revenue[13]["day"], json!(now.format("%Y-%m-%d").to_string()));
    assert_eq!(d["daily"]["openings"][13]["value"], 1);
}
