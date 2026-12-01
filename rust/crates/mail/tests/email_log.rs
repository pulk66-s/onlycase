//! # Feature: the email log of the admin panel
//!
//! The super admin sees who received which email (newest first, 100 per page), finds a recipient by address or by
//! username, filters the failures, and sees how many emails were sent and failed over the last 7 days. Entries older than
//! 180 days are deleted whenever the log is read.
//!
//! ## What is tested
//! `email_log::list_email_log` (src/email_log.rs).
//!
//! ## How
//! Port of `src/server/email-log.test.ts`, plus paging, the `before` cursor, the 7-day counters and the search semantics
//! of Prisma's `contains` (no escaping of `%` and `_`). Rows are written by `send_mail` or directly in SQL with chosen
//! dates.

mod common;

use common::with_transport;
use mail::email_log::{list_email_log, EmailLogFilter, EmailStatus, EMAIL_LOG_DAYS};
use mail::{mails, send_mail};
use platform::{Locale, MailTransport, Platform, Settings};
use test_support::{create_user, NewUser, TestDb};

async fn row(db: &TestDb, to: &str, status: &str, minutes_ago: i64) {
    sqlx::query(
        r#"INSERT INTO "EmailLog" ("id", "to", "kind", "subject", "status", "error", "createdAt")
           VALUES (gen_random_uuid()::text, $1, 'VERIFY', 's', $2::"EmailStatus", NULL, now() - make_interval(mins => $3::int))"#,
    )
    .bind(to)
    .bind(status)
    .bind(minutes_ago as i32)
    .execute(&db.pool)
    .await
    .unwrap();
}

fn filter(q: Option<&str>, status: Option<EmailStatus>, before: Option<&str>) -> EmailLogFilter {
    EmailLogFilter { q: q.map(Into::into), status, before: before.map(Into::into) }
}

async fn setup() -> (TestDb, std::sync::Arc<Platform>) {
    let db = TestDb::new().await;
    let p = with_transport(db.pool.clone(), Settings::development(), MailTransport::memory());
    (db, p)
}

/// Every email `send_mail` lets out is listed with its template, recipient, status and the recipient's username (when
/// an account has that address, whatever its case); the 7-day counters follow.
#[tokio::test]
async fn records_every_email_with_its_template_and_recipient() {
    let (db, p) = setup().await;
    create_user(&db.pool, NewUser { email: "alice@x.fr", username: "alice", ..Default::default() }).await;
    send_mail(&p, mails::reset("Alice@X.fr", "http://localhost/?reset=secret", Locale::EN)).await.unwrap();
    send_mail(&p, mails::verify("stranger@y.fr", "http://localhost/verify", Locale::EN)).await.unwrap();

    let page = list_email_log(&p, EmailLogFilter::default()).await.unwrap();
    let got: Vec<(String, String, String, Option<String>)> = page.emails.iter().map(|m| (m.to.clone(), m.kind.clone(), m.status.clone(), m.username.clone())).collect();
    assert_eq!(got, vec![("stranger@y.fr".into(), "VERIFY".into(), "SENT".into(), None), ("alice@x.fr".into(), "RESET".into(), "SENT".into(), Some("alice".into()))]);
    assert_eq!((page.last7_days.sent, page.last7_days.failed, page.more), (2, 0, false));
}

/// A recipient is found by part of the address or of the username (any case), and failures can be filtered.
#[tokio::test]
async fn finds_a_recipient_by_address_or_username_and_filters_the_failures() {
    let (db, p) = setup().await;
    create_user(&db.pool, NewUser { email: "bob@x.fr", username: "bobby", ..Default::default() }).await;
    send_mail(&p, mails::reset("bob@x.fr", "l", Locale::EN)).await.unwrap();
    send_mail(&p, mails::reset("carol@x.fr", "l", Locale::EN)).await.unwrap();
    sqlx::query(r#"INSERT INTO "EmailLog" ("id", "to", "kind", "subject", "status", "error") VALUES ('f', 'carol@x.fr', 'RECEIPT', 'Invoice', 'FAILED', 'mailbox full')"#)
        .execute(&db.pool)
        .await
        .unwrap();

    let tos = |page: mail::email_log::EmailLogPage| page.emails.into_iter().map(|m| m.to).collect::<Vec<_>>();
    assert_eq!(tos(list_email_log(&p, filter(Some("BOBB"), None, None)).await.unwrap()), vec!["bob@x.fr"]);
    assert_eq!(list_email_log(&p, filter(Some(" carol "), None, None)).await.unwrap().emails.len(), 2);
    let failed = list_email_log(&p, filter(None, Some(EmailStatus::Failed), None)).await.unwrap();
    assert_eq!(failed.emails.iter().map(|m| (m.to.clone(), m.error.clone())).collect::<Vec<_>>(), vec![("carol@x.fr".to_string(), Some("mailbox full".to_string()))]);
    assert_eq!(failed.last7_days.failed, 1);
}

/// Like Prisma's `contains`, `_` and `%` in the search are wildcards (not escaped).
#[tokio::test]
async fn the_search_keeps_prisma_wildcards() {
    let (db, p) = setup().await;
    row(&db, "axb@x.fr", "SENT", 1).await;
    row(&db, "a_b@x.fr", "SENT", 2).await;
    assert_eq!(list_email_log(&p, filter(Some("a_b"), None, None)).await.unwrap().emails.len(), 2);
    assert_eq!(list_email_log(&p, filter(Some("%@x"), None, None)).await.unwrap().emails.len(), 2);
}

/// Entries older than 180 days are deleted when the log is read.
#[tokio::test]
async fn drops_entries_older_than_the_retention_period() {
    let (db, p) = setup().await;
    row(&db, "old@x.fr", "SENT", (EMAIL_LOG_DAYS * 24 + 24) * 60).await;
    send_mail(&p, mails::verify("new@x.fr", "l", Locale::EN)).await.unwrap();
    let page = list_email_log(&p, EmailLogFilter::default()).await.unwrap();
    assert_eq!(page.emails.iter().map(|m| m.to.as_str()).collect::<Vec<_>>(), vec!["new@x.fr"]);
    let left: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "EmailLog""#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(left, 1);
}

/// 100 per page, newest first, `more` when there are others; `before` (an ISO date) gives the next page; an invalid
/// date is ignored.
#[tokio::test]
async fn pages_of_one_hundred_with_a_before_cursor() {
    let (db, p) = setup().await;
    for i in 0..105 {
        row(&db, &format!("u{i}@x.fr"), "SENT", i).await;
    }
    let first = list_email_log(&p, EmailLogFilter::default()).await.unwrap();
    assert_eq!((first.emails.len(), first.more, first.emails[0].to.as_str()), (100, true, "u0@x.fr"));
    let cursor = platform::time::iso::format(&first.emails[99].created_at);
    let next = list_email_log(&p, filter(None, None, Some(&cursor))).await.unwrap();
    assert_eq!((next.emails.len(), next.more, next.emails[0].to.as_str()), (5, false, "u100@x.fr"));
    assert_eq!(list_email_log(&p, filter(None, None, Some("not a date"))).await.unwrap().emails.len(), 100);
}

/// The counters only count the last 7 days.
#[tokio::test]
async fn counters_cover_the_last_seven_days() {
    let (db, p) = setup().await;
    row(&db, "a@x.fr", "SENT", 60).await;
    row(&db, "b@x.fr", "SENT", 8 * 24 * 60).await;
    row(&db, "c@x.fr", "FAILED", 6 * 24 * 60).await;
    let page = list_email_log(&p, EmailLogFilter::default()).await.unwrap();
    assert_eq!((page.last7_days.sent, page.last7_days.failed), (1, 1));
}
