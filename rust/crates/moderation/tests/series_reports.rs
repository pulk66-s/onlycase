//! # Feature: members report whole collections, moderators settle the reports
//!
//! Any member who can see a collection (LIVE or ARCHIVED) may report it, owner or not, once, with a reason; `OTHER`
//! needs details; its creator cannot. A report never takes the collection down by itself, even for a serious reason:
//! a moderator decides. The queue lists one entry per collection (serious first, then oldest); a decision settles all
//! its open reports at once: dismiss, suspend the collection, or ban the creator.
//!
//! ## What is tested
//! `report_series`, `list_series_report_queue`, `decide_on_series`, `moderation_counts` (`openSeries`), the routes
//! `POST /api/series/{slug}/report`, `GET /api/admin/series-reports`, `POST /api/admin/series-reports/{seriesId}`:
//! the "reporting a collection" tests of `src/server/moderation.test.ts`, plus the alert email and the HTTP contract.
//!
//! ## How
//! The fixtures of `common::setup` (the demo collection `golden-hour`, three fans owning a photo of it); state read
//! back in SQL.

mod common;

use axum::http::StatusCode;
use common::{count, member, send, set, setup};
use moderation::moderation::{decide_on_series, list_moderation_log, list_series_report_queue, moderation_counts, report_series, restore_series, SeriesDecision};
use platform::ErrorCode;
use serde_json::json;

fn code<T: std::fmt::Debug>(r: platform::Result<T>) -> ErrorCode {
    r.unwrap_err().code().expect("an app error")
}

/// The creator: INVALID_INPUT; an unknown slug: NOT_FOUND; OTHER without details: INVALID_INPUT; a member who owns
/// nothing can report, details trimmed; a second report by the same member: ALREADY_REPORTED.
#[tokio::test]
async fn is_open_to_any_member_who_can_see_it_owner_or_not_once_but_not_to_its_creator() {
    let ctx = setup().await;
    let p = &ctx.p;
    let stranger = member(ctx.pool(), "stranger").await;
    let own = report_series(p, &ctx.demo.creator_user_id, "golden-hour", "COPYRIGHT", None).await.unwrap_err();
    assert_eq!((own.code(), own.message()), (Some(ErrorCode::INVALID_INPUT), "You cannot report your own collection.".to_string()));
    assert_eq!(code(report_series(p, &stranger, "nope", "COPYRIGHT", None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(report_series(p, &stranger, "golden-hour", "OTHER", None).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(report_series(p, &stranger, "golden-hour", "BORING", None).await), ErrorCode::INVALID_INPUT);
    assert!(report_series(p, &stranger, "golden-hour", "OTHER", Some("  fake creator ")).await.unwrap().ok);
    report_series(p, &ctx.fans[0], "golden-hour", "COPYRIGHT", None).await.unwrap();
    let again = report_series(p, &stranger, "golden-hour", "COPYRIGHT", None).await.unwrap_err();
    assert_eq!((again.code(), again.message()), (Some(ErrorCode::ALREADY_REPORTED), "You already reported this collection.".to_string()));
    let details: Option<String> =
        common::scalar(ctx.pool(), &format!(r#"SELECT "details" FROM "SeriesReport" WHERE "reporterId" = '{stranger}'"#)).await;
    assert_eq!(details.as_deref(), Some("fake creator"));
}

/// A suspended collection (or a draft) is not on public view: NOT_FOUND. An archived one can still be reported.
#[tokio::test]
async fn refuses_a_collection_that_is_not_on_public_view() {
    let ctx = setup().await;
    for status in ["SUSPENDED", "DRAFT", "IN_REVIEW"] {
        set(ctx.pool(), &format!(r#"UPDATE "Series" SET "status" = '{status}' WHERE "id" = '{}'"#, ctx.demo.series_id)).await;
        assert_eq!(code(report_series(&ctx.p, &ctx.fans[0], "golden-hour", "MINOR", None).await), ErrorCode::NOT_FOUND);
    }
    set(ctx.pool(), &format!(r#"UPDATE "Series" SET "status" = 'ARCHIVED' WHERE "id" = '{}'"#, ctx.demo.series_id)).await;
    report_series(&ctx.p, &ctx.fans[0], "golden-hour", "MINOR", None).await.unwrap();
}

/// Reports share the 10-per-hour limit of photo reports.
#[tokio::test]
async fn reports_are_rate_limited_per_member() {
    let ctx = setup().await;
    for _ in 0..10 {
        set(ctx.pool(), &format!(r#"INSERT INTO "RateLimitHit" ("key", "at") VALUES ('report:{}', now())"#, ctx.fans[0])).await;
    }
    assert_eq!(code(report_series(&ctx.p, &ctx.fans[0], "golden-hour", "COPYRIGHT", None).await), ErrorCode::RATE_LIMITED);
}

/// Three MINOR reports: the collection stays LIVE and nothing is journaled.
#[tokio::test]
async fn never_takes_the_collection_down_by_itself_even_for_a_serious_reason() {
    let ctx = setup().await;
    for fan in &ctx.fans {
        report_series(&ctx.p, fan, "golden-hour", "MINOR", None).await.unwrap();
    }
    assert_eq!(ctx.series_status().await, "LIVE");
    assert!(list_moderation_log(&ctx.p).await.unwrap().is_empty());
}

/// The open queue (serious flag, reports with reporter and details), the counts, then a dismissal: reports DISMISSED,
/// the collection stays LIVE, DISMISS_REPORTS journaled on the collection, the entry moves to "done"; a second
/// decision is NOT_FOUND "These reports were already handled.".
#[tokio::test]
async fn lists_reported_collections_serious_first_and_settles_them() {
    let ctx = setup().await;
    let p = &ctx.p;
    report_series(p, &ctx.fans[0], "golden-hour", "NON_CONSENSUAL", Some("no consent")).await.unwrap();
    let queue = list_series_report_queue(p, true).await.unwrap();
    assert_eq!(queue.iter().map(|q| (q.series.id.as_str(), q.urgent)).collect::<Vec<_>>(), vec![(ctx.demo.series_id.as_str(), true)]);
    assert_eq!(queue[0].series.cover_url, "/api/series/golden-hour/cover");
    assert_eq!(queue[0].series.status, "LIVE");
    assert!(queue[0].series.photo_count > 0);
    assert_eq!((queue[0].reports[0].reason.as_str(), queue[0].reports[0].reporter.as_str(), queue[0].reports[0].details.as_deref()), ("NON_CONSENSUAL", "fan0", Some("no consent")));
    let counts = moderation_counts(p).await.unwrap();
    assert_eq!((counts.open_series, counts.open_photos), (1, 0));

    decide_on_series(p, &ctx.admin, &ctx.demo.series_id, SeriesDecision::Dismiss, Some(" fine "), Some("f")).await.unwrap();
    assert_eq!(ctx.series_status().await, "LIVE");
    assert_eq!(count(ctx.pool(), &format!(r#"SELECT count(*) FROM "SeriesReport" WHERE "status" = 'DISMISSED' AND "resolvedById" = '{}'"#, ctx.admin)).await, 1);
    let log = list_moderation_log(p).await.unwrap();
    assert_eq!(log.iter().map(|l| (l.action.as_str(), l.note.as_deref())).collect::<Vec<_>>(), vec![("DISMISS_REPORTS", Some("fine"))]);
    assert!(list_series_report_queue(p, true).await.unwrap().is_empty());
    assert_eq!(list_series_report_queue(p, false).await.unwrap()[0].series.id, ctx.demo.series_id);
    let err = decide_on_series(p, &ctx.admin, &ctx.demo.series_id, SeriesDecision::Dismiss, None, Some("f")).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::NOT_FOUND), "These reports were already handled.".to_string()));
    assert_eq!(code(decide_on_series(p, &ctx.admin, "unknown", SeriesDecision::Dismiss, None, Some("f")).await), ErrorCode::NOT_FOUND);
}

/// Suspending: SUSPENDED, reports ACTIONED. After a restore and a new report, banning the creator suspends the
/// collection again and bans the account; SUSPEND_SERIES and BAN_USER are journaled.
#[tokio::test]
async fn suspends_the_collection_or_bans_its_creator() {
    let ctx = setup().await;
    let p = &ctx.p;
    report_series(p, &ctx.fans[0], "golden-hour", "COPYRIGHT", None).await.unwrap();
    decide_on_series(p, &ctx.admin, &ctx.demo.series_id, SeriesDecision::SuspendSeries, None, Some("f")).await.unwrap();
    assert_eq!(ctx.series_status().await, "SUSPENDED");
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "SeriesReport" WHERE "status" = 'ACTIONED'"#).await, 1);

    restore_series(p, &ctx.admin, &ctx.demo.series_id, None).await.unwrap();
    report_series(p, &ctx.fans[1], "golden-hour", "ILLEGAL", None).await.unwrap();
    decide_on_series(p, &ctx.admin, &ctx.demo.series_id, SeriesDecision::BanCreator, Some("repeat offender"), Some("f")).await.unwrap();
    assert_eq!(ctx.series_status().await, "SUSPENDED");
    assert_eq!(count(ctx.pool(), &format!(r#"SELECT count(*) FROM "User" WHERE "id" = '{}' AND "bannedAt" IS NOT NULL"#, ctx.demo.creator_user_id)).await, 1);
    let actions: Vec<String> = list_moderation_log(p).await.unwrap().into_iter().map(|l| l.action).collect();
    assert!(actions.contains(&"SUSPEND_SERIES".to_string()) && actions.contains(&"BAN_USER".to_string()), "{actions:?}");
}

/// Each report emails the moderators in the background (SERIES_REPORTED, link to the collections tab).
#[tokio::test]
async fn a_report_emails_the_moderators() {
    let ctx = setup().await;
    report_series(&ctx.p, &ctx.fans[0], "golden-hour", "COPYRIGHT", Some(" Mine ")).await.unwrap();
    let mut sent = Vec::new();
    for _ in 0..300 {
        sent = ctx.p.mailer.sent();
        if !sent.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!((sent.len(), sent[0].to.as_str(), sent[0].subject.as_str()), (1, "admin@test.local", "Collection reported: Golden Hour"));
    assert!(sent[0].text.starts_with("@fan0 reported the collection \"Golden Hour\" by @"), "{}", sent[0].text);
    assert!(sent[0].text.contains("Reason: Stolen or copyrighted image\n« Mine »"), "{}", sent[0].text);
    assert!(sent[0].text.ends_with("http://localhost:3000/#admin=collections"), "{}", sent[0].text);
    ctx.p.mailer.clear();
    report_series(&ctx.p, &ctx.fans[1], "golden-hour", "MINOR", None).await.unwrap();
    for _ in 0..300 {
        if !ctx.p.mailer.sent().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(ctx.p.mailer.sent()[0].subject, "Urgent collection report: Golden Hour");
}

/// Over HTTP: the member's report (zod body, 404 for an unknown slug), the admin queue and a decision.
#[tokio::test]
async fn the_routes() {
    let ctx = setup().await;
    let admin = ctx.session_for(&ctx.admin).await;
    let stranger = member(ctx.pool(), "stranger").await;
    let fan = ctx.session_for(&stranger).await;
    let (status, body, _) = send(&ctx.p, "POST", "/api/series/golden-hour/report", Some(&fan), Some(r#"{"reason":"WHATEVER"}"#)).await;
    assert_eq!((status, body["error"]["code"].as_str()), (StatusCode::BAD_REQUEST, Some("INVALID_BODY")));
    let (status, _, _) = send(&ctx.p, "POST", "/api/series/nope/report", Some(&fan), Some(r#"{"reason":"COPYRIGHT"}"#)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, body, _) = send(&ctx.p, "POST", "/api/series/golden-hour/report", Some(&fan), Some(r#"{"reason":"COPYRIGHT","details":null}"#)).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "ok": true })));

    let (status, _, _) = send(&ctx.p, "GET", "/api/admin/series-reports", Some(&fan), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND); // requireAdmin hides the panel from members
    let (status, queue, _) = send(&ctx.p, "GET", "/api/admin/series-reports", Some(&admin), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(queue["items"][0]["series"]["slug"], "golden-hour");
    assert_eq!(queue["items"][0]["reports"][0]["reporter"], "stranger");
    assert_eq!(queue["items"][0]["urgent"], false);

    let uri = format!("/api/admin/series-reports/{}", ctx.demo.series_id);
    let (status, _, _) = send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"decision":"remove"}"#)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, body, _) = send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"decision":"dismiss","note":null}"#)).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "ok": true })));
    assert_eq!(send(&ctx.p, "GET", "/api/admin/series-reports", Some(&admin), None).await.1, json!({ "items": [] }));
    let (_, done, _) = send(&ctx.p, "GET", "/api/admin/series-reports?view=done", Some(&admin), None).await;
    assert_eq!(done["items"][0]["reports"][0]["status"], "DISMISSED");
}
