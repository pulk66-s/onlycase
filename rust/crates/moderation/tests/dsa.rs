//! # Feature: Digital Services Act: notices, statements of reasons, internal complaints
//!
//! Anyone, with or without an account, reports illegal content (a photo, a collection, a creator, a private message):
//! name and e-mail are required except for child sexual abuse material, a good-faith declaration always. The notifier gets
//! an acknowledgement, then the decision. A decision that removes or restricts content or suspends an account e-mails a
//! statement of reasons to the person affected (also after decisions on member reports). The person affected, or the
//! notifier, contests within 6 months through the signed link of their e-mail; a moderator upholds or reverses.
//!
//! ## What is tested
//! `moderation::dsa` (`src/server/dsa.ts`) and the routes `POST /api/dsa/notices`, `POST /api/dsa/complaints`,
//! `GET /api/admin/notices`, `POST /api/admin/notices/{id}`, `GET /api/admin/complaints`, `POST /api/admin/complaints/{id}`:
//! the tests of `src/server/dsa.test.ts`, plus the HTTP contract.
//!
//! ## How
//! The fixtures of `common::setup` (the demo collection, its creator `lunarivera`, an admin, three fans). E-mails are read
//! from the in-memory mailer by recipient and subject; the token of a complaint link is read from the e-mail text.

mod common;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{app, count, member, scalar, send, set, setup, setup_with, Ctx};
use moderation::dsa::{
    decide_on_complaint, decide_on_notice, dsa_counts, list_complaints, list_notices, submit_complaint, submit_notice, target_key, NoticeDecisionInput, NoticeInput,
    mailbox_key, ACKS_PER_HOUR_SITE_WIDE, ACKS_PER_RECIPIENT_PER_DAY, COMPLAINT_WINDOW_DAYS, NOTICES_PER_HOUR,
};
use moderation::moderation::{ban_user, decide_on_photo, report_photo, PhotoDecision};
use platform::ratelimit::ip_bucket;
use platform::mail_transport::OutgoingMail;
use platform::{ErrorCode, Locale, Platform};
use serde_json::{json, Value};
use tower::ServiceExt;

/// Every test of this file runs with the `dsa` flag on (off by default), except the flag-off one at the end.
async fn dsa_on(ctx: Ctx) -> Ctx {
    ctx.set_flag("dsa", true).await;
    ctx
}

fn code<T: std::fmt::Debug>(r: platform::Result<T>) -> ErrorCode {
    r.unwrap_err().code().expect("an app error")
}

fn notice(ctx: &Ctx) -> NoticeInput {
    NoticeInput {
        target_type: "photo".into(),
        target_id: ctx.photo.clone(),
        reason: "PRIVACY".into(),
        explanation: "This is me, posted without my consent.".into(),
        name: Some("Ana Martin".into()),
        email: Some("ana@x.fr".into()),
        good_faith: true,
        ..Default::default()
    }
}

async fn submit(p: &Arc<Platform>, n: &NoticeInput, ip: &str) -> platform::Result<String> {
    submit_notice(p, n, ip, None, Locale::En).await.map(|r| r.id)
}

/// Same, by a signed-in member (private messages can only be reported by a participant).
async fn submit_as(p: &Arc<Platform>, n: &NoticeInput, ip: &str, user: &str) -> platform::Result<String> {
    submit_notice(p, n, ip, Some(user), Locale::En).await.map(|r| r.id)
}

/// A conversation between `fan0` and the creator, with one message from the fan (`m1`).
async fn conversation(ctx: &Ctx, body: &str) {
    let conv = uuid::Uuid::new_v4().to_string();
    set(ctx.pool(), &format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('{conv}', '{}', '{}')"#, ctx.fans[0], ctx.demo.creator_id)).await;
    set(ctx.pool(), &format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('m1', '{conv}', '{}', '{body}')"#, ctx.fans[0])).await;
}

/// Moves a decision one hour into the past (its statement, the journal, the ban it set): later actions are other decisions.
async fn age(ctx: &Ctx) {
    set(ctx.pool(), r#"UPDATE "Statement" SET "createdAt" = "createdAt" - interval '1 hour'"#).await;
    set(ctx.pool(), r#"UPDATE "ModerationLog" SET "createdAt" = "createdAt" - interval '1 hour'"#).await;
    set(ctx.pool(), r#"UPDATE "User" SET "bannedAt" = "bannedAt" - interval '1 hour' WHERE "bannedAt" IS NOT NULL"#).await;
}

fn act(decision: &str) -> NoticeDecisionInput {
    NoticeDecisionInput { decision: decision.into(), ground: Some("TERMS".into()), clause: Some("Terms of use, art. 6".into()), facts: Some("f".into()), note: None }
}

/// The e-mails sent to `to` whose subject starts with `subject`.
fn mails(p: &Platform, to: &str, subject: &str) -> Vec<OutgoingMail> {
    p.mailer.sent().into_iter().filter(|m| m.to == to && m.subject.starts_with(subject)).collect()
}

/// (kind, id, token) of the complaint link in an e-mail.
fn link_of(text: &str) -> (String, String, String) {
    let start = text.find("/dsa/complaint?").expect("a complaint link");
    let raw = text[start..].split_whitespace().next().unwrap();
    let url = url::Url::parse(&format!("http://x{raw}")).unwrap();
    let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    let kind = if q.contains_key("s") { "s" } else { "n" };
    (kind.into(), q[kind].clone(), q["t"].clone())
}

async fn journal_actions(ctx: &Ctx) -> Vec<String> {
    let mut a: Vec<String> = ctx.journal().await.into_iter().map(|(a, _)| a).collect();
    a.sort();
    a
}

/// A public request with an Origin header (or not) and a client address.
async fn post_public(p: &Arc<Platform>, uri: &str, origin: Option<&str>, cookie: Option<&str>, body: Value) -> (StatusCode, Value) {
    let mut req = Request::builder().method("POST").uri(uri).header("host", "localhost:3000").header("content-type", "application/json").header("x-forwarded-for", "198.51.100.9");
    if let Some(o) = origin {
        req = req.header("origin", o);
    }
    if let Some(c) = cookie {
        req = req.header("cookie", format!("oc_session={c}"));
    }
    let res = app(p).oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = http_body_util::BodyExt::collect(res.into_body()).await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

/// `POST /api/dsa/notices` from `ip` (our Origin).
async fn post_from(p: &Arc<Platform>, ip: &str, body: Value) -> StatusCode {
    let req = Request::builder().method("POST").uri("/api/dsa/notices").header("host", "localhost:3000").header("origin", "http://localhost:3000")
        .header("content-type", "application/json").header("x-forwarded-for", ip);
    app(p).oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap().status()
}

/// `POST /api/dsa/notices` naming another Host and Origin.
async fn post_with_host(p: &Arc<Platform>, host: &str, origin: &str, body: Value) -> StatusCode {
    let req = Request::builder().method("POST").uri("/api/dsa/notices").header("host", host).header("origin", origin).header("content-type", "application/json");
    app(p).oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap().status()
}

/* ---------- Notices ---------- */

/// Accepted without an account, stored with its time of receipt (`receivedAt`), journaled RECEIVE_NOTICE by "system",
/// listed in the open queue with the decisions that fit a photo.
#[tokio::test]
async fn notices_are_accepted_without_an_account_and_journaled() {
    let ctx = dsa_on(setup().await).await;
    let r = submit_notice(&ctx.p, &notice(&ctx), "203.0.113.1", None, Locale::En).await.unwrap();
    let (target_type, label, notifier, location): (String, String, Option<String>, String) =
        sqlx::query_as(r#"SELECT "targetType"::text, "targetLabel", "notifierId", "location" FROM "Notice""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((target_type.as_str(), label.as_str(), notifier), ("PHOTO", "#1 Morning coffee (Golden Hour)", None));
    assert_eq!(location, format!("photo:{}", ctx.photo));
    assert_eq!(ctx.journal().await, vec![("RECEIVE_NOTICE".to_string(), "system".to_string())]);
    let open = list_notices(&ctx.p, true).await.unwrap();
    assert_eq!((open[0].id.as_str(), open[0].status.as_str(), open[0].received_at.as_str()), (r.id.as_str(), "OPEN", r.received_at.as_str()));
    assert_eq!(open[0].decisions, vec!["NO_ACTION", "REMOVED", "ACCOUNT_SUSPENDED"]);
    assert_eq!(dsa_counts(&ctx.p).await.unwrap()["openNotices"], 1);
}

/// Five notices per hour and per address; another address still can; probing unknown identifiers counts too.
#[tokio::test]
async fn notices_are_rate_limited_per_address() {
    let ctx = dsa_on(setup().await).await;
    let n = notice(&ctx);
    for _ in 0..NOTICES_PER_HOUR {
        submit(&ctx.p, &n, "203.0.113.1").await.unwrap();
    }
    assert_eq!(code(submit(&ctx.p, &n, "203.0.113.1").await), ErrorCode::RATE_LIMITED);
    submit(&ctx.p, &n, "203.0.113.2").await.unwrap();
    for i in 0..NOTICES_PER_HOUR - 1 {
        assert_eq!(code(submit(&ctx.p, &NoticeInput { target_id: format!("nope{i}"), ..n.clone() }, "203.0.113.3").await), ErrorCode::NOT_FOUND);
    }
    submit(&ctx.p, &n, "203.0.113.3").await.unwrap();
    assert_eq!(code(submit(&ctx.p, &n, "203.0.113.3").await), ErrorCode::RATE_LIMITED);
}

/// Anonymous only for child sexual abuse material; otherwise name and e-mail (valid) are required; an explanation and the
/// good-faith declaration always; an unknown target: NOT_FOUND.
#[tokio::test]
async fn only_child_sexual_abuse_notices_can_be_anonymous() {
    let ctx = dsa_on(setup().await).await;
    let n = notice(&ctx);
    let anonymous = NoticeInput { reason: "CHILD_SEXUAL_ABUSE".into(), name: None, email: None, ..n.clone() };
    submit(&ctx.p, &anonymous, "1").await.unwrap();
    for bad in [
        NoticeInput { name: None, email: None, ..n.clone() },
        NoticeInput { email: None, ..n.clone() },
        NoticeInput { name: Some("  ".into()), ..n.clone() },
        NoticeInput { email: Some("not-an-address".into()), ..n.clone() },
        NoticeInput { explanation: "   ".into(), ..n.clone() },
        NoticeInput { good_faith: false, ..n.clone() },
        NoticeInput { reason: "BORING".into(), ..n.clone() },
    ] {
        assert_eq!(code(submit(&ctx.p, &bad, "1").await), ErrorCode::INVALID_INPUT, "{bad:?}");
    }
    assert_eq!(code(submit(&ctx.p, &NoticeInput { target_id: "unknown".into(), ..n }, "1").await), ErrorCode::NOT_FOUND);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Notice" WHERE "notifierEmail" IS NULL"#).await, 1);
    let note: Option<String> = scalar(ctx.pool(), r#"SELECT "note" FROM "ModerationLog""#).await;
    assert_eq!(note.as_deref(), Some("CHILD_SEXUAL_ABUSE (anonymous)"));
}

/// The acknowledgement (French, vouvoiement) gives the reference, the category and the time, never the sender's text (no
/// relay for a lure); none when anonymous; at most 3 a day per address, the notice being stored anyway.
#[tokio::test]
async fn the_notifier_gets_an_acknowledgement_without_their_text_a_few_a_day() {
    let ctx = dsa_on(setup().await).await;
    let lure = "https://evil.example/login click here";
    let n = NoticeInput { location: Some(lure.into()), explanation: format!("Win a prize at {lure}"), ..notice(&ctx) };
    let r = submit_notice(&ctx.p, &n, "1", None, Locale::Fr).await.unwrap();
    submit(&ctx.p, &NoticeInput { reason: "CHILD_SEXUAL_ABUSE".into(), name: None, email: None, ..notice(&ctx) }, "1").await.unwrap();
    let acks = mails(&ctx.p, "ana@x.fr", "");
    assert_eq!(acks.len(), 1);
    assert_eq!(acks[0].subject, format!("Nous avons bien reçu votre signalement (réf. {})", r.id));
    assert!(!acks[0].text.contains("evil.example") && !acks[0].text.contains("Morning coffee"));
    assert!(acks[0].text.contains("Catégorie : Atteinte à la vie privée ou au droit à l'image"));
    assert!(acks[0].text.contains(&format!("Reçu le : {} UTC", r.received_at[..16].replace('T', " "))));
    assert!(acks[0].text.contains("http://localhost:3000/dsa"));
    for i in 0..4 {
        submit(&ctx.p, &NoticeInput { email: Some("ANA@x.fr".into()), ..notice(&ctx) }, &format!("198.51.100.{i}")).await.unwrap();
    }
    assert_eq!(mails(&ctx.p, "ana@x.fr", "Nous avons").len() + mails(&ctx.p, "ana@x.fr", "We received").len(), ACKS_PER_RECIPIENT_PER_DAY as usize);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Notice" WHERE "notifierEmail" = 'ana@x.fr'"#).await, 5);
}

/// IPv6 addresses share one bucket per /64; IPv4 (also mapped) stays as is.
#[tokio::test]
async fn ipv6_addresses_are_limited_per_64() {
    assert_eq!(ip_bucket("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
    assert_eq!(ip_bucket("2001:0db8:0001:0002:ffff:ffff:ffff:ffff"), "2001:db8:1:2::/64");
    assert_eq!(ip_bucket("2001:db8::1"), "2001:db8:0:0::/64");
    assert_eq!(ip_bucket("::ffff:203.0.113.7"), "203.0.113.7");
    assert_eq!(ip_bucket("203.0.113.7"), "203.0.113.7");
    let ctx = dsa_on(setup().await).await;
    let body = json!({ "targetType": "series", "targetId": "golden-hour", "reason": "PRIVACY", "explanation": "e", "name": "Ana", "email": "ana@x.fr", "goodFaith": true });
    for i in 0..NOTICES_PER_HOUR {
        let ip = format!("2001:db8:1:2::{}", i + 1);
        assert_eq!(post_from(&ctx.p, &ip, body.clone()).await, StatusCode::OK);
    }
    assert_eq!(post_from(&ctx.p, "2001:db8:1:2:ffff::9", body.clone()).await, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(post_from(&ctx.p, "2001:db8:1:3::1", body).await, StatusCode::OK);
}

/// Only content on public view can be reported; a private message only by a participant of its conversation.
#[tokio::test]
async fn notices_only_target_what_the_notifier_can_see() {
    let ctx = dsa_on(setup().await).await;
    conversation(&ctx, "hi").await;
    let stranger = member(ctx.pool(), "stranger").await;
    let msg = NoticeInput { target_type: "message".into(), target_id: "m1".into(), ..notice(&ctx) };
    assert_eq!(code(submit(&ctx.p, &msg, "1").await), ErrorCode::NOT_FOUND);
    assert_eq!(code(submit_as(&ctx.p, &msg, "1", &stranger).await), ErrorCode::NOT_FOUND);
    submit_as(&ctx.p, &msg, "1", &ctx.demo.creator_user_id).await.unwrap();
    set(ctx.pool(), &format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{}'"#, ctx.photo)).await;
    assert_eq!(code(submit(&ctx.p, &notice(&ctx), "2").await), ErrorCode::NOT_FOUND);
    set(ctx.pool(), r#"UPDATE "Creator" SET "active" = false"#).await;
    assert_eq!(code(submit(&ctx.p, &NoticeInput { target_type: "creator".into(), target_id: "lunarivera".into(), ..notice(&ctx) }, "2").await), ErrorCode::NOT_FOUND);
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'SUSPENDED'"#).await;
    assert_eq!(code(submit(&ctx.p, &NoticeInput { target_type: "series".into(), target_id: "golden-hour".into(), ..notice(&ctx) }, "2").await), ErrorCode::NOT_FOUND);
}

/// The moderators get at most one e-mail per 10 minutes per channel (urgent, other), with the counts.
#[tokio::test]
async fn moderator_alerts_are_throttled() {
    let ctx = dsa_on(setup().await).await;
    for i in 0..3 {
        submit(&ctx.p, &notice(&ctx), &format!("10.0.0.{i}")).await.unwrap();
    }
    for i in 0..2 {
        submit(&ctx.p, &NoticeInput { reason: "TERRORISM".into(), ..notice(&ctx) }, &format!("10.0.1.{i}")).await.unwrap();
    }
    for _ in 0..300 {
        if mails(&ctx.p, "admin@test.local", "").len() >= 2 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    let alerts = mails(&ctx.p, "admin@test.local", "");
    assert_eq!(alerts.len(), 2, "{alerts:?}");
    assert_eq!(alerts.iter().filter(|a| a.subject.starts_with("Urgent notices of illegal content to review: ")).count(), 1);
    assert_eq!(alerts.iter().filter(|a| a.subject.starts_with("Notices of illegal content to review: ")).count(), 1);
    assert!(alerts.iter().all(|a| a.text.contains("notices of illegal content are waiting")));
}

/// Targets: a collection from its address, a creator by handle, a message by id (its copy is kept).
#[tokio::test]
async fn notices_target_photos_collections_creators_and_messages() {
    let ctx = dsa_on(setup().await).await;
    conversation(&ctx, "illegal offer").await;
    let n = notice(&ctx);
    submit(&ctx.p, &NoticeInput { target_type: "series".into(), target_id: "https://onlycase.fr/creators/lunarivera/golden-hour?x=1".into(), ..n.clone() }, "1").await.unwrap();
    submit(&ctx.p, &NoticeInput { target_type: "creator".into(), target_id: "@lunarivera".into(), ..n.clone() }, "1").await.unwrap();
    submit_as(&ctx.p, &NoticeInput { target_type: "message".into(), target_id: "m1".into(), ..n }, "1", &ctx.demo.creator_user_id).await.unwrap();
    let rows: Vec<(String, String, Option<String>)> =
        sqlx::query_as(r#"SELECT "targetType"::text, "targetLabel", "excerpt" FROM "Notice" ORDER BY "createdAt", "targetType""#).fetch_all(ctx.pool()).await.unwrap();
    let mut labels: Vec<_> = rows.iter().map(|(t, l, _)| (t.as_str(), l.as_str())).collect();
    labels.sort();
    assert_eq!(labels, vec![("CREATOR", "@lunarivera"), ("MESSAGE", "Message from @fan0"), ("SERIES", "Golden Hour (@lunarivera)")]);
    assert!(rows.iter().any(|(_, _, e)| e.as_deref() == Some("illegal offer")));
    assert_eq!(target_key(" https://a.fr/x/@ana/#top "), "ana");
    assert_eq!(target_key("@luna"), "luna");
}

/* ---------- Decisions ---------- */

/// Removing a photo hides it, records and e-mails the statement of reasons to its creator (decision, content, facts,
/// ground, no automated means, redress, complaint link), tells the notifier, journals everything; a second decision:
/// NOT_FOUND.
#[tokio::test]
async fn removing_a_photo_sends_the_statement_and_tells_the_notifier() {
    let ctx = dsa_on(setup().await).await;
    let id = submit(&ctx.p, &notice(&ctx), "1").await.unwrap();
    let input = NoticeDecisionInput {
        decision: "REMOVED".into(),
        ground: Some("ILLEGAL".into()),
        clause: Some("Civil Code, art. 9".into()),
        facts: Some("Photo of a third party without consent.".into()),
        note: None,
    };
    decide_on_notice(&ctx.p, &ctx.admin, &id, &input).await.unwrap();
    assert!(ctx.is_hidden(&ctx.photo).await);
    let (user_id, notice_id, decision, target_type, ground): (String, Option<String>, String, String, String) =
        sqlx::query_as(r#"SELECT "userId", "noticeId", "decision"::text, "targetType", "ground"::text FROM "Statement""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((user_id, notice_id.as_deref(), decision.as_str(), target_type.as_str(), ground.as_str()), (ctx.demo.creator_user_id.clone(), Some(id.as_str()), "REMOVED", "photo", "ILLEGAL"));

    let statement = &mails(&ctx.p, "luna@onlycase.local", "Moderation decision")[0];
    for part in [
        "Your content was removed",
        "#1 Morning coffee (Golden Hour)",
        "Photo of a third party without consent.",
        "the content is illegal under Civil Code, art. 9",
        "Automated means: none",
        "follows a report sent to us by a third party",
        "article 21",
    ] {
        assert!(statement.text.contains(part), "{part}");
    }
    assert_eq!(link_of(&statement.text).0, "s");
    let decided = &mails(&ctx.p, "ana@x.fr", "Decision on your report")[0];
    assert!(decided.text.contains("The content was removed."));
    assert_eq!(link_of(&decided.text).1, id);

    assert_eq!(journal_actions(&ctx).await, vec!["DECIDE_NOTICE", "HIDE_PHOTO", "RECEIVE_NOTICE", "SEND_STATEMENT"]);
    let done = list_notices(&ctx.p, false).await.unwrap();
    assert_eq!((done[0].decision.as_deref(), done[0].resolved_by.as_deref()), (Some("REMOVED"), Some("admin")));
    assert!(done[0].resolved_at.is_some());
    assert_eq!(code(decide_on_notice(&ctx.p, &ctx.admin, &id, &act("NO_ACTION")).await), ErrorCode::NOT_FOUND);
}

/// No action: no statement, the notifier is told. An action without its facts, or one that doesn't fit the content:
/// INVALID_INPUT, nothing changes.
#[tokio::test]
async fn no_action_tells_only_the_notifier_and_actions_need_their_reasons() {
    let ctx = dsa_on(setup().await).await;
    let id = submit(&ctx.p, &notice(&ctx), "1").await.unwrap();
    let mut missing = act("REMOVED");
    missing.facts = None;
    assert_eq!(code(decide_on_notice(&ctx.p, &ctx.admin, &id, &missing).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(decide_on_notice(&ctx.p, &ctx.admin, &id, &act("RESTRICTED")).await), ErrorCode::INVALID_INPUT);
    decide_on_notice(&ctx.p, &ctx.admin, &id, &NoticeDecisionInput { decision: "NO_ACTION".into(), note: Some("Not illegal".into()), ..Default::default() }).await.unwrap();
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Statement""#).await, 0);
    assert!(mails(&ctx.p, "luna@onlycase.local", "Moderation decision").is_empty());
    assert!(mails(&ctx.p, "ana@x.fr", "Decision on your report")[0].text.contains("No action"));
    assert!(!ctx.is_hidden(&ctx.photo).await);
}

/// A collection restricted (suspended), a message deleted (its copy kept), a creator's account suspended: one statement
/// each, to the right person.
#[tokio::test]
async fn restricts_a_collection_deletes_a_message_suspends_an_account() {
    let ctx = dsa_on(setup().await).await;
    conversation(&ctx, "threat").await;
    let n = notice(&ctx);
    let s = submit(&ctx.p, &NoticeInput { target_type: "series".into(), target_id: "golden-hour".into(), ..n.clone() }, "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &s, &act("RESTRICTED")).await.unwrap();
    assert_eq!(ctx.series_status().await, "SUSPENDED");
    let m = submit_as(&ctx.p, &NoticeInput { target_type: "message".into(), target_id: "m1".into(), ..n.clone() }, "1", &ctx.demo.creator_user_id).await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &m, &act("REMOVED")).await.unwrap();
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Message" WHERE "id" = 'm1'"#).await, 0);
    assert_eq!(scalar::<Option<String>>(ctx.pool(), &format!(r#"SELECT "excerpt" FROM "Notice" WHERE "id" = '{m}'"#)).await.as_deref(), Some("threat"));
    let c = submit(&ctx.p, &NoticeInput { target_type: "creator".into(), target_id: "lunarivera".into(), ..n }, "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &c, &act("ACCOUNT_SUSPENDED")).await.unwrap();
    assert_eq!(count(ctx.pool(), &format!(r#"SELECT count(*) FROM "User" WHERE "id" = '{}' AND "bannedAt" IS NOT NULL"#, ctx.demo.creator_user_id)).await, 1);
    let mut rows: Vec<(String, String, String)> =
        sqlx::query_as(r#"SELECT "userId", "decision"::text, "targetType" FROM "Statement""#).fetch_all(ctx.pool()).await.unwrap();
    rows.sort_by(|a, b| a.2.cmp(&b.2));
    let creator = ctx.demo.creator_user_id.clone();
    assert_eq!(rows, vec![(ctx.fans[0].clone(), "REMOVED".into(), "message".into()), (creator.clone(), "RESTRICTED".into(), "series".into()), (creator, "ACCOUNT_SUSPENDED".into(), "user".into())]);
    assert_eq!(mails(&ctx.p, "luna@onlycase.local", "Moderation decision").len(), 2);
    assert_eq!(mails(&ctx.p, "fan0@test.local", "Moderation decision").len(), 1);
}

/// A decision on member reports sends a statement too: ground = terms, facts = the report reasons + the facts written for
/// the person (required: without them nothing changes); the internal note is never sent.
#[tokio::test]
async fn decisions_on_member_reports_send_a_statement() {
    let ctx = dsa_on(setup().await).await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    assert_eq!(code(decide_on_photo(&ctx.p, &ctx.admin, &ctx.photo, PhotoDecision::Remove, Some("internal: repeat offender"), None).await), ErrorCode::INVALID_INPUT);
    assert!(!ctx.is_hidden(&ctx.photo).await);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Report" WHERE "status" = 'OPEN'"#).await, 1);
    decide_on_photo(&ctx.p, &ctx.admin, &ctx.photo, PhotoDecision::Remove, Some("internal: repeat offender"), Some("The photo comes from another site.")).await.unwrap();
    let (decision, ground, facts, notice_id): (String, String, String, Option<String>) =
        sqlx::query_as(r#"SELECT "decision"::text, "ground"::text, "facts", "noticeId" FROM "Statement""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((decision.as_str(), ground.as_str(), notice_id), ("REMOVED", "TERMS", None));
    assert_eq!(facts, "Reported by members (Stolen or copyrighted image) and reviewed by a moderator. The photo comes from another site.");
    let mail = &mails(&ctx.p, "luna@onlycase.local", "Moderation decision")[0];
    assert!(mail.text.contains("follows a review by our moderators") && !mail.text.contains("repeat offender"));
}

/* ---------- Complaints ---------- */

async fn removed(ctx: &Ctx) -> (String, (String, String, String), (String, String, String)) {
    let id = submit(&ctx.p, &notice(ctx), "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &id, &NoticeDecisionInput { ground: Some("ILLEGAL".into()), ..act("REMOVED") }).await.unwrap();
    let affected = link_of(&mails(&ctx.p, "luna@onlycase.local", "Moderation decision").last().unwrap().text);
    let notifier = link_of(&mails(&ctx.p, "ana@x.fr", "Decision on your report").last().unwrap().text);
    (id, affected, notifier)
}

/// The person affected contests with the statement's link: a wrong token is INVALID_TOKEN, an empty text INVALID_INPUT, a
/// second complaint ALREADY_REPORTED. Reversing shows the photo again and e-mails the outcome; deciding twice: NOT_FOUND.
#[tokio::test]
async fn the_person_affected_contests_and_a_reversal_restores_the_photo() {
    let ctx = dsa_on(setup().await).await;
    let (_, (kind, id, token), _) = removed(&ctx).await;
    assert_eq!(code(submit_complaint(&ctx.p, &kind, &id, "wrong", "b", "1").await), ErrorCode::INVALID_TOKEN);
    assert_eq!(code(submit_complaint(&ctx.p, &kind, &id, &token, " ", "1").await), ErrorCode::INVALID_INPUT);
    let c = submit_complaint(&ctx.p, &kind, &id, &token, "I own the rights.", "1").await.unwrap();
    assert_eq!(code(submit_complaint(&ctx.p, &kind, &id, &token, "again", "1").await), ErrorCode::ALREADY_REPORTED);
    assert_eq!(dsa_counts(&ctx.p).await.unwrap()["openComplaints"], 1);
    let open = list_complaints(&ctx.p, true).await.unwrap();
    assert_eq!((open[0].by, open[0].complainant.as_deref(), open[0].decision.as_deref()), ("affected", Some("@lunarivera"), Some("REMOVED")));

    assert_eq!(code(decide_on_complaint(&ctx.p, &ctx.admin, &c.id, "REVERSED", " ").await), ErrorCode::INVALID_INPUT);
    assert!(decide_on_complaint(&ctx.p, &ctx.admin, &c.id, "REVERSED", "Rights confirmed.").await.unwrap());
    assert!(!ctx.is_hidden(&ctx.photo).await);
    let outcome = &mails(&ctx.p, "luna@onlycase.local", "Outcome of your complaint")[0];
    assert!(outcome.text.contains("Outcome: the decision is reversed.") && outcome.text.contains("Rights confirmed."));
    let done = list_complaints(&ctx.p, false).await.unwrap();
    assert_eq!((done[0].status.as_str(), done[0].resolved_by.as_deref()), ("REVERSED", Some("admin")));
    let actions = journal_actions(&ctx).await;
    for a in ["RECEIVE_COMPLAINT", "DECIDE_COMPLAINT", "RESTORE_PHOTO"] {
        assert!(actions.iter().any(|x| x == a), "{a}");
    }
    assert_eq!(code(decide_on_complaint(&ctx.p, &ctx.admin, &c.id, "UPHELD", "x").await), ErrorCode::NOT_FOUND);
}

/// A banned member can still contest (no session needed); the notifier contests with their own link and is told; after
/// 6 months both are refused.
#[tokio::test]
async fn suspended_members_and_notifiers_can_contest_within_six_months() {
    let ctx = dsa_on(setup().await).await;
    let (notice_id, affected, notifier) = removed(&ctx).await;
    set(ctx.pool(), &format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, ctx.demo.creator_user_id)).await;
    submit_complaint(&ctx.p, &affected.0, &affected.1, &affected.2, "b", "1").await.unwrap();
    let n = submit_complaint(&ctx.p, &notifier.0, &notifier.1, &notifier.2, "It should be a ban.", "1").await.unwrap();
    decide_on_complaint(&ctx.p, &ctx.admin, &n.id, "UPHELD", "Removal is enough.").await.unwrap();
    assert!(mails(&ctx.p, "ana@x.fr", "Outcome of your complaint")[0].text.contains("the decision is maintained"));

    set(ctx.pool(), r#"DELETE FROM "Complaint""#).await;
    ctx.p.clock.advance(chrono::Duration::days(COMPLAINT_WINDOW_DAYS + 1));
    assert_eq!(code(submit_complaint(&ctx.p, &affected.0, &affected.1, &affected.2, "late", "2").await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(submit_complaint(&ctx.p, &notifier.0, &notice_id, &notifier.2, "late", "2").await), ErrorCode::INVALID_INPUT);
}

/// Reversing an account suspension lifts the ban.
#[tokio::test]
async fn reversing_a_suspension_lifts_the_ban() {
    let ctx = dsa_on(setup().await).await;
    let id = submit(&ctx.p, &NoticeInput { target_type: "creator".into(), target_id: "lunarivera".into(), ..notice(&ctx) }, "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &id, &act("ACCOUNT_SUSPENDED")).await.unwrap();
    let (k, i, t) = link_of(&mails(&ctx.p, "luna@onlycase.local", "Moderation decision")[0].text);
    let c = submit_complaint(&ctx.p, &k, &i, &t, "Mistake", "1").await.unwrap();
    decide_on_complaint(&ctx.p, &ctx.admin, &c.id, "REVERSED", "Wrong account.").await.unwrap();
    assert_eq!(count(ctx.pool(), &format!(r#"SELECT count(*) FROM "User" WHERE "id" = '{}' AND "bannedAt" IS NULL"#, ctx.demo.creator_user_id)).await, 1);
}

/* ---------- Routes ---------- */

/// `POST /api/dsa/notices`: no session needed, but an Origin header (403 without, or from another site); a body that
/// lacks the good-faith declaration is 400; a signed-in member is kept as the notifier. `POST /api/dsa/complaints` too.
#[tokio::test]
async fn the_public_routes_need_a_same_origin_request_not_a_session() {
    let ctx = dsa_on(setup_with(platform::Settings::development().with("APP_URL", "http://localhost:3000")).await).await;
    let body = json!({ "targetType": "series", "targetId": "golden-hour", "reason": "PRIVACY", "explanation": "e", "name": "Ana", "email": "ana@x.fr", "goodFaith": true });
    assert_eq!(post_public(&ctx.p, "/api/dsa/notices", None, None, body.clone()).await.0, StatusCode::FORBIDDEN);
    assert_eq!(post_public(&ctx.p, "/api/dsa/notices", Some("https://evil.example"), None, body.clone()).await.0, StatusCode::FORBIDDEN);
    // The Origin must be the site itself (APP_URL), not merely the Host the request names.
    assert_eq!(post_with_host(&ctx.p, "evil.example", "http://evil.example", body.clone()).await, StatusCode::FORBIDDEN);
    let (status, json) = post_public(&ctx.p, "/api/dsa/notices", Some("http://localhost:3000"), None, body.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(json["id"].is_string() && json["receivedAt"].is_string());
    let token = ctx.session_for(&ctx.fans[0]).await;
    let mut creator = body.clone();
    creator["targetType"] = json!("creator");
    creator["targetId"] = json!("lunarivera");
    assert_eq!(post_public(&ctx.p, "/api/dsa/notices", Some("http://localhost:3000"), Some(&token), creator).await.0, StatusCode::OK);
    assert_eq!(scalar::<Option<String>>(ctx.pool(), r#"SELECT "notifierId" FROM "Notice" WHERE "targetType" = 'CREATOR'"#).await, Some(ctx.fans[0].clone()));
    let mut no_faith = body;
    no_faith["goodFaith"] = json!(false);
    assert_eq!(post_public(&ctx.p, "/api/dsa/notices", Some("http://localhost:3000"), None, no_faith).await.0, StatusCode::BAD_REQUEST);

    let complaint = json!({ "kind": "s", "id": "x", "token": "y", "body": "b" });
    assert_eq!(post_public(&ctx.p, "/api/dsa/complaints", None, None, complaint.clone()).await.0, StatusCode::FORBIDDEN);
    let (status, json) = post_public(&ctx.p, "/api/dsa/complaints", Some("http://localhost:3000"), None, complaint).await;
    assert_eq!((status, json["error"]["code"].as_str()), (StatusCode::BAD_REQUEST, Some("INVALID_TOKEN")));
}

/// The moderation routes: 401 signed out, 404 for a member, the queues and decisions for a moderator; a bad decision
/// is a 400 and leaves the notice open.
#[tokio::test]
async fn the_moderation_routes_are_for_moderators_only() {
    let ctx = dsa_on(setup().await).await;
    let id = submit(&ctx.p, &notice(&ctx), "1").await.unwrap();
    let decide = format!("/api/admin/notices/{id}");
    let fan = ctx.session_for(&ctx.fans[0]).await;
    for (token, expected) in [(None, StatusCode::UNAUTHORIZED), (Some(fan.as_str()), StatusCode::NOT_FOUND)] {
        assert_eq!(send(&ctx.p, "GET", "/api/admin/notices", token, None).await.0, expected);
        assert_eq!(send(&ctx.p, "GET", "/api/admin/complaints", token, None).await.0, expected);
        assert_eq!(send(&ctx.p, "POST", &decide, token, Some(r#"{"decision":"NO_ACTION"}"#)).await.0, expected);
        assert_eq!(send(&ctx.p, "POST", "/api/admin/complaints/x", token, Some(r#"{"outcome":"UPHELD","note":"n"}"#)).await.0, expected);
    }
    let admin = ctx.session_for(&ctx.admin).await;
    let (status, json, _) = send(&ctx.p, "GET", "/api/admin/notices", Some(&admin), None).await;
    assert_eq!((status, json["items"][0]["id"].as_str(), json["items"][0]["notifier"]["email"].as_str()), (StatusCode::OK, Some(id.as_str()), Some("ana@x.fr")));
    assert_eq!(send(&ctx.p, "POST", &decide, Some(&admin), Some(r#"{"decision":"BANISH"}"#)).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(send(&ctx.p, "POST", &decide, Some(&admin), Some(r#"{"decision":"REMOVED"}"#)).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(scalar::<String>(ctx.pool(), r#"SELECT "status"::text FROM "Notice""#).await, "OPEN");
    assert_eq!(send(&ctx.p, "POST", &decide, Some(&admin), Some(r#"{"decision":"NO_ACTION","note":"fine"}"#)).await.0, StatusCode::OK);
    let (_, done, _) = send(&ctx.p, "GET", "/api/admin/notices?view=done", Some(&admin), None).await;
    assert_eq!(done["items"][0]["decision"], "NO_ACTION");
    let (_, overview, _) = send(&ctx.p, "GET", "/api/admin/overview", Some(&admin), None).await;
    assert_eq!((overview["counts"]["openNotices"].as_i64(), overview["counts"]["openComplaints"].as_i64()), (Some(0), Some(0)));
    let (status, json, _) = send(&ctx.p, "GET", "/api/admin/complaints?view=done", Some(&admin), None).await;
    assert_eq!((status, json["items"].as_array().map(Vec::len)), (StatusCode::OK, Some(0)));
}

/* ---------- Reversals ---------- */

/// The statement link of the latest statement e-mail to `to`, contested.
async fn contest(ctx: &Ctx, to: &str) -> String {
    let (k, i, t) = link_of(&mails(&ctx.p, to, "Moderation decision").last().unwrap().text);
    submit_complaint(&ctx.p, &k, &i, &t, "Mistake", "9.9.9.9").await.unwrap().id
}

/// A ban set again by a later decision stays; the complainant is told the current state comes from another decision.
#[tokio::test]
async fn a_later_ban_is_not_lifted_by_a_reversal() {
    let ctx = dsa_on(setup().await).await;
    let id = submit(&ctx.p, &NoticeInput { target_type: "creator".into(), target_id: "lunarivera".into(), ..notice(&ctx) }, "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &id, &act("ACCOUNT_SUSPENDED")).await.unwrap();
    let c = contest(&ctx, "luna@onlycase.local").await;
    age(&ctx).await;
    set(ctx.pool(), &format!(r#"UPDATE "User" SET "bannedAt" = NULL WHERE "id" = '{}'"#, ctx.demo.creator_user_id)).await;
    ban_user(&ctx.p, &ctx.admin, &ctx.demo.creator_user_id, Some("new offence")).await.unwrap();
    assert!(!decide_on_complaint(&ctx.p, &ctx.admin, &c, "REVERSED", "Wrong account.").await.unwrap());
    assert_eq!(count(ctx.pool(), &format!(r#"SELECT count(*) FROM "User" WHERE "id" = '{}' AND "bannedAt" IS NOT NULL"#, ctx.demo.creator_user_id)).await, 1);
    assert!(mails(&ctx.p, "luna@onlycase.local", "Outcome of your complaint")[0].text.contains("the current state of the content results from another decision"));
}

/// A photo hidden again by a later decision stays hidden.
#[tokio::test]
async fn a_photo_hidden_again_later_stays_hidden() {
    let ctx = dsa_on(setup().await).await;
    let id = submit(&ctx.p, &notice(&ctx), "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &id, &act("REMOVED")).await.unwrap();
    let c = contest(&ctx, "luna@onlycase.local").await;
    age(&ctx).await;
    set(ctx.pool(), &format!(r#"INSERT INTO "ModerationLog" ("id", "adminId", "action", "targetType", "targetId", "targetLabel") VALUES ('later', '{}', 'HIDE_PHOTO', 'photo', '{}', 'p')"#, ctx.admin, ctx.photo)).await;
    assert!(!decide_on_complaint(&ctx.p, &ctx.admin, &c, "REVERSED", "n").await.unwrap());
    assert!(ctx.is_hidden(&ctx.photo).await);
}

/// An archived collection goes back to ARCHIVED, not LIVE.
#[tokio::test]
async fn an_archived_collection_goes_back_to_archived() {
    let ctx = dsa_on(setup().await).await;
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'ARCHIVED'"#).await;
    let id = submit(&ctx.p, &NoticeInput { target_type: "series".into(), target_id: "golden-hour".into(), ..notice(&ctx) }, "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &id, &act("RESTRICTED")).await.unwrap();
    let c = contest(&ctx, "luna@onlycase.local").await;
    assert!(decide_on_complaint(&ctx.p, &ctx.admin, &c, "REVERSED", "n").await.unwrap());
    assert_eq!(ctx.series_status().await, "ARCHIVED");
}

/// An account suspended over a photo: the photo, the collections, the creator profile and the cases come back.
#[tokio::test]
async fn reversing_a_suspension_over_a_photo_restores_everything_it_did() {
    let ctx = dsa_on(setup().await).await;
    let id = submit(&ctx.p, &notice(&ctx), "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &id, &act("ACCOUNT_SUSPENDED")).await.unwrap();
    assert_eq!(ctx.series_status().await, "SUSPENDED");
    let c = contest(&ctx, "luna@onlycase.local").await;
    assert!(decide_on_complaint(&ctx.p, &ctx.admin, &c, "REVERSED", "n").await.unwrap());
    assert!(!ctx.is_hidden(&ctx.photo).await);
    assert_eq!(ctx.series_status().await, "LIVE");
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Creator" WHERE NOT "active""#).await, 0);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Case" WHERE NOT "active""#).await, 0);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "User" WHERE "bannedAt" IS NOT NULL"#).await, 0);
}

/// A creator restricted: their collections come back. A deleted message cannot: the reversal says so.
#[tokio::test]
async fn reversing_a_creator_restriction_and_a_deleted_message() {
    let ctx = dsa_on(setup().await).await;
    let id = submit(&ctx.p, &NoticeInput { target_type: "creator".into(), target_id: "lunarivera".into(), ..notice(&ctx) }, "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &id, &act("RESTRICTED")).await.unwrap();
    let c = contest(&ctx, "luna@onlycase.local").await;
    assert!(decide_on_complaint(&ctx.p, &ctx.admin, &c, "REVERSED", "n").await.unwrap());
    assert_eq!(ctx.series_status().await, "LIVE");

    conversation(&ctx, "x").await;
    let m = submit_as(&ctx.p, &NoticeInput { target_type: "message".into(), target_id: "m1".into(), ..notice(&ctx) }, "1", &ctx.demo.creator_user_id).await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &m, &act("REMOVED")).await.unwrap();
    let mc = contest(&ctx, "fan0@test.local").await;
    assert!(!decide_on_complaint(&ctx.p, &ctx.admin, &mc, "REVERSED", "n").await.unwrap());
}

/// Two complaints at once on the same decision: one is filed, the other is ALREADY_REPORTED (unique index).
#[tokio::test]
async fn two_complaints_at_once_file_only_one() {
    let ctx = dsa_on(setup().await).await;
    let id = submit(&ctx.p, &notice(&ctx), "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &id, &act("REMOVED")).await.unwrap();
    let (k, i, t) = link_of(&mails(&ctx.p, "luna@onlycase.local", "Moderation decision")[0].text);
    let (a, b) = tokio::join!(submit_complaint(&ctx.p, &k, &i, &t, "a", "8.8.8.1"), submit_complaint(&ctx.p, &k, &i, &t, "b", "8.8.8.2"));
    assert_eq!([a.is_ok(), b.is_ok()].iter().filter(|x| **x).count(), 1);
    let err = if a.is_err() { a.unwrap_err() } else { b.unwrap_err() };
    assert_eq!(err.code(), Some(ErrorCode::ALREADY_REPORTED));
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Complaint""#).await, 1);
}

/* ---------- Last review fixes ---------- */

/// One mailbox counts once whatever its spelling (`+tag`, Gmail dots); past the site-wide hourly cap the notice is stored
/// and the acknowledgement skipped.
#[tokio::test]
async fn acknowledgements_are_capped_per_mailbox_and_site_wide() {
    assert_eq!(mailbox_key(" A.n.a+promo@GoogleMail.com "), "ana@gmail.com");
    assert_eq!(mailbox_key("a.n.a+x@example.org"), "a.n.a@example.org");
    let ctx = dsa_on(setup().await).await;
    for (i, email) in ["ana@gmail.com", "a.na+1@gmail.com", "A.N.A+2@googlemail.com", "an.a@gmail.com"].iter().enumerate() {
        submit(&ctx.p, &NoticeInput { email: Some((*email).into()), ..notice(&ctx) }, &format!("198.51.100.{i}")).await.unwrap();
    }
    let acks = ctx.p.mailer.sent().into_iter().filter(|m| m.subject.starts_with("We received your report")).count();
    assert_eq!(acks, ACKS_PER_RECIPIENT_PER_DAY as usize);
    set(
        ctx.pool(),
        &format!(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT 'notice-ack-all', now() FROM generate_series(1, {ACKS_PER_HOUR_SITE_WIDE})"#),
    )
    .await;
    submit(&ctx.p, &NoticeInput { email: Some("zoe@x.fr".into()), ..notice(&ctx) }, "198.51.100.9").await.unwrap();
    assert!(mails(&ctx.p, "zoe@x.fr", "").is_empty());
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Notice" WHERE "notifierEmail" = 'zoe@x.fr'"#).await, 1);
}

/// A photo hidden by an earlier decision stays hidden when a later decision on it is reversed; a photo auto-hidden by
/// the reports being decided is that decision's doing.
#[tokio::test]
async fn reversing_a_later_decision_keeps_a_photo_hidden_by_an_earlier_one() {
    let ctx = dsa_on(setup().await).await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    decide_on_photo(&ctx.p, &ctx.admin, &ctx.photo, PhotoDecision::Remove, None, Some("Decision A.")).await.unwrap();
    report_photo(&ctx.p, &ctx.fans[1], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    decide_on_photo(&ctx.p, &ctx.admin, &ctx.photo, PhotoDecision::Remove, None, Some("Decision B.")).await.unwrap();
    let b: String = scalar(ctx.pool(), r#"SELECT "effects"->>'photos' FROM "Statement" WHERE "facts" LIKE '%Decision B.%'"#).await;
    assert_eq!(b, "[]");
    let c = contest(&ctx, "luna@onlycase.local").await;
    decide_on_complaint(&ctx.p, &ctx.admin, &c, "REVERSED", "n").await.unwrap();
    assert!(ctx.is_hidden(&ctx.photo).await);

    common::own(ctx.pool(), &ctx.fans[0], &ctx.other_photo).await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.other_photo, "MINOR", None).await.unwrap(); // hidden at once by the system
    decide_on_photo(&ctx.p, &ctx.admin, &ctx.other_photo, PhotoDecision::Remove, None, Some("f")).await.unwrap();
    let own = count(ctx.pool(), &format!(r#"SELECT count(*) FROM "Statement" WHERE "effects"->'photos' ? '{}'"#, ctx.other_photo)).await;
    assert_eq!(own, 1);
}

/// A statement made before effects existed (`{}`) reverses as PARTIAL: nothing undone, accurate wording.
#[tokio::test]
async fn a_statement_without_effects_reverses_as_partial() {
    let ctx = dsa_on(setup().await).await;
    let id = submit(&ctx.p, &notice(&ctx), "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &id, &act("REMOVED")).await.unwrap();
    set(ctx.pool(), r#"UPDATE "Statement" SET "effects" = '{}'"#).await;
    let c = contest(&ctx, "luna@onlycase.local").await;
    assert!(!decide_on_complaint(&ctx.p, &ctx.admin, &c, "REVERSED", "n").await.unwrap());
    assert!(ctx.is_hidden(&ctx.photo).await);
    assert!(mails(&ctx.p, "luna@onlycase.local", "Outcome of your complaint")[0].text.contains("the current state of the content results from another decision"));
}

/// Flag `dsa` off (the default): the public routes answer 404 and store nothing; a decision on member reports needs no facts
/// and writes or sends no statement of reasons, as before the DSA tools.
#[tokio::test]
async fn with_the_flag_off_nothing_public_and_decisions_work_as_before() {
    let ctx = setup().await;
    let notice_body = json!({ "targetType": "photo", "targetId": ctx.photo, "reason": "PRIVACY", "explanation": "x", "name": "A", "email": "a@x.fr", "goodFaith": true });
    let (status, _) = post_public(&ctx.p, "/api/dsa/notices", Some("http://localhost:3000"), None, notice_body).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = post_public(&ctx.p, "/api/dsa/complaints", Some("http://localhost:3000"), None, json!({ "kind": "s", "id": "x", "token": "t", "body": "b" })).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(count(ctx.pool(), r#"SELECT COUNT(*) FROM "Notice""#).await, 0);

    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    decide_on_photo(&ctx.p, &ctx.admin, &ctx.photo, PhotoDecision::Remove, Some("journal only"), None).await.unwrap();
    assert!(ctx.is_hidden(&ctx.photo).await);
    assert_eq!(count(ctx.pool(), r#"SELECT COUNT(*) FROM "Statement""#).await, 0);
    assert!(!journal_actions(&ctx).await.contains(&"SEND_STATEMENT".to_string()));
    assert!(mails(&ctx.p, "luna@onlycase.local", "Moderation decision").is_empty());
}
