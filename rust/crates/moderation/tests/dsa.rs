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
use common::{app, count, scalar, send, set, setup, Ctx};
use moderation::dsa::{
    decide_on_complaint, decide_on_notice, dsa_counts, list_complaints, list_notices, submit_complaint, submit_notice, target_key, NoticeDecisionInput, NoticeInput,
    COMPLAINT_WINDOW_DAYS, NOTICES_PER_HOUR,
};
use moderation::moderation::{decide_on_photo, report_photo, PhotoDecision};
use platform::mail_transport::OutgoingMail;
use platform::{ErrorCode, Locale, Platform};
use serde_json::{json, Value};
use tower::ServiceExt;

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

/* ---------- Notices ---------- */

/// Accepted without an account, stored with its time of receipt (`receivedAt`), journaled RECEIVE_NOTICE by "system",
/// listed in the open queue with the decisions that fit a photo.
#[tokio::test]
async fn notices_are_accepted_without_an_account_and_journaled() {
    let ctx = setup().await;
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
    let ctx = setup().await;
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
    let ctx = setup().await;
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

/// The acknowledgement goes to the notifier's address in their language (vouvoiement in French), with the location and
/// the /dsa page; none when anonymous.
#[tokio::test]
async fn the_notifier_gets_an_acknowledgement() {
    let ctx = setup().await;
    let n = NoticeInput { location: Some("https://onlycase.fr/#photo".into()), ..notice(&ctx) };
    let r = submit_notice(&ctx.p, &n, "1", None, Locale::Fr).await.unwrap();
    submit(&ctx.p, &NoticeInput { reason: "CHILD_SEXUAL_ABUSE".into(), name: None, email: None, ..notice(&ctx) }, "1").await.unwrap();
    let acks = mails(&ctx.p, "ana@x.fr", "");
    assert_eq!(acks.len(), 1);
    assert_eq!(acks[0].subject, format!("Nous avons bien reçu votre signalement (réf. {})", r.id));
    assert!(acks[0].text.contains("https://onlycase.fr/#photo"));
    assert!(acks[0].text.contains("http://localhost:3000/dsa"));
}

/// Targets: a collection from its address, a creator by handle, a message by id (its copy is kept).
#[tokio::test]
async fn notices_target_photos_collections_creators_and_messages() {
    let ctx = setup().await;
    let conv = uuid::Uuid::new_v4().to_string();
    set(ctx.pool(), &format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('{conv}', '{}', '{}')"#, ctx.fans[0], ctx.demo.creator_id)).await;
    set(ctx.pool(), &format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('m1', '{conv}', '{}', 'illegal offer')"#, ctx.fans[0])).await;
    let n = notice(&ctx);
    submit(&ctx.p, &NoticeInput { target_type: "series".into(), target_id: "https://onlycase.fr/creators/lunarivera/golden-hour?x=1".into(), ..n.clone() }, "1").await.unwrap();
    submit(&ctx.p, &NoticeInput { target_type: "creator".into(), target_id: "@lunarivera".into(), ..n.clone() }, "1").await.unwrap();
    submit(&ctx.p, &NoticeInput { target_type: "message".into(), target_id: "m1".into(), ..n }, "1").await.unwrap();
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
    let ctx = setup().await;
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
    let ctx = setup().await;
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
    let ctx = setup().await;
    let conv = uuid::Uuid::new_v4().to_string();
    set(ctx.pool(), &format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('{conv}', '{}', '{}')"#, ctx.fans[0], ctx.demo.creator_id)).await;
    set(ctx.pool(), &format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('m1', '{conv}', '{}', 'threat')"#, ctx.fans[0])).await;
    let n = notice(&ctx);
    let s = submit(&ctx.p, &NoticeInput { target_type: "series".into(), target_id: "golden-hour".into(), ..n.clone() }, "1").await.unwrap();
    decide_on_notice(&ctx.p, &ctx.admin, &s, &act("RESTRICTED")).await.unwrap();
    assert_eq!(ctx.series_status().await, "SUSPENDED");
    let m = submit(&ctx.p, &NoticeInput { target_type: "message".into(), target_id: "m1".into(), ..n.clone() }, "1").await.unwrap();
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

/// A decision on member reports sends a statement too: ground = terms, facts = the report reasons + the note.
#[tokio::test]
async fn decisions_on_member_reports_send_a_statement() {
    let ctx = setup().await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    decide_on_photo(&ctx.p, &ctx.admin, &ctx.photo, PhotoDecision::Remove, Some("stolen picture")).await.unwrap();
    let (decision, ground, facts, notice_id): (String, String, String, Option<String>) =
        sqlx::query_as(r#"SELECT "decision"::text, "ground"::text, "facts", "noticeId" FROM "Statement""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((decision.as_str(), ground.as_str(), notice_id), ("REMOVED", "TERMS", None));
    assert_eq!(facts, "Reported by members (Stolen or copyrighted image) and reviewed by a moderator. stolen picture");
    assert!(mails(&ctx.p, "luna@onlycase.local", "Moderation decision")[0].text.contains("follows a review by our moderators"));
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
    let ctx = setup().await;
    let (_, (kind, id, token), _) = removed(&ctx).await;
    assert_eq!(code(submit_complaint(&ctx.p, &kind, &id, "wrong", "b", "1").await), ErrorCode::INVALID_TOKEN);
    assert_eq!(code(submit_complaint(&ctx.p, &kind, &id, &token, " ", "1").await), ErrorCode::INVALID_INPUT);
    let c = submit_complaint(&ctx.p, &kind, &id, &token, "I own the rights.", "1").await.unwrap();
    assert_eq!(code(submit_complaint(&ctx.p, &kind, &id, &token, "again", "1").await), ErrorCode::ALREADY_REPORTED);
    assert_eq!(dsa_counts(&ctx.p).await.unwrap()["openComplaints"], 1);
    let open = list_complaints(&ctx.p, true).await.unwrap();
    assert_eq!((open[0].by, open[0].complainant.as_deref(), open[0].decision.as_deref()), ("affected", Some("@lunarivera"), Some("REMOVED")));

    assert_eq!(code(decide_on_complaint(&ctx.p, &ctx.admin, &c.id, "REVERSED", " ").await), ErrorCode::INVALID_INPUT);
    decide_on_complaint(&ctx.p, &ctx.admin, &c.id, "REVERSED", "Rights confirmed.").await.unwrap();
    assert!(!ctx.is_hidden(&ctx.photo).await);
    let outcome = &mails(&ctx.p, "luna@onlycase.local", "Outcome of your complaint")[0];
    assert!(outcome.text.contains("the decision is reversed") && outcome.text.contains("Rights confirmed."));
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
    let ctx = setup().await;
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
    let ctx = setup().await;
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
    let ctx = setup().await;
    let body = json!({ "targetType": "series", "targetId": "golden-hour", "reason": "PRIVACY", "explanation": "e", "name": "Ana", "email": "ana@x.fr", "goodFaith": true });
    assert_eq!(post_public(&ctx.p, "/api/dsa/notices", None, None, body.clone()).await.0, StatusCode::FORBIDDEN);
    assert_eq!(post_public(&ctx.p, "/api/dsa/notices", Some("https://evil.example"), None, body.clone()).await.0, StatusCode::FORBIDDEN);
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
    let ctx = setup().await;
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
