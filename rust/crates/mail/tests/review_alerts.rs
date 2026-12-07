//! # Feature: emails to the moderators about something new to review
//!
//! Beta feedback, photo and message reports, collections or photos submitted for review and test budget requests email
//! the super admin (`SUPER_ADMIN_EMAIL`), or every admin (not deleted) when it isn't set; with a super admin address
//! that has no account, it is emailed anyway, in French. Each email is written in the recipient's language and links
//! to its tab of the moderation panel (`/#admin=<section>`). Sending never fails the caller: errors are only logged.
//!
//! ## What is tested
//! `review_alerts::{review_recipients, notify_review, spawn_notify_review}` and `mails::to_review`
//! (src/review_alerts.rs, src/mails.rs). The call sites (feedback, reports, submissions, budget requests) are tested in
//! their own crates.
//!
//! ## How
//! Real database (one per test) with admins written in SQL; the memory transport captures the emails; a failing
//! transport checks that nothing is raised.

mod common;

use common::with_transport;
use mail::mails::to_review;
use mail::review_alerts::{notify_review, review_recipients, spawn_notify_review, ReviewAlert, ReviewRecipient, ReviewSection};
use platform::i18n::translate;
use platform::{vars, Locale, MailTransport, Settings};
use test_support::{create_user, NewUser, TestDb};

fn alert() -> ReviewAlert {
    ReviewAlert {
        kind: "FEEDBACK_RECEIVED",
        section: ReviewSection::Feedback,
        subject: Box::new(|l| translate(l, "Bug report from @{user}", &vars! { "user" => "jeanne" })),
        lines: Box::new(|l| vec![Some("« It breaks »".into()), Some(String::new()), None, Some(translate(l, "Browser: {ua}", &vars! { "ua" => "Firefox" }))]),
    }
}

async fn admin(pool: &sqlx::PgPool, email: &str, locale: &str, deleted: bool) {
    let id = create_user(pool, NewUser { email, username: email.split('@').next().unwrap(), ..Default::default() }).await;
    sqlx::query(r#"UPDATE "User" SET "role" = 'ADMIN', "locale" = $2, "deletedAt" = CASE WHEN $3 THEN now() END WHERE "id" = $1"#)
        .bind(&id)
        .bind(locale)
        .bind(deleted)
        .execute(pool)
        .await
        .unwrap();
}

/// The email: subject and lines in the recipient's language, null lines dropped, empty lines kept, then an empty line
/// and the link to the panel; logged under the alert's kind.
#[test]
fn the_email_lists_the_lines_then_the_link() {
    let m = to_review("a@x.fr", &alert(), "http://app.test/#admin=feedback", Locale::FR);
    assert_eq!((m.to.as_str(), m.kind.as_str(), m.subject.as_str()), ("a@x.fr", "FEEDBACK_RECEIVED", "Bug signalé par @jeanne"));
    assert_eq!(m.text, "« It breaks »\n\nNavigateur : Firefox\n\nÀ examiner dans le panneau de modération :\nhttp://app.test/#admin=feedback");
    assert_eq!(m.html, None);
    let en = to_review("a@x.fr", &alert(), "L", Locale::EN);
    assert_eq!(en.text, "« It breaks »\n\nBrowser: Firefox\n\nReview it in the moderation panel:\nL");
}

/// Without SUPER_ADMIN_EMAIL: every admin that is not deleted. With it: only that account; without such an account,
/// the address itself in French; nobody at all without admins.
#[tokio::test]
async fn recipients_are_the_super_admin_or_every_admin() {
    let db = TestDb::new().await;
    let p = with_transport(db.pool.clone(), Settings::development(), MailTransport::memory());
    assert_eq!(review_recipients(&p).await.unwrap(), vec![]);
    admin(&db.pool, "a@x.fr", "fr", false).await;
    admin(&db.pool, "gone@x.fr", "en", true).await;
    admin(&db.pool, "b@x.fr", "en", false).await;
    let mut all: Vec<String> = review_recipients(&p).await.unwrap().into_iter().map(|r| r.email).collect();
    all.sort();
    assert_eq!(all, vec!["a@x.fr", "b@x.fr"]);

    let boss = with_transport(db.pool.clone(), Settings::development().with("SUPER_ADMIN_EMAIL", " B@X.fr "), MailTransport::memory());
    assert_eq!(review_recipients(&boss).await.unwrap(), vec![ReviewRecipient { email: "b@x.fr".into(), locale: "en".into() }]);
    let absent = with_transport(db.pool.clone(), Settings::development().with("SUPER_ADMIN_EMAIL", "boss@x.fr"), MailTransport::memory());
    assert_eq!(review_recipients(&absent).await.unwrap(), vec![ReviewRecipient { email: "boss@x.fr".into(), locale: "fr".into() }]);
}

/// Each moderator gets the email in their language with the link to the right tab of APP_URL.
#[tokio::test]
async fn notifies_each_moderator_in_their_language() {
    let db = TestDb::new().await;
    admin(&db.pool, "a@x.fr", "fr", false).await;
    let p = with_transport(db.pool.clone(), Settings::development().with("APP_URL", "http://app.test/"), MailTransport::memory());
    notify_review(&p, &alert()).await;
    let sent = p.mailer.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!((sent[0].to.as_str(), sent[0].subject.as_str()), ("a@x.fr", "Bug signalé par @jeanne"));
    assert!(sent[0].text.ends_with("http://app.test/#admin=feedback"));
}

/// A failing mail server is only logged: notify_review returns normally (the failure is in the email log).
#[tokio::test]
async fn never_fails() {
    let db = TestDb::new().await;
    admin(&db.pool, "a@x.fr", "fr", false).await;
    let p = with_transport(db.pool.clone(), Settings::development(), MailTransport::Failing("down".into()));
    notify_review(&p, &alert()).await;
    let status: String = sqlx::query_scalar(r#"SELECT "status"::text FROM "EmailLog""#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(status, "FAILED");
}

/// spawn_notify_review returns at once; the email arrives in the background.
#[tokio::test]
async fn the_spawned_version_runs_in_the_background() {
    let db = TestDb::new().await;
    admin(&db.pool, "a@x.fr", "en", false).await;
    let p = with_transport(db.pool.clone(), Settings::development(), MailTransport::memory());
    spawn_notify_review(&p, alert());
    for _ in 0..200 {
        if !p.mailer.sent().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(p.mailer.sent()[0].subject, "Bug report from @jeanne");
}
