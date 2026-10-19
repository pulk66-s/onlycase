//! # Feature: private conversations between a member and a creator
//!
//! A member writes to a creator from their page; there is a single thread per (member, creator) pair, created on the
//! first contact and listed in the inbox once it has a message. Both sides read and answer in it, with unread counts
//! (opening a thread marks the other side's messages as read). Threads are private: anyone else gets NOT_FOUND, the
//! same answer as for a thread that does not exist. Messages are trimmed, 1 to 2 000 characters (JavaScript length),
//! at most 20 per minute per member. A creator who switched creator mode off can no longer be written to, but can
//! still answer the existing threads.
//!
//! ## What is tested
//! `open_conversation`, `send_message`, `list_conversations`, `unread_count`, `get_conversation`
//! (src/messages.rs).
//!
//! ## How
//! The two tests of `src/server/messages.test.ts` are ported as they are, then each rule gets its own test. The clock is
//! frozen and moved one second before each message (`Ctx::send`); large volumes (101 threads, 105 messages) are
//! inserted in SQL. Results are compared field by field with the JSON the front end receives.

mod common;

use common::{code, member, message, make_creator, setup};
use messaging::messages::{get_conversation, list_conversations, open_conversation, unread_count, With};
use platform::ErrorCode;

/// Port of "lets a user write to a creator, who answers in the same thread, with unread counts".
#[tokio::test]
async fn a_member_writes_to_a_creator_who_answers_in_the_same_thread_with_unread_counts() {
    let ctx = setup().await;
    let p = &ctx.p;
    let id = open_conversation(p, &ctx.fan, "LEA_X").await.unwrap().id;
    assert_eq!(id, ctx.conv);
    assert_eq!(open_conversation(p, &ctx.fan, "lea_x").await.unwrap().id, id, "one thread per pair");
    assert!(list_conversations(p, &ctx.fan).await.unwrap().is_empty(), "empty threads are not listed");

    ctx.send(&ctx.fan, &id, "  Hello!  ").await.unwrap();
    assert_eq!(unread_count(p, &ctx.creator).await.unwrap(), 1);
    assert_eq!(unread_count(p, &ctx.fan).await.unwrap(), 0);
    let inbox = list_conversations(p, &ctx.creator).await.unwrap();
    assert_eq!(inbox[0].with, With { name: "fan".into(), handle: None });
    assert_eq!((inbox[0].unread, inbox[0].last.body.as_str(), inbox[0].last.mine), (1, "Hello!", false));

    let as_creator = get_conversation(p, &ctx.creator, &id).await.unwrap();
    assert_eq!(as_creator.messages.iter().map(|m| (m.body.as_str(), m.mine)).collect::<Vec<_>>(), vec![("Hello!", false)]);
    assert_eq!(unread_count(p, &ctx.creator).await.unwrap(), 0, "opening marks as read");

    ctx.send(&ctx.creator, &id, "Hi fan").await.unwrap();
    assert_eq!(unread_count(p, &ctx.fan).await.unwrap(), 1);
    let as_fan = get_conversation(p, &ctx.fan, &id).await.unwrap();
    assert_eq!(as_fan.with, With { name: "Lea".into(), handle: Some("lea_x".into()) });
    assert_eq!(as_fan.messages.iter().map(|m| (m.body.as_str(), m.mine)).collect::<Vec<_>>(), vec![("Hello!", true), ("Hi fan", false)]);
    let inbox = list_conversations(p, &ctx.fan).await.unwrap();
    assert_eq!((inbox[0].with.handle.as_deref(), inbox[0].unread), (Some("lea_x"), 0));
}

/// Port of "keeps threads private, validates input and refuses self-messaging or inactive creators".
#[tokio::test]
async fn threads_are_private_input_is_validated_and_self_messaging_or_unknown_creators_are_refused() {
    let ctx = setup().await;
    let p = &ctx.p;
    assert_eq!(code(get_conversation(p, &ctx.other, &ctx.conv).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(ctx.send(&ctx.other, &ctx.conv, "intrus").await), ErrorCode::NOT_FOUND);
    assert_eq!(code(ctx.send(&ctx.fan, &ctx.conv, "   ").await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(ctx.send(&ctx.fan, &ctx.conv, &"x".repeat(2001)).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(open_conversation(p, &ctx.creator, "lea_x").await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(open_conversation(p, &ctx.fan, "nobody").await), ErrorCode::NOT_FOUND);
}

/// Each refusal carries the message of the TS: empty, too long (with the 2 000 limit filled in), self-messaging.
#[tokio::test]
async fn refusals_carry_the_messages_of_the_node_service() {
    let ctx = setup().await;
    assert_eq!(message(ctx.send(&ctx.fan, &ctx.conv, " \n ").await), "Message is empty.");
    assert_eq!(message(ctx.send(&ctx.fan, &ctx.conv, &"x".repeat(2001)).await), "Message is too long (2000 characters max).");
    assert_eq!(message(open_conversation(&ctx.p, &ctx.creator, "LEA_X").await), "You cannot message yourself.");
    assert_eq!(message(get_conversation(&ctx.p, "ghost", &ctx.conv).await), "NOT_FOUND");
}

/// The length is the trimmed text's, counted like JavaScript (an emoji counts 2): 2 000 passes, 2 001 does not.
#[tokio::test]
async fn the_length_limit_applies_to_the_trimmed_text_in_javascript_units() {
    let ctx = setup().await;
    assert_eq!(ctx.send(&ctx.fan, &ctx.conv, &format!("  {}  ", "x".repeat(2000))).await.unwrap().body.len(), 2000);
    assert!(ctx.send(&ctx.fan, &ctx.conv, &"😀".repeat(1000)).await.is_ok());
    assert_eq!(code(ctx.send(&ctx.fan, &ctx.conv, &format!("{}x", "😀".repeat(1000))).await), ErrorCode::INVALID_INPUT);
}

/// The returned message is the stored one: trimmed body, `mine: true`, its creation time.
#[tokio::test]
async fn sending_returns_the_stored_message() {
    let ctx = setup().await;
    let m = ctx.send(&ctx.fan, &ctx.conv, "\t hi \n").await.unwrap();
    assert_eq!((m.body.as_str(), m.mine, m.created_at.as_str()), ("hi", true, "2026-10-18T12:00:01.000Z"));
    let stored: (String, String) = sqlx::query_as(r#"SELECT "body", "senderId" FROM "Message" WHERE "id" = $1"#).bind(&m.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(stored, ("hi".to_string(), ctx.fan.clone()));
}

/// A creator who switched creator mode off can't be opened nor written to (NOT_FOUND), but can still answer.
#[tokio::test]
async fn an_inactive_creator_cant_be_written_to_but_can_still_answer() {
    let ctx = setup().await;
    ctx.send(&ctx.fan, &ctx.conv, "hello").await.unwrap();
    ctx.exec(r#"UPDATE "Creator" SET "active" = false"#).await;
    assert_eq!(code(open_conversation(&ctx.p, &ctx.fan, "lea_x").await), ErrorCode::NOT_FOUND);
    assert_eq!(code(ctx.send(&ctx.fan, &ctx.conv, "still there?").await), ErrorCode::NOT_FOUND);
    assert!(ctx.send(&ctx.creator, &ctx.conv, "yes, old thread").await.is_ok());
}

/// 20 messages per minute per member: the 21st is RATE_LIMITED, and once the minute is over it goes through.
#[tokio::test]
async fn sending_is_limited_to_20_messages_per_minute() {
    let ctx = setup().await;
    for i in 0..20 {
        ctx.send(&ctx.fan, &ctx.conv, &format!("m{i}")).await.unwrap();
    }
    assert_eq!(code(ctx.send(&ctx.fan, &ctx.conv, "one more").await), ErrorCode::RATE_LIMITED);
    assert!(ctx.send(&ctx.creator, &ctx.conv, "the other side has its own limit").await.is_ok());
    ctx.p.clock.advance(chrono::Duration::seconds(60));
    assert!(ctx.send(&ctx.fan, &ctx.conv, "later").await.is_ok());
}

/// A refused message (blocked, empty, not mine…) is not counted by the rate limit, which comes last.
#[tokio::test]
async fn refused_messages_do_not_use_the_rate_limit() {
    let ctx = setup().await;
    for _ in 0..25 {
        let _ = ctx.send(&ctx.fan, &ctx.conv, "   ").await;
    }
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "RateLimitHit""#).await, 0);
}

/// Sending moves the thread up (lastMessageAt) and marks it read for the sender: their own messages are never unread.
#[tokio::test]
async fn sending_updates_the_thread_and_the_senders_read_time() {
    let ctx = setup().await;
    ctx.send(&ctx.creator, &ctx.conv, "welcome").await.unwrap();
    assert_eq!(unread_count(&ctx.p, &ctx.fan).await.unwrap(), 1);
    ctx.send(&ctx.fan, &ctx.conv, "thanks").await.unwrap();
    assert_eq!(unread_count(&ctx.p, &ctx.fan).await.unwrap(), 0, "answering reads the thread");
    let (last, user_read): (chrono::NaiveDateTime, chrono::NaiveDateTime) =
        sqlx::query_as(r#"SELECT "lastMessageAt", "userReadAt" FROM "Conversation" WHERE "id" = $1"#).bind(&ctx.conv).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(last, common::start() + chrono::Duration::seconds(2));
    assert_eq!(user_read, last);
}

/// The inbox lists the most recently active thread first, with its latest message cut at 140 characters.
#[tokio::test]
async fn the_inbox_is_ordered_by_activity_and_cuts_the_last_message() {
    let ctx = setup().await;
    let (_, conv2) = ctx.second_creator("pat").await;
    ctx.send(&ctx.fan, &ctx.conv, "first").await.unwrap();
    ctx.send(&ctx.fan, &conv2, &"é".repeat(200)).await.unwrap();
    let inbox = list_conversations(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!(inbox.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), vec![conv2.as_str(), ctx.conv.as_str()]);
    assert_eq!(inbox[0].last.body, "é".repeat(140));
    assert_eq!((inbox[0].last.mine, inbox[0].last.created_at.as_str()), (true, "2026-10-18T12:00:02.000Z"));
    ctx.send(&ctx.fan, &ctx.conv, "again").await.unwrap();
    assert_eq!(list_conversations(&ctx.p, &ctx.fan).await.unwrap()[0].id, ctx.conv);
}

/// The inbox shows at most 100 threads.
#[tokio::test]
async fn the_inbox_shows_at_most_100_threads() {
    let ctx = setup().await;
    ctx.exec(&format!(
        r#"WITH u AS (INSERT INTO "User" ("id", "email", "username") SELECT 'u' || i, 'u' || i || '@t.local', 'u' || i FROM generate_series(1, 101) i RETURNING "id"),
                c AS (INSERT INTO "Creator" ("id", "userId", "handle", "displayName") SELECT 'c' || "id", "id", 'h' || "id", 'C' FROM u RETURNING "id"),
                v AS (INSERT INTO "Conversation" ("id", "userId", "creatorId") SELECT 'v' || "id", '{fan}', "id" FROM c RETURNING "id")
           INSERT INTO "Message" ("id", "conversationId", "senderId", "body") SELECT 'm' || "id", "id", '{fan}', 'hi' FROM v"#,
        fan = ctx.fan
    ))
    .await;
    assert_eq!(list_conversations(&ctx.p, &ctx.fan).await.unwrap().len(), 100);
}

/// Unread messages add up over every thread, and each thread counts only the other side's messages after my read time.
#[tokio::test]
async fn unread_counts_add_up_over_threads() {
    let ctx = setup().await;
    let (pat, conv2) = ctx.second_creator("pat").await;
    ctx.send(&ctx.creator, &ctx.conv, "a").await.unwrap();
    ctx.send(&ctx.creator, &ctx.conv, "b").await.unwrap();
    ctx.send(&pat, &conv2, "c").await.unwrap();
    assert_eq!(unread_count(&ctx.p, &ctx.fan).await.unwrap(), 3);
    let inbox = list_conversations(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!(inbox.iter().map(|c| c.unread).collect::<Vec<_>>(), vec![1, 2]);
    get_conversation(&ctx.p, &ctx.fan, &ctx.conv).await.unwrap();
    assert_eq!(unread_count(&ctx.p, &ctx.fan).await.unwrap(), 1);
    assert_eq!(unread_count(&ctx.p, &ctx.other).await.unwrap(), 0);
}

/// A thread shows its latest 100 messages, oldest first.
#[tokio::test]
async fn a_thread_shows_its_latest_100_messages_oldest_first() {
    let ctx = setup().await;
    ctx.exec(&format!(
        r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body", "createdAt")
           SELECT 'm' || i, '{}', '{}', 'm' || i, TIMESTAMP '2026-10-18 13:00:00' + i * INTERVAL '1 second' FROM generate_series(1, 105) i"#,
        ctx.conv, ctx.fan
    ))
    .await;
    let thread = get_conversation(&ctx.p, &ctx.creator, &ctx.conv).await.unwrap();
    assert_eq!(thread.messages.len(), 100);
    assert_eq!((thread.messages[0].body.as_str(), thread.messages[99].body.as_str()), ("m6", "m105"));
    assert!(thread.messages.iter().all(|m| !m.mine && !m.reported));
    assert_eq!(thread.blocked, None);
}

/// Opening a thread sets my side's read time to now, never the other side's.
#[tokio::test]
async fn opening_a_thread_only_marks_my_side_as_read() {
    let ctx = setup().await;
    ctx.send(&ctx.fan, &ctx.conv, "a").await.unwrap();
    ctx.send(&ctx.creator, &ctx.conv, "b").await.unwrap();
    ctx.p.clock.advance(chrono::Duration::seconds(10));
    get_conversation(&ctx.p, &ctx.creator, &ctx.conv).await.unwrap();
    let (user_read, creator_read): (chrono::NaiveDateTime, chrono::NaiveDateTime) =
        sqlx::query_as(r#"SELECT "userReadAt", "creatorReadAt" FROM "Conversation" WHERE "id" = $1"#).bind(&ctx.conv).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(creator_read, common::start() + chrono::Duration::seconds(12));
    assert_eq!(user_read, common::start() + chrono::Duration::seconds(1));
    assert_eq!(unread_count(&ctx.p, &ctx.fan).await.unwrap(), 1);
}

/// The handle is matched in lower case; a creator profile of another member is a different thread.
#[tokio::test]
async fn handles_are_matched_in_lower_case_and_threads_are_per_pair() {
    let ctx = setup().await;
    let other_conv = open_conversation(&ctx.p, &ctx.other, "Lea_X").await.unwrap().id;
    assert_ne!(other_conv, ctx.conv);
    let pat = member(ctx.pool(), "pat").await;
    make_creator(ctx.pool(), &pat, "pat_x", "Pat").await;
    assert_ne!(open_conversation(&ctx.p, &ctx.fan, "pat_x").await.unwrap().id, ctx.conv);
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "Conversation""#).await, 3);
}
