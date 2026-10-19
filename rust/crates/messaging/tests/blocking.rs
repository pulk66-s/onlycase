//! # Feature: blocking the other person of a conversation
//!
//! Either side can block the other: nobody can send in the conversation any more, in either direction, and the refusal
//! is the same message whoever blocked ("Messaging is unavailable in this conversation."), so the blocked person is
//! not told. The thread shows `blocked: "me"` to the one who blocked and `"locked"` to the other. Only the one who
//! blocked can lift it. Only participants can block.
//!
//! ## What is tested
//! `set_blocked`, `block_user`, `unblock_user`, `block_state_for`, `is_blocked_between` (src/messages.rs,
//! src/message_safety.rs).
//!
//! ## How
//! The two tests of the "blocking" block of `src/server/message-safety.test.ts`, then the remaining branches.

mod common;

use common::{code, message, setup};
use messaging::message_safety::{block_state_for, block_user, is_blocked_between, unblock_user};
use messaging::messages::{get_conversation, set_blocked};
use platform::ErrorCode;

/// Port of "stops messages in both directions without telling the blocked person, and can be undone".
#[tokio::test]
async fn blocking_stops_messages_both_ways_without_telling_and_can_be_undone() {
    let ctx = setup().await;
    let p = &ctx.p;
    ctx.send(&ctx.fan, &ctx.conv, "hello").await.unwrap();
    assert_eq!(set_blocked(p, &ctx.creator, &ctx.conv, true).await.unwrap().blocked, Some("me"));

    assert_eq!(get_conversation(p, &ctx.creator, &ctx.conv).await.unwrap().blocked, Some("me"));
    assert_eq!(get_conversation(p, &ctx.fan, &ctx.conv).await.unwrap().blocked, Some("locked"), "does not reveal who blocked");
    assert_eq!(code(ctx.send(&ctx.fan, &ctx.conv, "please").await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(ctx.send(&ctx.creator, &ctx.conv, "no").await), ErrorCode::INVALID_INPUT);

    set_blocked(p, &ctx.fan, &ctx.conv, false).await.unwrap(); // the blocked person cannot lift it
    assert_eq!(get_conversation(p, &ctx.creator, &ctx.conv).await.unwrap().blocked, Some("me"));

    set_blocked(p, &ctx.creator, &ctx.conv, false).await.unwrap();
    assert_eq!(get_conversation(p, &ctx.fan, &ctx.conv).await.unwrap().blocked, None);
    ctx.send(&ctx.fan, &ctx.conv, "thanks").await.unwrap();
}

/// Port of "only participants can block".
#[tokio::test]
async fn only_participants_can_block() {
    let ctx = setup().await;
    assert_eq!(code(set_blocked(&ctx.p, &ctx.other, &ctx.conv, true).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(set_blocked(&ctx.p, &ctx.other, &ctx.conv, false).await), ErrorCode::NOT_FOUND);
}

/// The refusal is the same whoever blocked.
#[tokio::test]
async fn the_refusal_is_the_same_whoever_blocked() {
    let ctx = setup().await;
    set_blocked(&ctx.p, &ctx.fan, &ctx.conv, true).await.unwrap();
    let expected = "Messaging is unavailable in this conversation.";
    assert_eq!(message(ctx.send(&ctx.fan, &ctx.conv, "a").await), expected);
    assert_eq!(message(ctx.send(&ctx.creator, &ctx.conv, "b").await), expected);
}

/// When both blocked each other, each sees "me"; lifting one block leaves the other in place.
#[tokio::test]
async fn mutual_blocks_are_independent() {
    let ctx = setup().await;
    set_blocked(&ctx.p, &ctx.fan, &ctx.conv, true).await.unwrap();
    assert_eq!(set_blocked(&ctx.p, &ctx.creator, &ctx.conv, true).await.unwrap().blocked, Some("me"));
    assert_eq!(set_blocked(&ctx.p, &ctx.fan, &ctx.conv, false).await.unwrap().blocked, Some("locked"));
    assert!(is_blocked_between(&ctx.p, &ctx.fan, &ctx.creator).await.unwrap());
}

/// Blocking twice keeps a single block; unblocking without a block does nothing.
#[tokio::test]
async fn blocking_is_idempotent_and_unblocking_without_a_block_is_harmless() {
    let ctx = setup().await;
    set_blocked(&ctx.p, &ctx.fan, &ctx.conv, true).await.unwrap();
    set_blocked(&ctx.p, &ctx.fan, &ctx.conv, true).await.unwrap();
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "UserBlock""#).await, 1);
    unblock_user(&ctx.p, &ctx.other, &ctx.fan).await.unwrap();
    assert_eq!(set_blocked(&ctx.p, &ctx.creator, &ctx.conv, false).await.unwrap().blocked, Some("locked"));
}

/// Nobody can block themselves ("You cannot block yourself.").
#[tokio::test]
async fn nobody_can_block_themselves() {
    let ctx = setup().await;
    assert_eq!(message(block_user(&ctx.p, &ctx.fan, &ctx.fan).await), "You cannot block yourself.");
    assert_eq!(block_state_for(&ctx.p, &ctx.fan, &ctx.other).await.unwrap(), None);
}
