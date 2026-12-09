//! # Feature: DSA transparency report (art. 15 and 24)
//!
//! Over a period (calendar days in UTC, both included; the previous calendar year by default), what the moderation did:
//! notices by category and source, decisions on notices by type and ground with the median and P90 time to decide,
//! own-initiative actions from the journal (without what notice decisions did), statements of reasons, complaints and
//! their outcome, account suspensions, automated means. Counts and durations only; 1 to 4 shown as "<5".
//!
//! ## What is tested
//! `moderation::dsa_transparency` (`src/server/dsa-transparency.ts`) and `GET /api/admin/transparency`: the tests of
//! `src/server/dsa-transparency.test.ts`.
//!
//! ## How
//! The fixtures of `common::setup`; the decisions go through the real `moderation::dsa` and `moderation::moderation`
//! functions, then the receipt times are moved back with SQL to get known durations.

mod common;

use chrono::{Duration, NaiveDate, Utc};
use common::{send, set, setup, Ctx};
use moderation::dsa::{decide_on_complaint, decide_on_notice, submit_notice, NoticeDecisionInput, NoticeInput};
use moderation::dsa_transparency::{breakdown, default_periods, durations, parse_period, transparency_counts, transparency_report, Breakdown, Cell, Period};
use moderation::moderation::{ban_user, decide_on_photo, report_photo, PhotoDecision};
use platform::{ErrorCode, Locale, Platform};
use serde_json::{json, Value};

const HOUR: i64 = 3_600_000;

fn notice(ctx: &Ctx) -> NoticeInput {
    NoticeInput {
        target_type: "photo".into(),
        target_id: ctx.photo.clone(),
        reason: "PRIVACY".into(),
        explanation: "This is me.".into(),
        name: Some("Ana Martin".into()),
        email: Some("ana@x.fr".into()),
        good_faith: true,
        ..Default::default()
    }
}

/// (kind, id, token) of the complaint link in the last e-mail to `to` that has one.
fn link(p: &Platform, to: &str) -> (String, String, String) {
    let m = p.mailer.sent().into_iter().filter(|m| m.to == to && m.text.contains("/dsa/complaint?")).last().expect("an e-mail");
    let start = m.text.find("/dsa/complaint?").expect("a complaint link");
    let raw = m.text[start..].split_whitespace().next().unwrap();
    let url = url::Url::parse(&format!("http://x{raw}")).unwrap();
    let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    let kind = if q.contains_key("s") { "s" } else { "n" };
    (kind.into(), q[kind].clone(), q["t"].clone())
}

fn act(decision: &str, ground: &str) -> NoticeDecisionInput {
    NoticeDecisionInput { decision: decision.into(), ground: Some(ground.into()), clause: Some("c".into()), facts: Some("f".into()), note: None }
}

fn recent() -> Period {
    let today = Utc::now().date_naive();
    Period { from: today - Duration::days(2), to: today }
}

/// Same scenario as the TypeScript test: 8 notices (6 privacy, 1 scam, 1 child abuse anonymous), 7 decided; a photo
/// hidden automatically then removed on reports; an own-initiative ban; 3 complaints (maintained, partly reversed, open).
async fn seed(ctx: &Ctx) {
    // The public DSA tools (notices, statements e-mailed on member reports) are behind the flag `dsa`, off by default; the
    // report itself is for moderators and does not depend on it.
    ctx.set_flag("dsa", true).await;
    let p = &ctx.p;
    let mut ip = 0;
    let mut next_ip = || {
        ip += 1;
        format!("203.0.113.{ip}")
    };
    let mut privacy = Vec::new();
    for _ in 0..6 {
        privacy.push(submit_notice(p, &notice(ctx), &next_ip(), None, Locale::EN).await.unwrap().id);
    }
    let scam = submit_notice(p, &NoticeInput { target_type: "series".into(), target_id: ctx.demo.series_slug.clone(), reason: "SCAM_OR_FRAUD".into(), ..notice(ctx) }, &next_ip(), None, Locale::EN).await.unwrap().id;
    let csam = submit_notice(p, &NoticeInput { target_type: "creator".into(), target_id: "lunarivera".into(), reason: "CHILD_SEXUAL_ABUSE".into(), name: None, email: None, ..notice(ctx) }, &next_ip(), None, Locale::EN)
        .await
        .unwrap()
        .id;

    decide_on_notice(p, &ctx.admin, &privacy[0], &act("REMOVED", "ILLEGAL")).await.unwrap();
    let creator_mail = "luna@onlycase.local";
    let removed = link(p, creator_mail);
    for id in &privacy[1..5] {
        decide_on_notice(p, &ctx.admin, id, &NoticeDecisionInput { decision: "NO_ACTION".into(), ..Default::default() }).await.unwrap();
    }

    common::own(ctx.pool(), &ctx.fans[0], &ctx.other_photo).await;
    report_photo(p, &ctx.fans[0], &ctx.other_photo, "MINOR", None).await.unwrap();
    decide_on_photo(p, &ctx.admin, &ctx.other_photo, PhotoDecision::Remove, None, Some("Looks under 18.")).await.unwrap();
    let own_statement = link(p, creator_mail);
    ban_user(p, &ctx.admin, &ctx.fans[1], Some("spam")).await.unwrap();

    decide_on_notice(p, &ctx.admin, &scam, &act("RESTRICTED", "TERMS")).await.unwrap();
    let scam_link = link(p, "ana@x.fr");

    let c1 = moderation::dsa::submit_complaint(p, &removed.0, &removed.1, &removed.2, "It is my photo.", &next_ip()).await.unwrap();
    decide_on_complaint(p, &ctx.admin, &c1.id, "UPHELD", "n").await.unwrap();
    let c2 = moderation::dsa::submit_complaint(p, &own_statement.0, &own_statement.1, &own_statement.2, "I am 25.", &next_ip()).await.unwrap();
    set(ctx.pool(), &format!(r#"UPDATE "Statement" SET "effects" = '{{}}' WHERE "id" = '{}'"#, own_statement.1)).await;
    decide_on_complaint(p, &ctx.admin, &c2.id, "REVERSED", "n").await.unwrap();
    moderation::dsa::submit_complaint(p, &scam_link.0, &scam_link.1, &scam_link.2, "Still a scam.", &next_ip()).await.unwrap();

    decide_on_notice(p, &ctx.admin, &csam, &act("ACCOUNT_SUSPENDED", "ILLEGAL")).await.unwrap();

    // Times to decide: 1, 2, 3, 4, 5, 6 and 10 hours.
    let ids: Vec<(String,)> = sqlx::query_as(r#"SELECT "id" FROM "Notice" WHERE "status" = 'DECIDED' ORDER BY "resolvedAt", "id""#).fetch_all(ctx.pool()).await.unwrap();
    for ((id,), h) in ids.iter().zip([1, 2, 3, 4, 5, 6, 10]) {
        set(ctx.pool(), &format!(r#"UPDATE "Notice" SET "createdAt" = "resolvedAt" - interval '{h} hours' WHERE "id" = '{id}'"#)).await;
    }
}

fn counts(c: &[(&str, i64)]) -> Vec<(String, i64)> {
    c.iter().map(|(k, n)| (k.to_string(), *n)).collect()
}

fn owned(v: &[(&str, i64)]) -> Vec<(String, i64)> {
    counts(v)
}

/// The aggregates on seeded data, then the published report: floored, durations in hours, no personal data.
#[tokio::test]
async fn counts_notices_decisions_own_initiatives_complaints_and_suspensions() {
    let ctx = setup().await;
    seed(&ctx).await;
    let c = transparency_counts(&ctx.p, recent()).await.unwrap();
    assert_eq!(
        counts(&c.notices_by_category),
        owned(&[("CHILD_SEXUAL_ABUSE", 1), ("NON_CONSENSUAL_INTIMATE", 0), ("HATE_OR_VIOLENCE", 0), ("TERRORISM", 0), ("INTELLECTUAL_PROPERTY", 0), ("PRIVACY", 6), ("SCAM_OR_FRAUD", 1), ("OTHER_ILLEGAL", 0)])
    );
    assert_eq!(counts(&c.decisions_by_type), owned(&[("NO_ACTION", 4), ("REMOVED", 1), ("RESTRICTED", 1), ("ACCOUNT_SUSPENDED", 1)]));
    assert_eq!(counts(&c.decisions_by_ground), owned(&[("ILLEGAL", 2), ("TERMS", 1), ("NONE", 4)]));
    let mut hours: Vec<i64> = c.decision_durations.iter().map(|ms| (*ms as f64 / HOUR as f64).round() as i64).collect();
    hours.sort();
    assert_eq!(hours, vec![1, 2, 3, 4, 5, 6, 10]);
    assert_eq!(
        counts(&c.own),
        owned(&[("HIDE_PHOTO", 1), ("AUTOMATIC_HIDE_PHOTO", 1), ("SUSPEND_SERIES", 0), ("BAN_USER", 1), ("REJECT_PHOTO", 0), ("REJECT_SERIES", 0), ("MESSAGE_REPORT_ACTIONED", 0)])
    );
    assert_eq!(common::count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog" WHERE "action" IN ('HIDE_PHOTO', 'SUSPEND_SERIES', 'BAN_USER')"#).await, 6);
    assert_eq!(counts(&c.own_statements_by_type), owned(&[("REMOVED", 1), ("RESTRICTED", 0), ("ACCOUNT_SUSPENDED", 0)]));
    assert_eq!(counts(&c.own_statements_by_ground), owned(&[("ILLEGAL", 0), ("TERMS", 1)]));
    assert_eq!(counts(&c.complaints_by_complainant), owned(&[("PERSON_AFFECTED", 2), ("NOTIFIER", 1)]));
    assert_eq!(c.complaints_open, 1);
    assert_eq!(counts(&c.outcomes), owned(&[("MAINTAINED", 1), ("REVERSED", 0), ("PARTIALLY_REVERSED", 1)]));
    assert_eq!(c.complaint_durations.len(), 2);
    assert_eq!(counts(&c.suspensions), owned(&[("ON_NOTICES", 1), ("OWN_INITIATIVE", 1)]));

    let r = transparency_report(&ctx.p, recent()).await.unwrap();
    assert_eq!(
        r["notices"],
        json!({
            "received": 8,
            "byCategory": { "CHILD_SEXUAL_ABUSE": "<5", "NON_CONSENSUAL_INTIMATE": 0, "HATE_OR_VIOLENCE": 0, "TERRORISM": 0, "INTELLECTUAL_PROPERTY": 0, "PRIVACY": 6, "SCAM_OR_FRAUD": "<5", "OTHER_ILLEGAL": 0 },
            "bySource": { "INDIVIDUALS": 8, "TRUSTED_FLAGGERS": 0, "AUTHORITIES": 0 },
            "authorityOrders": 0,
        })
    );
    assert_eq!(
        r["noticeDecisions"],
        json!({ "total": 7, "byType": { "NO_ACTION": "<5", "REMOVED": "<5", "RESTRICTED": "<5", "ACCOUNT_SUSPENDED": "<5" }, "byGround": { "ILLEGAL": "<5", "TERMS": "<5", "NONE": "<5" }, "medianHours": 4, "p90Hours": 10 })
    );
    assert_eq!(r["ownInitiative"]["total"], "<5");
    assert_eq!(
        r["complaints"],
        json!({ "received": "<5", "byComplainant": { "PERSON_AFFECTED": "<5", "NOTIFIER": "<5" }, "stillOpen": "<5", "decided": "<5", "outcomes": { "MAINTAINED": "<5", "REVERSED": 0, "PARTIALLY_REVERSED": "<5" }, "medianHours": null })
    );
    assert_eq!(r["accountSuspensions"], json!({ "total": "<5", "ON_NOTICES": "<5", "OWN_INITIATIVE": "<5" }));
    assert_eq!(r["automatedMeans"], json!({ "contentAnalysis": "none", "automatedHiding": "pending human review", "automaticHides": "<5", "decisionAfterReview": "moderator" }));
    assert_eq!(r["smallCountFloor"], 5);

    // No personal data: no e-mail, no id, no name, no label, no free text.
    let text = r.to_string();
    assert!(!text.contains('@'), "{text}");
    let mut secrets: Vec<String> = Vec::new();
    for sql in [
        r#"SELECT "id" FROM "User""#, r#"SELECT "username" FROM "User""#, r#"SELECT "email" FROM "User""#, r#"SELECT "id" FROM "Notice""#, r#"SELECT "targetId" FROM "Notice""#,
        r#"SELECT "targetLabel" FROM "Notice""#, r#"SELECT "id" FROM "Photo""#, r#"SELECT "title" FROM "Photo""#, r#"SELECT "id" FROM "Statement""#, r#"SELECT "id" FROM "Complaint""#,
    ] {
        let rows: Vec<(String,)> = sqlx::query_as(sql).fetch_all(ctx.pool()).await.unwrap();
        secrets.extend(rows.into_iter().map(|(s,)| s));
    }
    secrets.extend(["Ana Martin", "Golden Hour", "I am 25.", "lunarivera", "golden-hour"].map(String::from));
    for s in secrets {
        assert!(!text.contains(&s), "{s} in {text}");
    }
}

/// 1 to 4 hidden; one more cell when a single hidden one could be found back from the total; durations below 5: null.
#[test]
fn small_counts_and_durations() {
    let b = |v: &[(&'static str, i64)]| serde_json::to_value(breakdown(v)).unwrap();
    assert_eq!(b(&[("a", 10), ("b", 2), ("c", 7), ("d", 0)]), json!({ "a": 10, "b": "<5", "c": "<5", "d": 0 }));
    assert_eq!(b(&[("a", 10), ("b", 2), ("c", 3)]), json!({ "a": 10, "b": "<5", "c": "<5" }));
    assert_eq!(b(&[("a", 10), ("b", 0), ("c", 5)]), json!({ "a": 10, "b": 0, "c": 5 }));
    assert_eq!(breakdown(&[("a", 3), ("b", 0)]), Breakdown(vec![("a", Cell::Small), ("b", Cell::N(0))]));
    let h = |v: &[i64]| durations(&v.iter().map(|x| x * HOUR).collect::<Vec<_>>());
    assert_eq!(h(&[1, 2, 3, 4]), (None, None));
    assert_eq!(h(&[1, 2, 3, 4, 5]), (Some(3.0), Some(5.0)));
    assert_eq!(h(&[1, 2, 3, 4, 5, 6, 7, 8, 9, 30]), (Some(5.5), Some(9.0)));
}

/// Calendar days in UTC, both included; the previous year by default; bad dates, a reversed or too long period refused.
#[tokio::test]
async fn the_period_bounds() {
    let ctx = setup().await;
    for at in ["2024-12-31 23:59:59.999", "2025-01-01 00:00:00", "2025-12-31 23:59:59.999", "2026-01-01 00:00:00"] {
        set(
            ctx.pool(),
            &format!(
                r#"INSERT INTO "Notice" ("id", "targetType", "targetId", "targetLabel", "location", "reason", "explanation", "createdAt") VALUES ('{}', 'PHOTO', 'x', 'x', 'x', 'PRIVACY', 'x', '{at}')"#,
                platform::db::new_id()
            ),
        )
        .await;
    }
    let now = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap().and_hms_opt(10, 0, 0).unwrap();
    assert_eq!(default_periods(now), (("2025-01-01".into(), "2025-12-31".into()), ("2026-01-01".into(), "2026-12-01".into())));
    let p = parse_period(None, None, now).unwrap();
    assert_eq!(p, Period { from: NaiveDate::from_ymd_opt(2025, 1, 1).unwrap(), to: NaiveDate::from_ymd_opt(2025, 12, 31).unwrap() });
    let privacy = |c: moderation::dsa_transparency::TransparencyCounts| c.notices_by_category.iter().find(|(k, _)| *k == "PRIVACY").unwrap().1;
    assert_eq!(privacy(transparency_counts(&ctx.p, p).await.unwrap()), 2);
    assert_eq!(privacy(transparency_counts(&ctx.p, parse_period(Some("2026-01-01"), Some("2026-01-01"), now).unwrap()).await.unwrap()), 1);
    assert_eq!(privacy(transparency_counts(&ctx.p, parse_period(Some("2026-01-01"), None, now).unwrap()).await.unwrap()), 1);
    assert_eq!(transparency_report(&ctx.p, p).await.unwrap()["period"], json!({ "from": "2025-01-01", "to": "2025-12-31" }));
    for (f, t) in [("2025-02-30", "2025-03-01"), ("2025-1-1", "2025-02-01"), ("2025-03-01", "2025-02-01"), ("2020-01-01", "2023-12-31")] {
        assert_eq!(parse_period(Some(f), Some(t), now).unwrap_err().code(), Some(ErrorCode::INVALID_INPUT), "{f} {t}");
    }
}

/// `GET /api/admin/transparency`: 401 signed out, 404 for a member, the report for a moderator; a bad date is a 400.
#[tokio::test]
async fn the_route_is_for_moderators_only() {
    let ctx = setup().await;
    assert_eq!(send(&ctx.p, "GET", "/api/admin/transparency", None, None).await.0, 401);
    let fan = ctx.session_for(&ctx.fans[0]).await;
    assert_eq!(send(&ctx.p, "GET", "/api/admin/transparency", Some(&fan), None).await.0, 404);
    let admin = ctx.session_for(&ctx.admin).await;
    let (status, body, headers) = send(&ctx.p, "GET", "/api/admin/transparency", Some(&admin), None).await;
    assert_eq!(status, 200);
    assert_eq!(headers["cache-control"], "no-store");
    let y = Utc::now().date_naive().format("%Y").to_string().parse::<i32>().unwrap();
    assert_eq!(body["period"], json!({ "from": format!("{}-01-01", y - 1), "to": format!("{}-12-31", y - 1) }));
    let today = Utc::now().date_naive().format("%Y-%m-%d").to_string();
    let (_, body, _) = send(&ctx.p, "GET", &format!("/api/admin/transparency?from={y}-01-01&to={today}"), Some(&admin), None).await;
    assert_eq!(body["period"], json!({ "from": format!("{y}-01-01"), "to": today }));
    let _: &Value = &body;
    assert_eq!(send(&ctx.p, "GET", "/api/admin/transparency?from=2025-13-01", Some(&admin), None).await.0, 400);
}
