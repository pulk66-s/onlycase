//! # Feature: sending an email, and logging every attempt
//!
//! `send_mail` hands an email to the SMTP server (`SMTP_URL`), from `MAIL_FROM` (default
//! "OnlyCase <no-reply@onlycase.local>"). Without SMTP configured it prints the email to the console in development and
//! refuses in production (`MAIL_UNAVAILABLE`, 503). Every attempt is recorded in the email log (recipient lowercased,
//! template, subject, SENT or FAILED with the error), never the body; a failure is returned to the caller. In
//! development with `MAIL_DEV_LINKS=1`, the first link of each email is kept per recipient so the app can open it
//! without a mailbox.
//!
//! ## What is tested
//! `send_mail`, `dev_links_enabled`, `dev_link_for`, `email_log::record_email` (src/send.rs, src/email_log.rs).
//!
//! ## How
//! Real database (one per test); the transport is the platform's memory transport (captures what is delivered), the
//! unconfigured one (no SMTP) or a failing one. The log is read back in SQL.

mod common;

use common::{log_rows, with_transport};
use mail::email_log::{record_email, EmailEntry, EmailStatus};
use mail::{dev_link_for, dev_links_enabled, mails, send_mail, Mail};
use platform::{ErrorCode, Locale, MailTransport, Settings};
use test_support::TestDb;

/// A delivered email goes out from the default sender, with its text and HTML parts, and is logged SENT.
#[tokio::test]
async fn delivers_and_logs_sent() {
    let db = TestDb::new().await;
    let p = with_transport(db.pool.clone(), Settings::development(), MailTransport::memory());
    let mut m = mails::verify("Alice@X.fr ", "http://localhost/verify", Locale::En);
    m.html = Some("<p>x</p>".into());
    send_mail(&p, m).await.unwrap();
    let sent = p.mailer.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!((sent[0].from.as_str(), sent[0].to.as_str()), ("OnlyCase <no-reply@onlycase.local>", "Alice@X.fr "));
    assert_eq!(sent[0].html.as_deref(), Some("<p>x</p>"));
    assert_eq!(log_rows(&db.pool).await, vec![("alice@x.fr".into(), "VERIFY".into(), "Confirm your OnlyCase email address".into(), "SENT".into(), None)]);
}

/// `MAIL_FROM` replaces the default sender (even empty, as `??` only replaces an unset variable).
#[tokio::test]
async fn the_sender_comes_from_mail_from() {
    let db = TestDb::new().await;
    let p = with_transport(db.pool.clone(), Settings::development().with("MAIL_FROM", "Team <team@x.fr>"), MailTransport::memory());
    send_mail(&p, mails::reset("a@x.fr", "l", Locale::En)).await.unwrap();
    assert_eq!(p.mailer.sent()[0].from, "Team <team@x.fr>");
}

/// No SMTP in production: refused with MAIL_UNAVAILABLE ("No SMTP configured"), logged FAILED with that message.
#[tokio::test]
async fn without_smtp_in_production_the_email_is_refused_and_logged_failed() {
    let db = TestDb::new().await;
    let p = with_transport(db.pool.clone(), Settings::development().with("NODE_ENV", "production"), MailTransport::Unconfigured);
    let err = send_mail(&p, mails::reset("a@x.fr", "l", Locale::En)).await.unwrap_err();
    assert_eq!(err.code(), Some(ErrorCode::MAIL_UNAVAILABLE));
    assert_eq!(ErrorCode::MAIL_UNAVAILABLE.status(), 503);
    let rows = log_rows(&db.pool).await;
    assert_eq!((rows[0].3.as_str(), rows[0].4.as_deref()), ("FAILED", Some("No SMTP configured")));
}

/// No SMTP in development: printed to the console, counted as SENT.
#[tokio::test]
async fn without_smtp_in_development_the_email_is_printed_and_logged_sent() {
    let db = TestDb::new().await;
    let p = with_transport(db.pool.clone(), Settings::development(), MailTransport::Unconfigured);
    send_mail(&p, mails::reset("a@x.fr", "l", Locale::En)).await.unwrap();
    assert_eq!(log_rows(&db.pool).await[0].3, "SENT");
}

/// A transport failure is returned to the caller (an unexpected error, 500) and logged FAILED with its message.
#[tokio::test]
async fn a_transport_failure_is_returned_and_logged() {
    let db = TestDb::new().await;
    let p = with_transport(db.pool.clone(), Settings::development(), MailTransport::Failing("mailbox full".into()));
    let err = send_mail(&p, mails::reset("a@x.fr", "l", Locale::En)).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (None, "mailbox full".to_string()));
    let rows = log_rows(&db.pool).await;
    assert_eq!((rows[0].3.as_str(), rows[0].4.as_deref()), ("FAILED", Some("mailbox full")));
}

/// Only the subject is logged, never the body and its one-time link.
#[tokio::test]
async fn the_log_never_keeps_the_body() {
    let db = TestDb::new().await;
    let p = with_transport(db.pool.clone(), Settings::development(), MailTransport::memory());
    send_mail(&p, mails::reset("a@x.fr", "http://localhost/?reset=secret", Locale::En)).await.unwrap();
    let all: Vec<String> = sqlx::query_scalar(r#"SELECT row_to_json(e)::text FROM "EmailLog" e"#).fetch_all(&db.pool).await.unwrap();
    assert!(!all.concat().contains("secret"));
}

/// The log keeps at most 300 characters of subject and 500 of error.
#[tokio::test]
async fn long_subjects_and_errors_are_cut() {
    let db = TestDb::new().await;
    let p = with_transport(db.pool.clone(), Settings::development(), MailTransport::memory());
    record_email(&p, EmailEntry { to: " X@Y.fr".into(), kind: "K".into(), subject: "s".repeat(400), status: EmailStatus::Failed, error: Some("e".repeat(600)) }).await;
    let rows = log_rows(&db.pool).await;
    assert_eq!((rows[0].0.as_str(), rows[0].2.len(), rows[0].4.as_ref().unwrap().len()), ("x@y.fr", 300, 500));
}

/// Recording never fails, even when the database refuses the row (the email still counts as sent).
#[tokio::test]
async fn a_broken_log_never_stops_an_email() {
    let db = TestDb::new().await;
    let p = with_transport(db.pool.clone(), Settings::development(), MailTransport::memory());
    sqlx::query(r#"ALTER TABLE "EmailLog" ADD CONSTRAINT no_rows CHECK (false) NOT VALID"#).execute(&db.pool).await.unwrap();
    send_mail(&p, mails::reset("a@x.fr", "l", Locale::En)).await.unwrap();
    assert_eq!(p.mailer.sent().len(), 1);
}

/// Dev links: only with `MAIL_DEV_LINKS=1` outside production; the first link of the text is kept per recipient
/// (trimmed, lowercased); an email without link keeps the previous one.
#[tokio::test]
async fn dev_links_keep_the_latest_link_per_recipient() {
    let db = TestDb::new().await;
    assert!(!dev_links_enabled(&with_transport(db.pool.clone(), Settings::development(), MailTransport::memory())));
    assert!(!dev_links_enabled(&with_transport(db.pool.clone(), Settings::development().with("MAIL_DEV_LINKS", "1").with("NODE_ENV", "production"), MailTransport::memory())));
    let p = with_transport(db.pool.clone(), Settings::development().with("MAIL_DEV_LINKS", "1"), MailTransport::memory());
    assert!(dev_links_enabled(&p));
    send_mail(&p, mails::verify(" DevLink@Test.local", "http://localhost:3000/?verify=one two", Locale::En)).await.unwrap();
    assert_eq!(dev_link_for("devlink@test.local").as_deref(), Some("http://localhost:3000/?verify=one"));
    send_mail(&p, Mail { to: "devlink@test.local".into(), kind: "X".into(), subject: "s".into(), text: "no link".into(), html: None }).await.unwrap();
    assert_eq!(dev_link_for(" DEVLINK@test.local ").as_deref(), Some("http://localhost:3000/?verify=one"));
    assert_eq!(dev_link_for("nobody-devlink@test.local"), None);
}
