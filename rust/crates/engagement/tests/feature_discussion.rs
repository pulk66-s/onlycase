//! # Feature: votes, comment threads and follower emails on the feature board
//!
//! Members vote a request up or down (not their own), and can take the vote back; the board shows the score, the
//! viewer's vote, the number of comments and whether the viewer follows the request. They discuss it in threads
//! (replies carry their parent's id); a removed comment stays as an empty placeholder and isn't counted. The author,
//! the commenters and the up-voters follow the request (an unfollow is remembered, a new up-vote doesn't undo it) and
//! are emailed for each new comment (at most one an hour per request, claimed in the database before sending) and for
//! each new status or answer (always, without using up the comment slot), except the member who acted, deleted and
//! suspended accounts.
//!
//! ## What is tested
//! `feature_requests::{vote_feature_request, follow_feature_request, list_feature_comments, add_feature_comment,
//! delete_feature_comment, notify_followers}` and the new fields of `list_feature_requests` (src/feature_requests.rs).
//! Port of the `describe("votes")`, `describe("comments")` and `describe("follower emails")` tests of
//! `src/server/feature-requests.test.ts` (the account-erasure case is in identity's `account_deletion.rs`), plus the
//! branches the TS tests don't reach.
//!
//! ## How
//! Emails captured in memory; the notifications run in the background, so the tests wait for them like the TS
//! `flush()`. The real templates are used (the TS test mocks them), so the subjects are the English ones. The clock is
//! frozen and advanced between comments so the thread order never depends on two inserts landing in the same
//! millisecond.

mod common;

use std::time::Duration;

use common::{code, setup, user, Ctx};
use engagement::feature_requests::*;
use platform::ErrorCode;

/// `flush()`: waits until at least `n` emails were captured, then a little longer so that an extra one would show.
async fn flush(ctx: &Ctx, n: usize) -> Vec<platform::mail_transport::OutgoingMail> {
    for _ in 0..100 {
        if ctx.p.mailer.sent().len() >= n {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::time::sleep(Duration::from_millis(150)).await;
    ctx.p.mailer.sent()
}

/// (to, subject) of the captured emails, sorted.
async fn to_and_subject(ctx: &Ctx, n: usize) -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = flush(ctx, n).await.into_iter().map(|m| (m.to, m.subject)).collect();
    v.sort();
    v
}

struct Board {
    ctx: Ctx,
    admin: String,
    member: String,
    other: String,
}

/// An admin, Jeanne (who suggests) and Paul, like the TS `beforeEach`; the clock frozen.
async fn board() -> Board {
    let ctx = setup().await;
    ctx.at(common::iso("2026-11-13T10:00:00Z"));
    let admin = ctx.admin("admin@test.local", "admin").await;
    let member = ctx.member("jeanne@test.local", "jeanne", false).await;
    let other = ctx.member("paul@test.local", "paul", false).await;
    Board { ctx, admin, member, other }
}

impl Board {
    /// Jeanne's "Dark mode" request; the admins' email is waited for and cleared.
    async fn request(&self) -> String {
        let id = create_feature_request(&self.ctx.p, &self.member, "Dark mode", "Please add a dark theme.", vec![]).await.unwrap().id;
        flush(&self.ctx, 1).await;
        self.ctx.p.mailer.clear();
        id
    }

    async fn comment(&self, by: &str, id: &str, body: &str, parent: Option<&str>) -> FeatureCommentView {
        self.ctx.p.clock.advance(chrono::Duration::seconds(1));
        add_feature_comment(&self.ctx.p, by, id, body, parent).await.unwrap()
    }

    async fn first(&self, viewer: &str) -> FeatureRequestView {
        list_feature_requests(&self.ctx.p, &user(&self.ctx, viewer).await).await.unwrap().remove(0)
    }

    async fn thread(&self, viewer: &str, id: &str) -> Vec<(String, bool, Option<String>)> {
        list_feature_comments(&self.ctx.p, &user(&self.ctx, viewer).await, id).await.unwrap().into_iter().map(|c| (c.body, c.deleted, c.author)).collect()
    }
}

/* ---------- votes ---------- */

/// Votes up or down, changes or takes the vote back; the board shows the score and the viewer's vote.
#[tokio::test]
async fn votes_up_or_down_changes_or_takes_the_vote_back() {
    let b = board().await;
    let id = b.request().await;
    let third = b.ctx.member("lea@test.local", "lea", false).await;
    let p = &b.ctx.p;
    assert_eq!(vote_feature_request(p, &b.other, &id, 1).await.unwrap(), VoteResult { score: 1, my_vote: 1 });
    assert_eq!(vote_feature_request(p, &third, &id, -1).await.unwrap(), VoteResult { score: 0, my_vote: -1 });
    assert_eq!(vote_feature_request(p, &third, &id, 1).await.unwrap(), VoteResult { score: 2, my_vote: 1 });
    let seen = b.first(&b.other).await;
    assert_eq!((seen.score, seen.my_vote, seen.comments), (2, 1, 0));
    assert_eq!(vote_feature_request(p, &b.other, &id, 0).await.unwrap(), VoteResult { score: 1, my_vote: 0 });
    let seen = b.first(&b.other).await;
    assert_eq!((seen.score, seen.my_vote), (1, 0));
    let seen = b.first(&b.member).await;
    assert_eq!((seen.score, seen.my_vote), (1, 0));
}

/// A vote on one's own request is refused (with its message), so is one on an unknown request; nothing is stored.
#[tokio::test]
async fn refuses_a_vote_on_ones_own_request_or_on_an_unknown_one() {
    let b = board().await;
    let id = b.request().await;
    let err = vote_feature_request(&b.ctx.p, &b.member, &id, 1).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::FORBIDDEN), "You can't vote on your own request.".to_string()));
    assert_eq!(code(vote_feature_request(&b.ctx.p, &b.other, "nope", 1).await), ErrorCode::NOT_FOUND);
    assert_eq!(b.ctx.count("FeatureVote", "").await, 0);
}

/// An up-vote follows the request, a down-vote doesn't, and voting again doesn't undo an unfollow; following an unknown
/// request is not found.
#[tokio::test]
async fn an_up_vote_follows_a_down_vote_doesnt_and_an_unfollow_is_remembered() {
    let b = board().await;
    let id = b.request().await;
    let p = &b.ctx.p;
    assert!(b.first(&b.member).await.following, "the author follows their request");
    vote_feature_request(p, &b.other, &id, -1).await.unwrap();
    assert!(!b.first(&b.other).await.following);
    vote_feature_request(p, &b.other, &id, 1).await.unwrap();
    assert!(b.first(&b.other).await.following);
    assert_eq!(follow_feature_request(p, &b.other, &id, false).await.unwrap(), FollowResult { following: false });
    vote_feature_request(p, &b.other, &id, 0).await.unwrap();
    vote_feature_request(p, &b.other, &id, 1).await.unwrap();
    assert!(!b.first(&b.other).await.following);
    assert_eq!(code(follow_feature_request(p, &b.other, "nope", true).await), ErrorCode::NOT_FOUND);
    // Following by hand, without having voted or commented.
    let third = b.ctx.member("lea@test.local", "lea", false).await;
    assert_eq!(follow_feature_request(p, &third, &id, true).await.unwrap(), FollowResult { following: true });
    assert!(b.first(&third).await.following);
}

/* ---------- comments ---------- */

/// Builds a thread with replies; a removed comment stays as a placeholder and isn't counted; it can't be answered or
/// removed again.
#[tokio::test]
async fn builds_a_thread_with_replies_and_keeps_removed_comments_as_placeholders() {
    let b = board().await;
    let id = b.request().await;
    let top = b.comment(&b.other, &id, "  Yes please!  ", None).await;
    assert_eq!((top.body.as_str(), top.parent_id.as_deref(), top.author.as_deref(), top.mine, top.team, top.deleted), ("Yes please!", None, Some("paul"), true, false, false));
    let reply = b.comment(&b.admin, &id, "On it.", Some(&top.id)).await;
    assert_eq!((reply.parent_id.as_deref(), reply.author.as_deref(), reply.team), (Some(top.id.as_str()), Some("admin"), true));
    assert_eq!(b.first(&b.member).await.comments, 2);

    delete_feature_comment(&b.ctx.p, &user(&b.ctx, &b.other).await, &top.id).await.unwrap();
    assert_eq!(b.thread(&b.member, &id).await, vec![(String::new(), true, None), ("On it.".into(), false, Some("admin".into()))]);
    assert_eq!(b.first(&b.member).await.comments, 1);
    assert_eq!(code(add_feature_comment(&b.ctx.p, &b.member, &id, "late", Some(&top.id)).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(delete_feature_comment(&b.ctx.p, &user(&b.ctx, &b.other).await, &top.id).await), ErrorCode::NOT_FOUND);
}

/// The viewer's own comments are `mine`; a removed one is neither `mine` nor `team`; an erased author has no name; the
/// dates are ISO; an empty `parentId` is a top-level comment.
#[tokio::test]
async fn the_thread_as_each_viewer_sees_it() {
    let b = board().await;
    let id = b.request().await;
    let a = b.comment(&b.other, &id, "first", Some("")).await;
    assert_eq!(a.parent_id, None);
    assert_eq!(a.created_at, "2026-11-13T10:00:01.000Z");
    let gone = b.comment(&b.admin, &id, "oops", None).await;
    delete_feature_comment(&b.ctx.p, &user(&b.ctx, &b.admin).await, &gone.id).await.unwrap();
    let seen = list_feature_comments(&b.ctx.p, &user(&b.ctx, &b.other).await, &id).await.unwrap();
    assert_eq!(seen.iter().map(|c| (c.mine, c.team)).collect::<Vec<_>>(), vec![(true, false), (false, false)]);
    let seen = list_feature_comments(&b.ctx.p, &user(&b.ctx, &b.member).await, &id).await.unwrap();
    assert!(!seen[0].mine);
    b.ctx.exec(&format!(r#"UPDATE "User" SET "deletedAt" = now() WHERE "id" = '{}'"#, b.other)).await;
    assert_eq!(b.thread(&b.member, &id).await[0], ("first".into(), false, None));
}

/// Checks the text (blank, over 2 000 characters), the request and the parent (from another request).
#[tokio::test]
async fn checks_the_text_the_request_and_the_parent() {
    let b = board().await;
    let id = b.request().await;
    let elsewhere = create_feature_request(&b.ctx.p, &b.member, "Sound", "Please add a dark theme.", vec![]).await.unwrap().id;
    let c = b.comment(&b.other, &elsewhere, "hi", None).await;
    let p = &b.ctx.p;
    let err = add_feature_comment(p, &b.other, &id, "   ", None).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), "Write a comment.".to_string()));
    let err = add_feature_comment(p, &b.other, &id, &"x".repeat(2001), None).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), "At most 2000 characters.".to_string()));
    assert!(add_feature_comment(p, &b.other, &id, &format!("  {}  ", "x".repeat(2000)), None).await.is_ok(), "trimmed before counting");
    assert_eq!(code(add_feature_comment(p, &b.other, "nope", "hi", None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(add_feature_comment(p, &b.other, &id, "hi", Some(&c.id)).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(add_feature_comment(p, &b.other, &id, "hi", Some("nope")).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(list_feature_comments(p, &user(&b.ctx, &b.other).await, "nope").await), ErrorCode::NOT_FOUND);
}

/// Only its author or a moderator removes a comment (the text is emptied in the database); an unknown one is not found.
#[tokio::test]
async fn only_its_author_or_a_moderator_removes_a_comment() {
    let b = board().await;
    let id = b.request().await;
    let c = b.comment(&b.other, &id, "spam", None).await;
    assert_eq!(code(delete_feature_comment(&b.ctx.p, &user(&b.ctx, &b.member).await, &c.id).await), ErrorCode::FORBIDDEN);
    delete_feature_comment(&b.ctx.p, &user(&b.ctx, &b.admin).await, &c.id).await.unwrap();
    let body: String = b.ctx.scalar(&format!(r#"SELECT "body" FROM "FeatureComment" WHERE "id" = '{}'"#, c.id)).await;
    assert_eq!(body, "");
    assert_eq!(code(delete_feature_comment(&b.ctx.p, &user(&b.ctx, &b.admin).await, "nope").await), ErrorCode::NOT_FOUND);
}

/// Commenting follows the request again, even after an unfollow.
#[tokio::test]
async fn commenting_follows_the_request_again() {
    let b = board().await;
    let id = b.request().await;
    follow_feature_request(&b.ctx.p, &b.other, &id, false).await.unwrap();
    b.comment(&b.other, &id, "Still interested", None).await;
    assert!(b.first(&b.other).await.following);
}

/* ---------- follower emails ---------- */

/// A comment emails every follower but its writer, at most once an hour per request.
#[tokio::test]
async fn a_comment_emails_every_follower_but_its_writer_at_most_once_an_hour() {
    let b = board().await;
    let id = b.request().await;
    let third = b.ctx.member("lea@test.local", "lea", false).await;
    vote_feature_request(&b.ctx.p, &third, &id, 1).await.unwrap();
    flush(&b.ctx, 0).await;
    b.ctx.p.mailer.clear();

    let first = b.comment(&b.other, &id, "Great idea", None).await;
    let mails = flush(&b.ctx, 2).await;
    let mut got: Vec<(String, String)> = mails.iter().map(|m| (m.to.clone(), m.subject.clone())).collect();
    got.sort();
    assert_eq!(got, vec![("jeanne@test.local".into(), "New comment on “Dark mode”".into()), ("lea@test.local".into(), "New comment on “Dark mode”".into())]);
    for m in &mails {
        assert!(m.text.starts_with("@paul commented on the feature request “Dark mode”:"), "{}", m.text);
        assert!(m.text.contains("« Great idea »") && m.text.contains(&format!("http://app.test/#feature={id}")), "{}", m.text);
    }

    // Paul now follows too; the others were emailed less than an hour ago.
    b.ctx.p.mailer.clear();
    b.comment(&b.member, &id, "Thanks!", Some(&first.id)).await;
    let mails = flush(&b.ctx, 1).await;
    assert_eq!(mails.iter().map(|m| m.to.as_str()).collect::<Vec<_>>(), vec!["paul@test.local"]);
    assert!(mails[0].text.starts_with("@jeanne replied in the discussion of the feature request “Dark mode”:"), "{}", mails[0].text);

    // An hour later, Léa hears about the next one again.
    let past = b.ctx.p.now() - chrono::Duration::milliseconds(COMMENT_EMAIL_COOLDOWN_MS + 1000);
    sqlx::query(r#"UPDATE "FeatureFollow" SET "notifiedAt" = $1"#).bind(past).execute(b.ctx.pool()).await.unwrap();
    b.ctx.p.mailer.clear();
    b.comment(&b.member, &id, "Any news?", None).await;
    let to: Vec<String> = to_and_subject(&b.ctx, 2).await.into_iter().map(|m| m.0).collect();
    assert_eq!(to, vec!["lea@test.local", "paul@test.local"]);
}

/// Just under an hour, the slot is still taken: nobody is emailed.
#[tokio::test]
async fn just_under_an_hour_nobody_is_emailed_again() {
    let b = board().await;
    let id = b.request().await;
    b.comment(&b.other, &id, "One", None).await;
    assert_eq!(flush(&b.ctx, 1).await.len(), 1);
    b.ctx.p.mailer.clear();
    b.ctx.p.clock.advance(chrono::Duration::milliseconds(COMMENT_EMAIL_COOLDOWN_MS - 2000));
    b.comment(&b.other, &id, "Two", None).await;
    assert!(flush(&b.ctx, 1).await.is_empty());
}

/// A new status or answer emails the followers (even within the hour), not the admin, nor who unfollowed or was
/// suspended; saving the same decision again sends nothing, a new answer alone does.
#[tokio::test]
async fn a_new_status_or_answer_emails_the_followers() {
    let b = board().await;
    let id = b.request().await;
    let p = &b.ctx.p;
    let third = b.ctx.member("lea@test.local", "lea", false).await;
    let fourth = b.ctx.member("max@test.local", "max", false).await;
    for v in [&b.other, &third, &fourth] {
        vote_feature_request(p, v, &id, 1).await.unwrap();
    }
    follow_feature_request(p, &third, &id, false).await.unwrap();
    b.ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{fourth}'"#)).await;
    follow_feature_request(p, &b.admin, &id, true).await.unwrap();
    b.comment(&b.admin, &id, "Looking into it", None).await;
    flush(&b.ctx, 2).await;
    p.mailer.clear();

    update_feature_request(p, &b.admin, &id, "ACCEPTED", Some("For December")).await.unwrap();
    let mails = flush(&b.ctx, 2).await;
    let mut to: Vec<&str> = mails.iter().map(|m| m.to.as_str()).collect();
    to.sort();
    assert_eq!(to, vec!["jeanne@test.local", "paul@test.local"]);
    for m in &mails {
        assert_eq!(m.subject, "Feature request update: Dark mode");
        assert!(m.text.starts_with("The feature request “Dark mode” is now: Accepted."), "{}", m.text);
        assert!(m.text.contains("« For December »") && m.text.contains(&format!("http://app.test/#feature={id}")), "{}", m.text);
    }

    // Saving the same decision again sends nothing; a new answer alone does.
    p.mailer.clear();
    update_feature_request(p, &b.admin, &id, "ACCEPTED", Some("For December")).await.unwrap();
    assert!(flush(&b.ctx, 1).await.is_empty());
    update_feature_request(p, &b.admin, &id, "ACCEPTED", Some("For January after all")).await.unwrap();
    let to: Vec<String> = to_and_subject(&b.ctx, 2).await.into_iter().map(|m| m.0).collect();
    assert_eq!(to, vec!["jeanne@test.local", "paul@test.local"]);
}

/// A status email doesn't use up the hourly comment email (`notifiedAt` is left as it was).
#[tokio::test]
async fn a_status_email_doesnt_use_up_the_hourly_comment_email() {
    let b = board().await;
    let id = b.request().await;
    update_feature_request(&b.ctx.p, &b.admin, &id, "ACCEPTED", None).await.unwrap();
    assert!(to_and_subject(&b.ctx, 1).await.contains(&("jeanne@test.local".into(), "Feature request update: Dark mode".into())));
    let notified: Option<chrono::NaiveDateTime> = b.ctx.scalar(&format!(r#"SELECT "notifiedAt" FROM "FeatureFollow" WHERE "userId" = '{}'"#, b.member)).await;
    assert_eq!(notified, None);
    b.ctx.p.mailer.clear();
    b.comment(&b.other, &id, "Nice", None).await;
    assert_eq!(to_and_subject(&b.ctx, 1).await, vec![("jeanne@test.local".into(), "New comment on “Dark mode”".into())]);
}

/// Followers get the email in their language.
#[tokio::test]
async fn followers_are_emailed_in_their_language() {
    let b = board().await;
    let id = b.request().await;
    b.ctx.exec(&format!(r#"UPDATE "User" SET "locale" = 'fr' WHERE "id" = '{}'"#, b.member)).await;
    b.comment(&b.other, &id, "Super", None).await;
    assert_eq!(to_and_subject(&b.ctx, 1).await, vec![("jeanne@test.local".into(), "Nouveau commentaire sur « Dark mode »".into())]);
}

/// `notify_followers` on a request that no longer exists sends nothing and doesn't fail.
#[tokio::test]
async fn notifying_about_a_removed_request_sends_nothing() {
    let b = board().await;
    let event = FeatureEvent::Status { status: "ACCEPTED".into(), response: None };
    notify_followers(&b.ctx.p, "nope", &b.admin, &event).await;
    assert!(b.ctx.p.mailer.sent().is_empty());
}
