//! # Feature: emails from the super admin to the members
//!
//! The super admin writes to everyone, to the active creators, or to a hand-picked list. Only reachable accounts are
//! mailed: verified email, not banned, not deleted, never a seeded `@onlycase.local` account. The broadcast is
//! recorded and journaled (SEND_BROADCAST, note `audience[ · html] · count`) before any message leaves; then one email
//! per recipient, personalized (`{username}`), in the recipient's language; a failure is counted and does not stop
//! the others; counters are saved every 10 recipients and at the end (status SENT). Each copy is claimed before it is
//! mailed: a delivery stopped by the shutdown is resumed a minute later without mailing anyone twice. While a broadcast of the last hour
//! is still sending, a new one is refused. A test send goes to the super admin only and records nothing.
//!
//! ## What is tested
//! `parse_broadcast_body`, `clean`, `recipients_of`, `audience_counts`, `search_recipients`, `send_broadcast_test`,
//! `create_broadcast`, `deliver_broadcast`, `resume_broadcasts`, `list_broadcasts` (src/broadcasts.rs): the tests of
//! `src/server/broadcasts.test.ts` (the `richText` one is in the mail crate) plus every refusal.
//!
//! ## How
//! The population of the TypeScript test written in SQL (creation times one millisecond apart, so "oldest first" is
//! deterministic). Emails captured in memory (`p.mailer.sent()`); where one recipient must fail, a fake SMTP server
//! refuses `broken@x.fr` with a 550, as the TypeScript mock threw "mailbox unavailable".

mod common;

use std::sync::Arc;

use common::{count, fake_smtp, fake_smtp_gated, set, with_smtp};
use moderation::broadcasts::*;
use platform::{ErrorCode, Platform, Settings};
use serde_json::json;
use sqlx::PgPool;
use test_support::TestDb;

struct Pop {
    admin: String,
    bob: String,
    banned: String,
}

/// `member(username, extra)`: `<username>@x.fr`, verified, created in order.
async fn member(pool: &PgPool, username: &str, extra: &str) -> String {
    let n: i64 = count(pool, r#"SELECT count(*) FROM "User""#).await;
    let id = test_support::new_id();
    set(pool, &format!(
        r#"INSERT INTO "User" ("id", "email", "username", "emailVerifiedAt", "createdAt") VALUES ('{id}', '{username}@x.fr', '{username}', now(), now() + interval '{n} milliseconds')"#
    )).await;
    if !extra.is_empty() {
        set(pool, &format!(r#"UPDATE "User" SET {extra} WHERE "id" = '{id}'"#)).await;
    }
    id
}

async fn population(pool: &PgPool) -> Pop {
    let admin = member(pool, "boss", r#""role" = 'ADMIN'"#).await;
    member(pool, "alice", r#""locale" = 'fr'"#).await;
    let bob = member(pool, "bob", "").await;
    let maker = member(pool, "maker", r#""role" = 'CREATOR'"#).await;
    set(pool, &format!(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ('cr', '{maker}', 'maker', 'Maker')"#)).await;
    let banned = member(pool, "banned", r#""bannedAt" = now()"#).await;
    member(pool, "gone", r#""deletedAt" = now()"#).await;
    member(pool, "unverified", r#""emailVerifiedAt" = NULL"#).await;
    let luna = member(pool, "luna1", "").await;
    set(pool, &format!(r#"UPDATE "User" SET "email" = 'luna1@onlycase.local' WHERE "id" = '{luna}'"#)).await;
    Pop { admin, bob, banned }
}

async fn platform() -> (TestDb, Arc<Platform>) {
    let db = TestDb::new().await;
    let p = Arc::new(Platform::for_tests(db.pool.clone(), Settings::development().with("APP_URL", "https://onlycase.fr")));
    (db, p)
}

fn input(subject: &str, body: &str, audience: Audience) -> BroadcastInput {
    BroadcastInput { subject: subject.into(), body: body.into(), html: None, audience, user_ids: None }
}

fn code<T: std::fmt::Debug>(r: platform::Result<T>) -> ErrorCode {
    r.unwrap_err().code().expect("an app error")
}

async fn send_all(p: &Platform, b: &Broadcast, _recipients: &[Recipient]) -> Delivery {
    deliver_broadcast(p, &b.id, &|| false).await.unwrap()
}

/// 4 members reachable (boss, alice, bob, maker), 1 creator; the banned, deleted, unverified and demo accounts never.
#[tokio::test]
async fn reaches_only_verified_active_real_accounts() {
    let (db, p) = platform().await;
    population(&db.pool).await;
    assert_eq!(audience_counts(&p).await.unwrap(), AudienceCounts { all: 4, creators: 1 });
    let mut names: Vec<String> = search_recipients(&p, "").await.unwrap().into_iter().map(|u| u.username).collect();
    names.sort();
    assert_eq!(names, vec!["alice", "bob", "boss", "maker"]);
}

/// Each member gets their own copy: `{username}` replaced, the footer in their language (French for alice), links
/// made clickable in the HTML part; the broadcast ends SENT with 4/0 and is journaled once.
#[tokio::test]
async fn sends_a_personalized_copy_to_every_member_and_keeps_the_counters() {
    let (db, p) = platform().await;
    let pop = population(&db.pool).await;
    let (b, recipients) = create_broadcast(&p, &pop.admin, &input("Hi {username}", "Hello {username}, see https://onlycase.fr/news.", Audience::All)).await.unwrap();
    assert_eq!(recipients.len(), 4);
    assert_eq!(send_all(&p, &b, &recipients).await, Delivery { sent: 4, failed: 0, finished: true });
    let sent = p.mailer.sent();
    let alice = sent.iter().find(|m| m.to == "alice@x.fr").unwrap();
    assert_eq!(alice.subject, "Hi alice");
    assert!(alice.text.contains("Hello alice, see https://onlycase.fr/news."));
    assert!(alice.text.contains("Vous recevez cet e-mail"));
    assert!(alice.html.as_ref().unwrap().contains(r#"<a href="https://onlycase.fr/news""#));
    let row = &list_broadcasts(&p).await.unwrap()[0];
    assert_eq!((row.status.as_str(), row.recipient_count, row.sent_count, row.failed_count, row.by.as_deref()), ("SENT", 4, 4, 0, Some("boss")));
    assert!(row.finished_at.is_some());
    let journal: Vec<(String, String, Option<String>)> =
        sqlx::query_as(r#"SELECT "action"::text, "targetLabel", "note" FROM "ModerationLog""#).fetch_all(&db.pool).await.unwrap();
    assert_eq!(journal, vec![("SEND_BROADCAST".into(), "Hi {username}".into(), Some("all · 4".into()))]);
}

/// Recipients go oldest account first, with their locale.
#[tokio::test]
async fn recipients_come_oldest_first_with_their_language() {
    let (db, p) = platform().await;
    population(&db.pool).await;
    let r = recipients_of(&p, Audience::All, &[]).await.unwrap();
    assert_eq!(r.iter().map(|r| (r.username.as_str(), r.locale.as_str())).collect::<Vec<_>>(), vec![("boss", "en"), ("alice", "fr"), ("bob", "en"), ("maker", "en")]);
}

/// CREATORS reaches the active creators only; SELECTED only the picked members, de-duplicated, unreachable ones
/// skipped. The journal note says the audience.
#[tokio::test]
async fn sends_to_the_creators_or_to_the_hand_picked_members_only() {
    let (db, p) = platform().await;
    let pop = population(&db.pool).await;
    let (b, creators) = create_broadcast(&p, &pop.admin, &input("S", "B", Audience::Creators)).await.unwrap();
    assert_eq!(creators.iter().map(|r| r.username.as_str()).collect::<Vec<_>>(), vec!["maker"]);
    send_all(&p, &b, &creators).await;
    let picked = BroadcastInput { user_ids: Some(vec![pop.bob.clone(), pop.banned.clone(), pop.bob.clone()]), ..input("S", "B", Audience::Selected) };
    let (_, recipients) = create_broadcast(&p, &pop.admin, &picked).await.unwrap();
    assert_eq!(recipients.iter().map(|r| r.username.as_str()).collect::<Vec<_>>(), vec!["bob"]);
    set(&db.pool, r#"UPDATE "Creator" SET "active" = false"#).await;
    assert_eq!(audience_counts(&p).await.unwrap().creators, 0);
    let notes: Vec<Option<String>> = sqlx::query_scalar(r#"SELECT "note" FROM "ModerationLog" ORDER BY "createdAt""#).fetch_all(&db.pool).await.unwrap();
    assert_eq!(notes, vec![Some("creators · 1".to_string()), Some("selected · 1".to_string())]);
}

/// A recipient whose mailbox refuses the message is counted as failed; the others still get theirs; the email log
/// records the failure.
#[tokio::test]
async fn counts_the_failures_without_stopping() {
    let db = TestDb::new().await;
    let (port, delivered) = fake_smtp(&["broken@x.fr"]).await;
    let p = with_smtp(db.pool.clone(), Settings::development(), port);
    let admin = member(&db.pool, "boss", r#""role" = 'ADMIN'"#).await;
    member(&db.pool, "broken", "").await;
    member(&db.pool, "ok", "").await;
    let (b, recipients) = create_broadcast(&p, &admin, &input("S", "B", Audience::All)).await.unwrap();
    assert_eq!(send_all(&p, &b, &recipients).await, Delivery { sent: 2, failed: 1, finished: true });
    let row = &list_broadcasts(&p).await.unwrap()[0];
    assert_eq!((row.sent_count, row.failed_count), (2, 1));
    let mut got = delivered.lock().unwrap().clone();
    got.sort();
    assert_eq!(got, vec!["boss@x.fr", "ok@x.fr"]);
    assert_eq!(count(&db.pool, r#"SELECT count(*) FROM "EmailLog" WHERE "status" = 'FAILED' AND "to" = 'broken@x.fr'"#).await, 1);
}

/// Who each broadcast went to, read from the email log (`broadcasts.test.ts`): the copies of the first broadcast in
/// order with their status and error (a test send in between is not one of them), the second one only to its selected
/// member (the window stops at the next broadcast), an unknown broadcast is NOT_FOUND.
#[tokio::test]
async fn lists_who_each_broadcast_went_to_from_the_email_log() {
    let db = TestDb::new().await;
    let (port, _) = fake_smtp(&["broken@x.fr"]).await;
    let p = with_smtp(db.pool.clone(), Settings::development(), port);
    let admin = member(&db.pool, "boss", r#""role" = 'ADMIN'"#).await;
    member(&db.pool, "broken", "").await;
    member(&db.pool, "ok", "").await;
    let (first, recipients) = create_broadcast(&p, &admin, &input("First", "B", Audience::All)).await.unwrap();
    send_all(&p, &first, &recipients).await;
    let me = Recipient { email: "boss@x.fr".into(), username: "boss".into(), locale: "en".into() };
    send_broadcast_test(&p, &me, &input("Test", "B", Audience::All)).await.unwrap();
    let (second, recipients) =
        create_broadcast(&p, &admin, &BroadcastInput { user_ids: Some(vec![admin.clone()]), ..input("Second", "B", Audience::Selected) }).await.unwrap();
    send_all(&p, &second, &recipients).await;

    let list = broadcast_recipients(&p, &first.id).await.unwrap();
    assert_eq!(
        list.iter().map(|r| (r.username.as_deref().unwrap_or(""), r.status.as_str())).collect::<Vec<_>>(),
        vec![("boss", "SENT"), ("broken", "FAILED"), ("ok", "SENT")]
    );
    assert!(list[1].error.as_deref().unwrap().contains("mailbox unavailable"), "{:?}", list[1].error);
    assert_eq!(broadcast_recipients(&p, &second.id).await.unwrap().iter().map(|r| r.to.as_str()).collect::<Vec<_>>(), vec!["boss@x.fr"]);
    assert_eq!(code(broadcast_recipients(&p, "nope").await), ErrorCode::NOT_FOUND);
    let v = serde_json::to_value(&list[0]).unwrap();
    assert_eq!((v["to"].clone(), v["username"].clone(), v["error"].clone()), (json!("boss@x.fr"), json!("boss"), json!(null)));
    assert!(v["createdAt"].as_str().unwrap().ends_with('Z') && v["id"].is_string());
}

/// A copy sent to an address with no account has no username; the window of a broadcast still sending ends one
/// second after now.
#[tokio::test]
async fn a_copy_to_an_unknown_address_has_no_username() {
    let (db, p) = platform().await;
    let admin = member(&db.pool, "boss", r#""role" = 'ADMIN'"#).await;
    let (b, _) = create_broadcast(&p, &admin, &input("S", "B", Audience::All)).await.unwrap();
    mail::email_log::record_email(&p, mail::email_log::EmailEntry { to: "stranger@x.fr".into(), kind: "BROADCAST".into(), subject: "S".into(), status: mail::email_log::EmailStatus::Sent, error: None }).await;
    let list = broadcast_recipients(&p, &b.id).await.unwrap();
    assert_eq!((list.len(), list[0].username.clone()), (1, None));
}

/// More than 10 recipients: every one is mailed and the final counters are exact.
#[tokio::test]
async fn delivers_beyond_the_intermediate_saves() {
    let (db, p) = platform().await;
    let admin = member(&db.pool, "boss", r#""role" = 'ADMIN'"#).await;
    for i in 0..11 {
        member(&db.pool, &format!("m{i}"), "").await;
    }
    let (b, recipients) = create_broadcast(&p, &admin, &input("S", "B", Audience::All)).await.unwrap();
    assert_eq!(send_all(&p, &b, &recipients).await, Delivery { sent: 12, failed: 0, finished: true });
    assert_eq!(p.mailer.sent().len(), 12);
    assert_eq!(list_broadcasts(&p).await.unwrap()[0].sent_count, 12);
}

/// Who got a copy so far, sorted.
fn mailed(p: &Platform) -> Vec<String> {
    let mut to: Vec<String> = p.mailer.sent().into_iter().map(|m| m.to).collect();
    to.sort();
    to
}

/// Stopped between two copies by the shutdown, then resumed after the restart: everyone gets exactly one copy, the
/// broadcast ends SENT with exact counters and its recipient rows are dropped. Right after the restart the cut
/// delivery took a copy less than a minute ago, so it is left alone; a minute later it is picked up.
#[tokio::test]
async fn stops_between_two_copies_and_resumes_without_mailing_anyone_twice() {
    let (db, p) = platform().await;
    let pop = population(&db.pool).await;
    let (b, _) = create_broadcast(&p, &pop.admin, &input("S", "B", Audience::All)).await.unwrap();
    let mailer = p.clone();
    let stop_after_two = move || mailer.mailer.sent().len() >= 2;
    assert_eq!(deliver_broadcast(&p, &b.id, &stop_after_two).await.unwrap(), Delivery { sent: 2, failed: 0, finished: false });
    let row = &list_broadcasts(&p).await.unwrap()[0];
    assert_eq!((row.status.as_str(), row.sent_count), ("SENDING", 2));

    assert_eq!(resume_broadcasts(&p, &|| false).await.unwrap(), 0);
    set(&db.pool, &format!(r#"UPDATE "Broadcast" SET "createdAt" = now() - interval '2 minutes' WHERE "id" = '{}'"#, b.id)).await;
    set(&db.pool, r#"UPDATE "BroadcastRecipient" SET "claimedAt" = now() - interval '2 minutes' WHERE "claimedAt" IS NOT NULL"#).await;
    assert_eq!(resume_broadcasts(&p, &|| false).await.unwrap(), 1);

    assert_eq!(mailed(&p), vec!["alice@x.fr", "bob@x.fr", "boss@x.fr", "maker@x.fr"]);
    let row = &list_broadcasts(&p).await.unwrap()[0];
    assert_eq!((row.status.as_str(), row.sent_count, row.failed_count), ("SENT", 4, 0));
    assert_eq!(count(&db.pool, r#"SELECT count(*) FROM "BroadcastRecipient""#).await, 0);
    assert_eq!(resume_broadcasts(&p, &|| false).await.unwrap(), 0);
}

/// Two deliveries of the same broadcast at once (the send request and a resume): each copy is claimed once.
#[tokio::test]
async fn never_mails_a_copy_twice_when_two_deliveries_run_at_once() {
    let (db, p) = platform().await;
    let pop = population(&db.pool).await;
    let (b, _) = create_broadcast(&p, &pop.admin, &input("S", "B", Audience::All)).await.unwrap();
    let (a, c) = tokio::join!(deliver_broadcast(&p, &b.id, &|| false), deliver_broadcast(&p, &b.id, &|| false));
    assert!(a.unwrap().finished || c.unwrap().finished);
    assert_eq!(mailed(&p), vec!["alice@x.fr", "bob@x.fr", "boss@x.fr", "maker@x.fr"]);
    let row = &list_broadcasts(&p).await.unwrap()[0];
    assert_eq!((row.status.as_str(), row.sent_count, row.failed_count), ("SENT", 4, 0));
}

/// A copy left SENDING by a crash mid-send (claimed 10 minutes ago) is counted as failed and not resent; a member
/// banned before their turn is counted as failed and not mailed.
#[tokio::test]
async fn counts_as_failed_without_resending_a_copy_cut_by_a_crash_and_a_member_banned_meanwhile() {
    let (db, p) = platform().await;
    let pop = population(&db.pool).await;
    let (b, _) = create_broadcast(&p, &pop.admin, &input("S", "B", Audience::All)).await.unwrap();
    set(&db.pool, r#"UPDATE "BroadcastRecipient" SET "status" = 'SENDING', "claimedAt" = now() - interval '10 minutes'
                     WHERE "userId" = (SELECT "id" FROM "User" WHERE "username" = 'alice')"#).await;
    set(&db.pool, &format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, pop.bob)).await;
    assert_eq!(deliver_broadcast(&p, &b.id, &|| false).await.unwrap(), Delivery { sent: 2, failed: 2, finished: true });
    assert_eq!(mailed(&p), vec!["boss@x.fr", "maker@x.fr"]);
    assert_eq!(code(deliver_broadcast(&p, "nope", &|| false).await), ErrorCode::NOT_FOUND);
}

/// A copy held by a slow SMTP server keeps its claim fresh (heartbeat): even with the rows dated minutes back, the resume
/// job sees a delivery at work and starts no second one; once the server answers, everyone has exactly one copy.
#[tokio::test]
async fn a_slow_copy_keeps_its_claim_fresh_so_no_second_delivery_starts() {
    let db = TestDb::new().await;
    let permits = Arc::new(tokio::sync::Semaphore::new(0));
    let started = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (port, delivered) = fake_smtp_gated(&[], Some(("slow@x.fr", permits.clone(), started.clone()))).await;
    let p = with_smtp(db.pool.clone(), Settings::development(), port);
    let admin = member(&db.pool, "boss", r#""role" = 'ADMIN'"#).await;
    member(&db.pool, "slow", "").await;
    member(&db.pool, "ok", "").await;
    let (b, _) = create_broadcast(&p, &admin, &input("S", "B", Audience::All)).await.unwrap();
    let (dp, id) = (p.clone(), b.id.clone());
    let delivery = tokio::spawn(async move { deliver_broadcast_with(&dp, &id, &|| false, std::time::Duration::from_millis(50)).await });
    while !started.load(std::sync::atomic::Ordering::SeqCst) {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    set(&db.pool, &format!(r#"UPDATE "Broadcast" SET "createdAt" = now() - interval '2 minutes' WHERE "id" = '{}'"#, b.id)).await;
    set(&db.pool, r#"UPDATE "BroadcastRecipient" SET "claimedAt" = now() - interval '2 minutes' WHERE "claimedAt" IS NOT NULL"#).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(resume_broadcasts(&p, &|| false).await.unwrap(), 0);
    permits.add_permits(1);
    assert_eq!(delivery.await.unwrap().unwrap(), Delivery { sent: 3, failed: 0, finished: true });
    let mut got = delivered.lock().unwrap().clone();
    got.sort();
    assert_eq!(got, vec!["boss@x.fr", "ok@x.fr", "slow@x.fr"]);
}

/// A broadcast with copies left blocks a new one however old it is; with no row left (recorded before they existed)
/// the hour still applies.
#[tokio::test]
async fn a_broadcast_with_copies_left_blocks_a_new_one_however_old() {
    let (db, p) = platform().await;
    let pop = population(&db.pool).await;
    let (b, _) = create_broadcast(&p, &pop.admin, &input("S", "B", Audience::All)).await.unwrap();
    set(&db.pool, &format!(r#"UPDATE "Broadcast" SET "createdAt" = now() - interval '2 hours' WHERE "id" = '{}'"#, b.id)).await;
    assert_eq!(code(create_broadcast(&p, &pop.admin, &input("S2", "B", Audience::All)).await), ErrorCode::BROADCAST_IN_PROGRESS);
    set(&db.pool, r#"DELETE FROM "BroadcastRecipient""#).await;
    assert!(create_broadcast(&p, &pop.admin, &input("S2", "B", Audience::All)).await.is_ok());
}

/// A broadcast stuck SENDING with no recipient row blocks a new one until the resume job closes it as SENT, with the
/// counters of its BROADCAST copies in the email log (another kind is not counted).
#[tokio::test]
async fn closes_a_broadcast_stuck_sending_with_no_recipient_row() {
    let (db, p) = platform().await;
    let admin = member(&db.pool, "boss", r#""role" = 'ADMIN'"#).await;
    member(&db.pool, "ok", "").await;
    set(&db.pool, &format!(
        r#"INSERT INTO "Broadcast" ("id", "adminId", "subject", "body", "audience", "recipientCount", "createdAt")
           VALUES ('old', '{admin}', 'Old', 'B', 'ALL', 3, now() - interval '10 minutes')"#
    )).await;
    for (to, kind, status) in [("a@x.fr", "BROADCAST", "SENT"), ("b@x.fr", "BROADCAST", "SENT"), ("c@x.fr", "BROADCAST", "FAILED"), ("d@x.fr", "VERIFY", "SENT")] {
        set(&db.pool, &format!(
            r#"INSERT INTO "EmailLog" ("id", "to", "kind", "subject", "status") VALUES ('{}', '{to}', '{kind}', 'Old', '{status}')"#,
            test_support::new_id()
        )).await;
    }
    assert_eq!(code(create_broadcast(&p, &admin, &input("New", "B", Audience::All)).await), ErrorCode::BROADCAST_IN_PROGRESS);
    assert_eq!(resume_broadcasts(&p, &|| false).await.unwrap(), 0);
    let row: (String, i32, i32) = sqlx::query_as(r#"SELECT "status"::text, "sentCount", "failedCount" FROM "Broadcast" WHERE "id" = 'old'"#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(row, ("SENT".into(), 2, 1));
    assert!(create_broadcast(&p, &admin, &input("New", "B", Audience::All)).await.is_ok());
}

/// Empty subject or body, empty selection, no reachable recipient, too long, too many selected: INVALID_INPUT with
/// the TypeScript messages. While one is sending: BROADCAST_IN_PROGRESS, still after an hour while it has copies left;
/// with no recipient row left, one sending for more than an hour no longer blocks.
#[tokio::test]
async fn refuses_an_empty_message_an_empty_selection_and_a_second_broadcast_while_one_is_sending() {
    let (db, p) = platform().await;
    let pop = population(&db.pool).await;
    let msg = |r: platform::Result<(Broadcast, Vec<Recipient>)>| r.unwrap_err().message();
    assert_eq!(msg(create_broadcast(&p, &pop.admin, &input(" ", "B", Audience::All)).await), "Write a subject.");
    assert_eq!(msg(create_broadcast(&p, &pop.admin, &input("S", "\n ", Audience::All)).await), "Write a message.");
    let none = BroadcastInput { user_ids: Some(vec![]), ..input("S", "B", Audience::Selected) };
    assert_eq!(msg(create_broadcast(&p, &pop.admin, &none).await), "Select at least one member.");
    let unreachable = BroadcastInput { user_ids: Some(vec![pop.banned.clone()]), ..input("S", "B", Audience::Selected) };
    assert_eq!(msg(create_broadcast(&p, &pop.admin, &unreachable).await), "No member can receive this email.");
    assert_eq!(msg(create_broadcast(&p, &pop.admin, &input(&"s".repeat(201), "B", Audience::All)).await), "This message is too long.");
    let many = BroadcastInput { user_ids: Some((0..1001).map(|i| i.to_string()).collect()), ..input("S", "B", Audience::Selected) };
    assert_eq!(msg(create_broadcast(&p, &pop.admin, &many).await), "Too many members selected.");
    assert_eq!(count(&db.pool, r#"SELECT count(*) FROM "Broadcast""#).await, 0);

    create_broadcast(&p, &pop.admin, &input("S", "B", Audience::All)).await.unwrap();
    assert_eq!(code(create_broadcast(&p, &pop.admin, &input("S2", "B", Audience::All)).await), ErrorCode::BROADCAST_IN_PROGRESS);
    set(&db.pool, r#"UPDATE "Broadcast" SET "createdAt" = now() - interval '61 minutes'"#).await;
    assert_eq!(code(create_broadcast(&p, &pop.admin, &input("S3", "B", Audience::All)).await), ErrorCode::BROADCAST_IN_PROGRESS);
    set(&db.pool, r#"DELETE FROM "BroadcastRecipient""#).await;
    create_broadcast(&p, &pop.admin, &input("S3", "B", Audience::All)).await.unwrap();
}

/// An HTML email is sent as written (no frame of ours), the username escaped inside it, with a plain-text part made
/// from it; the broadcast is marked html and journaled `all · html · 4`.
#[tokio::test]
async fn sends_an_html_email_as_written_with_the_username_escaped_and_a_plain_text_part() {
    let (db, p) = platform().await;
    let pop = population(&db.pool).await;
    set(&db.pool, r#"UPDATE "User" SET "username" = 'a<li>ce' WHERE "username" = 'alice'"#).await;
    let body = r#"<html><head><style>p{color:red}</style></head><body><div style="display:none">preheader</div><p>Bonjour {username} &amp; merci</p><a href="https://onlycase.fr/aide">Le guide</a></body></html>"#;
    let (b, recipients) = create_broadcast(&p, &pop.admin, &BroadcastInput { html: Some(true), ..input("News", body, Audience::All) }).await.unwrap();
    assert!(b.html);
    send_all(&p, &b, &recipients).await;
    let sent = p.mailer.sent();
    let alice = sent.iter().find(|m| m.to == "alice@x.fr").unwrap();
    let html = alice.html.as_ref().unwrap();
    assert!(html.contains("<p>Bonjour a&lt;li&gt;ce &amp; merci</p>"));
    assert!(!html.contains("Vous recevez"));
    assert!(alice.text.starts_with("Bonjour a<li>ce & merci\nLe guide (https://onlycase.fr/aide)\n\n--\n"), "{}", alice.text);
    assert!(list_broadcasts(&p).await.unwrap()[0].html);
    let note: Option<String> = sqlx::query_scalar(r#"SELECT "note" FROM "ModerationLog""#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(note.as_deref(), Some("all · html · 4"));
}

/// A test goes to the admin only (kind BROADCAST_TEST in the email log), personalized for them, whatever the audience;
/// nothing is recorded. Its message is still checked.
#[tokio::test]
async fn sends_a_test_to_the_admin_only_without_recording_anything() {
    let (db, p) = platform().await;
    population(&db.pool).await;
    let me = Recipient { email: "boss@x.fr".into(), username: "boss".into(), locale: "en".into() };
    send_broadcast_test(&p, &me, &BroadcastInput { user_ids: Some(vec![]), ..input("Hi {username}", "B", Audience::Selected) }).await.unwrap();
    assert_eq!(p.mailer.sent().iter().map(|m| (m.to.clone(), m.subject.clone())).collect::<Vec<_>>(), vec![("boss@x.fr".to_string(), "Hi boss".to_string())]);
    assert_eq!(count(&db.pool, r#"SELECT count(*) FROM "Broadcast""#).await, 0);
    assert_eq!(count(&db.pool, r#"SELECT count(*) FROM "ModerationLog""#).await, 0);
    assert_eq!(count(&db.pool, r#"SELECT count(*) FROM "EmailLog" WHERE "kind" = 'BROADCAST_TEST'"#).await, 1);
    assert_eq!(send_broadcast_test(&p, &me, &input("S", " ", Audience::All)).await.unwrap_err().message(), "Write a message.");
}

/// The history shows every field, newest first, `by` null once the admin account is gone.
#[tokio::test]
async fn the_history_lists_the_broadcasts_newest_first() {
    let (db, p) = platform().await;
    let pop = population(&db.pool).await;
    let (first, _) = create_broadcast(&p, &pop.admin, &input("First", "B", Audience::All)).await.unwrap();
    set(&db.pool, r#"UPDATE "Broadcast" SET "status" = 'SENT', "createdAt" = now() - interval '2 hours'"#).await;
    create_broadcast(&p, &pop.admin, &input("Second", "B2", Audience::Creators)).await.unwrap();
    set(&db.pool, &format!(r#"UPDATE "Broadcast" SET "adminId" = NULL WHERE "id" = '{}'"#, first.id)).await;
    let list = list_broadcasts(&p).await.unwrap();
    assert_eq!(list.iter().map(|b| b.subject.as_str()).collect::<Vec<_>>(), vec!["Second", "First"]);
    assert_eq!((list[0].audience.as_str(), list[0].status.as_str(), list[0].finished_at, list[0].by.as_deref()), ("CREATORS", "SENDING", None, Some("boss")));
    assert_eq!(list[1].by, None);
    let json = serde_json::to_value(&list[0]).unwrap();
    for k in ["id", "subject", "body", "html", "audience", "status", "recipientCount", "sentCount", "failedCount", "createdAt", "finishedAt", "by"] {
        assert!(json.get(k).is_some(), "{k}");
    }
    assert!(json["createdAt"].as_str().unwrap().ends_with('Z'));
}

/// The recipient search: reachable accounts only, by username or email (any case), alphabetical; newest first without
/// a query; at most 30.
#[tokio::test]
async fn searches_the_recipients() {
    let (db, p) = platform().await;
    population(&db.pool).await;
    assert_eq!(search_recipients(&p, " B ").await.unwrap().iter().map(|u| u.username.as_str()).collect::<Vec<_>>(), vec!["bob", "boss"]);
    assert!(search_recipients(&p, "banned").await.unwrap().is_empty());
    assert_eq!(search_recipients(&p, "").await.unwrap()[0].username, "maker");
    let hit = &search_recipients(&p, "maker").await.unwrap()[0];
    assert_eq!((hit.email.as_str(), hit.role.as_str()), ("maker@x.fr", "CREATOR"));
    for i in 0..35 {
        member(&db.pool, &format!("z{i:02}"), "").await;
    }
    assert_eq!(search_recipients(&p, "z").await.unwrap().len(), 30);
}

/// `broadcastBody`: types, lengths, enum, optional (not null) html and userIds, at most 1000 ids.
#[test]
fn parses_the_request_body_like_the_zod_schema() {
    let ok = json!({ "subject": "S", "body": "B", "audience": "ALL", "extra": 1 });
    assert_eq!(parse_broadcast_body(&ok).unwrap(), input("S", "B", Audience::All));
    let with = json!({ "subject": "S", "body": "B", "audience": "SELECTED", "html": true, "userIds": ["a", "b"] });
    let parsed = parse_broadcast_body(&with).unwrap();
    assert_eq!((parsed.html, parsed.user_ids), (Some(true), Some(vec!["a".to_string(), "b".to_string()])));
    let bad = [
        json!({ "body": "B", "audience": "ALL" }),
        json!({ "subject": "s".repeat(201), "body": "B", "audience": "ALL" }),
        json!({ "subject": "S", "body": "b".repeat(20_001), "audience": "ALL" }),
        json!({ "subject": "S", "body": "B", "audience": "ALL", "html": null }),
        json!({ "subject": "S", "body": "B", "audience": "ALL", "html": "yes" }),
        json!({ "subject": "S", "body": "B", "audience": "SOME" }),
        json!({ "subject": "S", "body": "B", "audience": "ALL", "userIds": null }),
        json!({ "subject": "S", "body": "B", "audience": "ALL", "userIds": [1] }),
        json!({ "subject": "S", "body": "B", "audience": "ALL", "userIds": vec!["x"; 1001] }),
        json!([1]),
    ];
    for b in bad {
        assert!(matches!(parse_broadcast_body(&b), Err(platform::Error::InvalidBody(_))), "{b}");
    }
    // A 200-character subject and a 20 000-character body are fine.
    assert!(parse_broadcast_body(&json!({ "subject": "s".repeat(200), "body": "b".repeat(20_000), "audience": "ALL" })).is_ok());
}

/// `clean`: trimmed texts, html false by default, ids de-duplicated in first-seen order.
#[test]
fn cleans_the_message() {
    let c = clean(&BroadcastInput { user_ids: Some(vec!["b".into(), "a".into(), "b".into()]), ..input("  S ", " B\n", Audience::Selected) }).unwrap();
    assert_eq!(c, CleanMessage { subject: "S".into(), body: "B".into(), html: false, audience: Audience::Selected, user_ids: vec!["b".into(), "a".into()] });
}
