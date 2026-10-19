//! # Feature: reporting messages
//!
//! Either side of a conversation can report a message received from the other (the text is kept as evidence, even if
//! the message disappears later), or the whole conversation. A reason is required (six possible), "OTHER" needs
//! details; details are trimmed and cut at 500 characters. Nobody reports their own message; a message is reported
//! once per member; a conversation once while that report is still open; at most 10 reports per hour per member.
//! The reporter sees their reported messages marked (`reported: true`), and only them.
//!
//! ## What is tested
//! `report_in_conversation`, `report_message`, `reported_message_ids` and the queue listing `list_message_reports`
//! (src/messages.rs, src/message_safety.rs).
//!
//! ## How
//! The four tests of the "reporting messages" block of `src/server/message-safety.test.ts`, then every remaining
//! branch. Report rows are read back in SQL.

mod common;

use common::{code, message, report, report_message, setup};
use messaging::message_safety::{list_message_reports, ReportInput, ReportView};
use messaging::messages::{get_conversation, report_in_conversation};
use platform::ErrorCode;

/// Port of "lets either side report a message from the other, keeps the text as evidence and marks it reported".
#[tokio::test]
async fn either_side_reports_a_message_its_text_is_kept_and_it_is_marked_for_the_reporter() {
    let ctx = setup().await;
    let p = &ctx.p;
    ctx.send(&ctx.fan, &ctx.conv, "send me pics or else").await.unwrap();
    let m = get_conversation(p, &ctx.creator, &ctx.conv).await.unwrap().messages.remove(0);
    assert!(!m.reported);

    let input = ReportInput { message_id: Some(m.id.clone()), reason: "THREAT".into(), details: Some(" scary ".into()) };
    assert!(report_in_conversation(p, &ctx.creator, &ctx.conv, &input).await.unwrap().reported);
    assert!(get_conversation(p, &ctx.creator, &ctx.conv).await.unwrap().messages[0].reported);
    assert!(!get_conversation(p, &ctx.fan, &ctx.conv).await.unwrap().messages[0].reported, "the reporter only");

    let queue = list_message_reports(p, ReportView::Open).await.unwrap();
    assert_eq!(queue.len(), 1);
    let r = &queue[0];
    assert_eq!((r.reason.as_str(), r.details.as_deref(), r.reporter.as_str()), ("THREAT", Some("scary"), "lea"));
    assert_eq!((r.reported.id.as_str(), r.reported.username.as_str()), (ctx.fan.as_str(), "fan"));
    assert_eq!((r.message.as_deref(), r.serious), (Some("send me pics or else"), true));
}

/// Port of "rejects reporting your own message, an unknown message, a duplicate, or a missing reason text".
#[tokio::test]
async fn own_unknown_duplicate_or_unexplained_reports_are_refused() {
    let ctx = setup().await;
    let p = &ctx.p;
    ctx.send(&ctx.fan, &ctx.conv, "hello").await.unwrap();
    ctx.send(&ctx.creator, &ctx.conv, "hi").await.unwrap();
    let msgs = get_conversation(p, &ctx.fan, &ctx.conv).await.unwrap().messages;
    let (first, second) = (&msgs[0].id, &msgs[1].id);

    assert_eq!(code(report_in_conversation(p, &ctx.fan, &ctx.conv, &report_message(first, "SPAM")).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(report_in_conversation(p, &ctx.fan, &ctx.conv, &report_message("nope", "SPAM")).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(report_in_conversation(p, &ctx.fan, &ctx.conv, &report_message(second, "OTHER")).await), ErrorCode::INVALID_INPUT);

    report_in_conversation(p, &ctx.fan, &ctx.conv, &report_message(second, "SPAM")).await.unwrap();
    assert_eq!(code(report_in_conversation(p, &ctx.fan, &ctx.conv, &report_message(second, "SPAM")).await), ErrorCode::INVALID_INPUT);
}

/// Port of "reports a whole conversation once, and only for participants".
#[tokio::test]
async fn a_whole_conversation_is_reported_once_and_only_by_participants() {
    let ctx = setup().await;
    let p = &ctx.p;
    ctx.send(&ctx.fan, &ctx.conv, "hello").await.unwrap();
    assert_eq!(code(report_in_conversation(p, &ctx.other, &ctx.conv, &report("SPAM")).await), ErrorCode::NOT_FOUND);
    report_in_conversation(p, &ctx.creator, &ctx.conv, &report("HARASSMENT")).await.unwrap();
    assert_eq!(code(report_in_conversation(p, &ctx.creator, &ctx.conv, &report("SPAM")).await), ErrorCode::INVALID_INPUT);
    let queue = list_message_reports(p, ReportView::Open).await.unwrap();
    assert_eq!(queue.len(), 1);
    assert_eq!((queue[0].message_id.as_deref(), queue[0].message.as_deref(), queue[0].reason.as_str()), (None, None, "HARASSMENT"));
}

/// Port of "puts serious reasons first in the queue".
#[tokio::test]
async fn serious_reasons_come_first_in_the_queue() {
    let ctx = setup().await;
    ctx.send(&ctx.fan, &ctx.conv, "a").await.unwrap();
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report("SPAM")).await.unwrap();
    let (pat, conv2) = ctx.second_creator("pat").await;
    ctx.send(&ctx.fan, &conv2, "b").await.unwrap();
    ctx.p.clock.advance(chrono::Duration::seconds(1));
    report_in_conversation(&ctx.p, &pat, &conv2, &report("MINOR")).await.unwrap();
    let reasons: Vec<String> = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().into_iter().map(|r| r.reason).collect();
    assert_eq!(reasons, vec!["MINOR", "SPAM"]);
}

/// Each refusal carries the message of the TS.
#[tokio::test]
async fn refusals_carry_the_messages_of_the_node_service() {
    let ctx = setup().await;
    let p = &ctx.p;
    let mine = ctx.send(&ctx.fan, &ctx.conv, "hello").await.unwrap().id;
    let theirs = ctx.send(&ctx.creator, &ctx.conv, "hi").await.unwrap().id;
    assert_eq!(message(report_in_conversation(p, &ctx.fan, &ctx.conv, &report("RUDE")).await), "Pick a reason.");
    let blank = ReportInput { message_id: Some(theirs.clone()), reason: "OTHER".into(), details: Some("   ".into()) };
    assert_eq!(message(report_in_conversation(p, &ctx.fan, &ctx.conv, &blank).await), "Tell us what is wrong.");
    assert_eq!(message(report_in_conversation(p, &ctx.fan, &ctx.conv, &report_message(&mine, "SPAM")).await), "You cannot report your own message.");
    report_in_conversation(p, &ctx.fan, &ctx.conv, &report_message(&theirs, "SPAM")).await.unwrap();
    assert_eq!(message(report_in_conversation(p, &ctx.fan, &ctx.conv, &report_message(&theirs, "THREAT")).await), "You already reported this message.");
    report_in_conversation(p, &ctx.fan, &ctx.conv, &report("SPAM")).await.unwrap();
    assert_eq!(message(report_in_conversation(p, &ctx.fan, &ctx.conv, &report("SPAM")).await), "You already reported this conversation.");
}

/// "OTHER" with details is accepted; details are trimmed and cut at 500 characters; blank details are dropped.
#[tokio::test]
async fn details_are_trimmed_and_cut_at_500_characters() {
    let ctx = setup().await;
    let a = ctx.send(&ctx.creator, &ctx.conv, "a").await.unwrap().id;
    let b = ctx.send(&ctx.creator, &ctx.conv, "b").await.unwrap().id;
    let long = ReportInput { message_id: Some(a), reason: "OTHER".into(), details: Some(format!("  {}  ", "d".repeat(600))) };
    report_in_conversation(&ctx.p, &ctx.fan, &ctx.conv, &long).await.unwrap();
    let blank = ReportInput { message_id: Some(b), reason: "SPAM".into(), details: Some("  ".into()) };
    report_in_conversation(&ctx.p, &ctx.fan, &ctx.conv, &blank).await.unwrap();
    let details: Vec<Option<String>> = sqlx::query_scalar(r#"SELECT "details" FROM "MessageReport" ORDER BY "reason"::text"#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(details, vec![Some("d".repeat(500)), None]);
}

/// The reported person is the other side, whoever reports; the reported message's text is kept even after it is gone.
#[tokio::test]
async fn the_report_targets_the_other_side_and_keeps_the_text() {
    let ctx = setup().await;
    let m = ctx.send(&ctx.creator, &ctx.conv, "rude words").await.unwrap().id;
    report_in_conversation(&ctx.p, &ctx.fan, &ctx.conv, &report_message(&m, "HARASSMENT")).await.unwrap();
    ctx.exec(&format!(r#"DELETE FROM "Message" WHERE "id" = '{m}'"#)).await;
    let r = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0);
    assert_eq!((r.reported.id, r.message_id, r.message.as_deref()), (ctx.creator.clone(), None, Some("rude words")));
    assert_eq!(r.conversation_id, ctx.conv);
}

/// A message of another conversation can't be reported from this one (NOT_FOUND).
#[tokio::test]
async fn a_message_of_another_conversation_is_not_found() {
    let ctx = setup().await;
    let (pat, conv2) = ctx.second_creator("pat").await;
    let elsewhere = ctx.send(&pat, &conv2, "x").await.unwrap().id;
    assert_eq!(code(report_in_conversation(&ctx.p, &ctx.fan, &ctx.conv, &report_message(&elsewhere, "SPAM")).await), ErrorCode::NOT_FOUND);
}

/// Once the conversation-level report is handled, the conversation can be reported again.
#[tokio::test]
async fn a_handled_conversation_report_allows_a_new_one() {
    let ctx = setup().await;
    report_in_conversation(&ctx.p, &ctx.fan, &ctx.conv, &report("SPAM")).await.unwrap();
    ctx.exec(r#"UPDATE "MessageReport" SET "status" = 'DISMISSED'"#).await;
    assert!(report_in_conversation(&ctx.p, &ctx.fan, &ctx.conv, &report("SPAM")).await.is_ok());
}

/// At most 10 reports per hour per member: the 11th is RATE_LIMITED; refused reports don't count.
#[tokio::test]
async fn reports_are_limited_to_10_per_hour() {
    let ctx = setup().await;
    let mut ids = Vec::new();
    for i in 0..11 {
        ids.push(ctx.send(&ctx.creator, &ctx.conv, &format!("m{i}")).await.unwrap().id);
        if i % 10 == 9 {
            ctx.p.clock.advance(chrono::Duration::seconds(60)); // stay under the message rate limit
        }
    }
    let _ = report_in_conversation(&ctx.p, &ctx.fan, &ctx.conv, &report("RUDE")).await;
    for id in &ids[..10] {
        report_in_conversation(&ctx.p, &ctx.fan, &ctx.conv, &report_message(id, "SPAM")).await.unwrap();
    }
    assert_eq!(code(report_in_conversation(&ctx.p, &ctx.fan, &ctx.conv, &report_message(&ids[10], "SPAM")).await), ErrorCode::RATE_LIMITED);
    ctx.p.clock.advance(chrono::Duration::hours(1));
    assert!(report_in_conversation(&ctx.p, &ctx.fan, &ctx.conv, &report_message(&ids[10], "SPAM")).await.is_ok());
}

/// The queue shows, for each report, how many open reports target the same person; the "done" view lists handled
/// ones, latest first.
#[tokio::test]
async fn the_queue_counts_open_reports_per_person_and_lists_handled_ones_latest_first() {
    let ctx = setup().await;
    ctx.send(&ctx.fan, &ctx.conv, "a").await.unwrap();
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report("SPAM")).await.unwrap();
    let (pat, conv2) = ctx.second_creator("pat").await;
    ctx.send(&ctx.fan, &conv2, "b").await.unwrap();
    report_in_conversation(&ctx.p, &pat, &conv2, &report("HARASSMENT")).await.unwrap();
    let open = list_message_reports(&ctx.p, ReportView::Open).await.unwrap();
    assert!(open.iter().all(|r| r.open_against_user == 2 && !r.serious && r.status == "OPEN"));
    assert_eq!(open.iter().map(|r| r.reason.as_str()).collect::<Vec<_>>(), vec!["SPAM", "HARASSMENT"], "oldest first");

    ctx.exec(r#"UPDATE "MessageReport" SET "status" = 'ACTIONED'"#).await;
    assert!(list_message_reports(&ctx.p, ReportView::Open).await.unwrap().is_empty());
    let done = list_message_reports(&ctx.p, ReportView::Done).await.unwrap();
    assert_eq!(done.iter().map(|r| r.reason.as_str()).collect::<Vec<_>>(), vec!["HARASSMENT", "SPAM"], "latest first");
    assert!(done.iter().all(|r| r.open_against_user == 0));
    assert!(done[0].created_at.ends_with('Z'));
}

async fn wait_mails(ctx: &common::Ctx, n: usize) -> Vec<platform::mail_transport::OutgoingMail> {
    for _ in 0..300 {
        if ctx.p.mailer.sent().len() >= n {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    ctx.p.mailer.sent()
}

/// Each report emails the moderators in the background (MESSAGE_REPORTED, link to the messages tab): "urgent" in the
/// subject for a threat or a minor; the reported message quoted, or "reported their conversation" without one; the
/// reason's label and the details quoted.
#[tokio::test]
async fn a_report_emails_the_moderators() {
    let ctx = setup().await;
    let p = &ctx.p;
    ctx.send(&ctx.fan, &ctx.conv, "send me pics or else").await.unwrap();
    let m = get_conversation(p, &ctx.creator, &ctx.conv).await.unwrap().messages.remove(0);
    let input = ReportInput { message_id: Some(m.id.clone()), reason: "THREAT".into(), details: Some(" scary ".into()) };
    report_in_conversation(p, &ctx.creator, &ctx.conv, &input).await.unwrap();
    let sent = wait_mails(&ctx, 1).await;
    assert_eq!((sent[0].to.as_str(), sent[0].subject.as_str()), ("admin@test.local", "Urgent message report against @fan"));
    assert_eq!(
        sent[0].text,
        "@lea reported a message from @fan:\n« send me pics or else »\nReason: Threats\n« scary »\n\nReview it in the moderation panel:\nhttp://localhost:3000/#admin=messages"
    );
    p.mailer.clear();
    let whole = ReportInput { message_id: None, reason: "SPAM".into(), details: None };
    report_in_conversation(p, &ctx.fan, &ctx.conv, &whole).await.unwrap();
    let sent = wait_mails(&ctx, 1).await;
    assert_eq!(sent[0].subject, "Message report against @lea");
    assert!(sent[0].text.starts_with("@fan reported their conversation with @lea.\nReason: Spam or scam\n\n"), "{}", sent[0].text);
}

/// The reason labels of the alert email (`MESSAGE_REASON_LABEL`).
#[test]
fn reason_labels() {
    use messaging::message_safety::message_reason_label;
    assert_eq!(
        ["HARASSMENT", "SEXUAL_SOLICITATION", "THREAT", "SPAM", "MINOR", "OTHER"].map(message_reason_label),
        ["Harassment or insults", "Unwanted sexual content or requests", "Threats", "Spam or scam", "Involves a minor", "Something else"]
    );
}
