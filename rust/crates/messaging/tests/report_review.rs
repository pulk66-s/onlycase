//! # Feature: moderators review message reports
//!
//! A moderator sees the queue (open reports, serious reasons first; or the handled ones), opens the conversation behind
//! a report — five messages before the reported one, it and five after, or the latest fifteen for a conversation-level
//! report — and every such access to private messages is written to the journal (VIEW_CONVERSATION,
//! "reporter ↔ reported"). Then they settle it once:
//! - dismiss: nothing wrong (DISMISSED, journal DISMISS_REPORTS with the note);
//! - resolve: justified, no action on the account (ACTIONED, journal ACTION_MESSAGE_REPORT);
//! - ban_user: the reported account is banned (moderation's banUserTx) and every open report about it is settled.
//!
//! A report already handled gives NOT_FOUND "This report was already handled."; a moderator can't be banned, and then
//! nothing is settled (one transaction).
//!
//! ## What is tested
//! `get_report_context`, `decide_on_message_report`, `list_message_reports` (src/message_safety.rs), with
//! `moderation::moderation::{moderation_counts, list_moderation_log}` to observe the effects like the TS tests do.
//!
//! ## How
//! The four tests of the "moderating message reports" block of `src/server/message-safety.test.ts`, then every
//! remaining branch. The journal and the accounts are read back in SQL.

mod common;

use common::{code, message, report, report_message, setup};
use messaging::message_safety::{decide_on_message_report, get_report_context, list_message_reports, MessageDecision, ReportView};
use messaging::messages::{get_conversation, report_in_conversation};
use moderation::moderation::{list_moderation_log, moderation_counts};
use platform::ErrorCode;

/// Port of "shows the conversation around the reported message and journals the access".
#[tokio::test]
async fn the_context_shows_the_messages_around_the_reported_one_and_is_journaled() {
    let ctx = setup().await;
    for t in ["m1", "m2", "m3", "m4", "m5", "m6", "m7"] {
        ctx.send(&ctx.fan, &ctx.conv, t).await.unwrap();
    }
    let msgs = get_conversation(&ctx.p, &ctx.creator, &ctx.conv).await.unwrap().messages;
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report_message(&msgs[3].id, "HARASSMENT")).await.unwrap();
    let report = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0);

    let c = get_report_context(&ctx.p, &ctx.admin, &report.id).await.unwrap();
    assert_eq!(c.messages.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), vec!["m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
    assert_eq!(c.messages.iter().filter(|m| m.flagged).map(|m| m.body.as_str()).collect::<Vec<_>>(), vec!["m4"]);
    assert!(c.messages.iter().all(|m| m.from == "reported"), "all sent by the fan");
    assert_eq!((c.reporter.as_str(), c.reported.as_str()), ("lea", "fan"));

    let journal = list_moderation_log(&ctx.p).await.unwrap();
    assert_eq!(journal.len(), 1);
    assert_eq!((journal[0].action.as_str(), journal[0].by.as_str(), journal[0].target.as_str()), ("VIEW_CONVERSATION", "admin", "lea ↔ fan"));
}

/// Port of "dismisses or settles a report once, and counts the open ones".
#[tokio::test]
async fn a_report_is_dismissed_once_and_the_open_count_follows() {
    let ctx = setup().await;
    ctx.send(&ctx.fan, &ctx.conv, "hello").await.unwrap();
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report("SPAM")).await.unwrap();
    assert_eq!(moderation_counts(&ctx.p).await.unwrap().open_messages, 1);
    let report = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0);

    decide_on_message_report(&ctx.p, &ctx.admin, &report.id, MessageDecision::Dismiss, Some("false alarm"), Some("f")).await.unwrap();
    assert_eq!(moderation_counts(&ctx.p).await.unwrap().open_messages, 0);
    assert!(list_message_reports(&ctx.p, ReportView::Open).await.unwrap().is_empty());
    let done = list_message_reports(&ctx.p, ReportView::Done).await.unwrap();
    assert_eq!((done[0].id.as_str(), done[0].status.as_str()), (report.id.as_str(), "DISMISSED"));
    assert_eq!(code(decide_on_message_report(&ctx.p, &ctx.admin, &report.id, MessageDecision::Resolve, None, Some("f")).await), ErrorCode::NOT_FOUND);
    let journal = list_moderation_log(&ctx.p).await.unwrap();
    assert_eq!((journal[0].action.as_str(), journal[0].note.as_deref()), ("DISMISS_REPORTS", Some("false alarm")));
}

/// Port of "bans the reported account and settles every open report about it".
#[tokio::test]
async fn ban_user_bans_the_account_and_settles_every_open_report_about_it() {
    let ctx = setup().await;
    ctx.send(&ctx.fan, &ctx.conv, "hello").await.unwrap();
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report("THREAT")).await.unwrap();
    let (pat, conv2) = ctx.second_creator("pat").await;
    ctx.send(&ctx.fan, &conv2, "hey").await.unwrap();
    report_in_conversation(&ctx.p, &pat, &conv2, &report("SPAM")).await.unwrap();
    assert!(list_message_reports(&ctx.p, ReportView::Open).await.unwrap().iter().all(|r| r.open_against_user == 2));

    let first = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0);
    decide_on_message_report(&ctx.p, &ctx.admin, &first.id, MessageDecision::BanUser, Some("threats"), Some("f")).await.unwrap();
    assert_eq!(ctx.count(&format!(r#"SELECT count(*) FROM "User" WHERE "id" = '{}' AND "bannedAt" IS NOT NULL"#, ctx.fan)).await, 1);
    assert!(list_message_reports(&ctx.p, ReportView::Open).await.unwrap().is_empty());
    let statuses: Vec<String> = list_message_reports(&ctx.p, ReportView::Done).await.unwrap().into_iter().map(|r| r.status).collect();
    assert_eq!(statuses, vec!["ACTIONED", "ACTIONED"]);
    let actions: Vec<String> = list_moderation_log(&ctx.p).await.unwrap().into_iter().map(|l| l.action).collect();
    assert!(actions.contains(&"BAN_USER".to_string()) && actions.contains(&"ACTION_MESSAGE_REPORT".to_string()));
}

/// Port of "refuses to ban a moderator and leaves the report open".
#[tokio::test]
async fn banning_a_moderator_is_refused_and_the_report_stays_open() {
    let ctx = setup().await;
    ctx.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, ctx.fan)).await;
    ctx.send(&ctx.fan, &ctx.conv, "hello").await.unwrap();
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report("SPAM")).await.unwrap();
    let report = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0);
    assert_eq!(code(decide_on_message_report(&ctx.p, &ctx.admin, &report.id, MessageDecision::BanUser, None, Some("f")).await), ErrorCode::FORBIDDEN);
    assert_eq!(list_message_reports(&ctx.p, ReportView::Open).await.unwrap().len(), 1, "rolled back");
    assert!(ctx.journal().await.is_empty(), "the ACTION_MESSAGE_REPORT entry is rolled back too");
}

/// "resolve" settles only this report (ACTIONED, resolver and time recorded), journals ACTION_MESSAGE_REPORT with the
/// label "reporter → reported" and leaves the account alone.
#[tokio::test]
async fn resolve_settles_only_this_report_and_leaves_the_account_alone() {
    let ctx = setup().await;
    ctx.send(&ctx.fan, &ctx.conv, "a").await.unwrap();
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report("SPAM")).await.unwrap();
    let (pat, conv2) = ctx.second_creator("pat").await;
    ctx.send(&ctx.fan, &conv2, "b").await.unwrap();
    report_in_conversation(&ctx.p, &pat, &conv2, &report("SPAM")).await.unwrap();
    let report = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0);
    decide_on_message_report(&ctx.p, &ctx.admin, &report.id, MessageDecision::Resolve, Some("  warned  "), Some("f")).await.unwrap();

    let (status, by, at): (String, Option<String>, Option<chrono::NaiveDateTime>) =
        sqlx::query_as(r#"SELECT "status"::text, "resolvedById", "resolvedAt" FROM "MessageReport" WHERE "id" = $1"#).bind(&report.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((status.as_str(), by.as_deref(), at), ("ACTIONED", Some(ctx.admin.as_str()), Some(ctx.p.now())));
    assert_eq!(list_message_reports(&ctx.p, ReportView::Open).await.unwrap().len(), 1);
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "User" WHERE "bannedAt" IS NOT NULL"#).await, 0);
    assert_eq!(ctx.journal().await, vec![("ACTION_MESSAGE_REPORT".to_string(), "admin".to_string(), "lea → fan".to_string(), Some("warned".to_string()))]);
}

/// A ban from a report revokes the reported member's sessions and journals BAN_USER with the note.
#[tokio::test]
async fn a_ban_from_a_report_revokes_sessions_and_journals_the_ban() {
    let ctx = setup().await;
    ctx.session_for(&ctx.fan).await;
    ctx.send(&ctx.fan, &ctx.conv, "hello").await.unwrap();
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report("THREAT")).await.unwrap();
    let report = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0);
    decide_on_message_report(&ctx.p, &ctx.admin, &report.id, MessageDecision::BanUser, Some("threats"), Some("f")).await.unwrap();
    assert_eq!(ctx.count(&format!(r#"SELECT count(*) FROM "Session" WHERE "userId" = '{}'"#, ctx.fan)).await, 0);
    let journal = ctx.journal().await;
    assert!(journal.contains(&("BAN_USER".to_string(), "admin".to_string(), "fan".to_string(), Some("threats".to_string()))));
    assert!(journal.contains(&("ACTION_MESSAGE_REPORT".to_string(), "admin".to_string(), "lea → fan".to_string(), Some("threats".to_string()))));
}

/// Unknown report: NOT_FOUND for the context and for a decision; an already handled one: "This report was already handled.".
#[tokio::test]
async fn unknown_or_handled_reports() {
    let ctx = setup().await;
    assert_eq!(code(get_report_context(&ctx.p, &ctx.admin, "nope").await), ErrorCode::NOT_FOUND);
    assert_eq!(code(decide_on_message_report(&ctx.p, &ctx.admin, "nope", MessageDecision::Dismiss, None, Some("f")).await), ErrorCode::NOT_FOUND);
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report("SPAM")).await.unwrap();
    let id = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0).id;
    decide_on_message_report(&ctx.p, &ctx.admin, &id, MessageDecision::Resolve, None, Some("f")).await.unwrap();
    assert_eq!(message(decide_on_message_report(&ctx.p, &ctx.admin, &id, MessageDecision::BanUser, None, Some("f")).await), "This report was already handled.");
}

/// With many messages, the context is 5 before the reported one, it and 5 after; replies of the reporter are marked
/// "reporter".
#[tokio::test]
async fn the_context_is_five_before_and_five_after() {
    let ctx = setup().await;
    let mut ids = Vec::new();
    for i in 1..=14 {
        let sender = if i % 2 == 0 { &ctx.creator } else { &ctx.fan };
        ids.push(ctx.send(sender, &ctx.conv, &format!("m{i}")).await.unwrap().id);
    }
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report_message(&ids[6], "SPAM")).await.unwrap(); // m7, by the fan
    let id = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0).id;
    let c = get_report_context(&ctx.p, &ctx.admin, &id).await.unwrap();
    assert_eq!(c.messages.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), (2..=12).map(|i| format!("m{i}")).collect::<Vec<_>>());
    assert_eq!(c.messages[0].from, "reporter");
    assert_eq!(c.messages[1].from, "reported");
    assert_eq!(c.messages.iter().filter(|m| m.flagged).count(), 1);
}

/// A conversation-level report (or one whose message is gone) shows the latest 15 messages, none flagged.
#[tokio::test]
async fn a_conversation_report_shows_the_latest_15_messages() {
    let ctx = setup().await;
    for i in 1..=18 {
        ctx.send(&ctx.fan, &ctx.conv, &format!("m{i}")).await.unwrap();
        if i == 10 {
            ctx.p.clock.advance(chrono::Duration::seconds(60));
        }
    }
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report("SPAM")).await.unwrap();
    let id = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0).id;
    let c = get_report_context(&ctx.p, &ctx.admin, &id).await.unwrap();
    assert_eq!(c.messages.iter().map(|m| m.body.as_str()).collect::<Vec<_>>(), (4..=18).map(|i| format!("m{i}")).collect::<Vec<_>>());
    assert!(c.messages.iter().all(|m| !m.flagged));
    assert!(c.messages[0].created_at.ends_with(".000Z"));
}

/// Each opening of a context is journaled again.
#[tokio::test]
async fn every_access_to_a_context_is_journaled() {
    let ctx = setup().await;
    report_in_conversation(&ctx.p, &ctx.creator, &ctx.conv, &report("SPAM")).await.unwrap();
    let id = list_message_reports(&ctx.p, ReportView::Open).await.unwrap().remove(0).id;
    get_report_context(&ctx.p, &ctx.admin, &id).await.unwrap();
    get_report_context(&ctx.p, &ctx.admin, &id).await.unwrap();
    let journal = ctx.journal().await;
    assert_eq!(journal.len(), 2);
    assert!(journal.iter().all(|j| j == &("VIEW_CONVERSATION".to_string(), "admin".to_string(), "lea ↔ fan".to_string(), None)));
}
