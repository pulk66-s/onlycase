//! # Feature: beta feedback and the beta score
//!
//! Members report a problem or suggest an idea (trimmed, 1 to 2 000 characters, page and browser kept for context);
//! moderators handle or reopen it. An admin rates a report (5 / 15 / 30 / 50 points, 0 takes them back; rating marks it
//! handled); a feature request earns 10 points once accepted and 20 more once shipped, taken back when turned down or
//! deleted. The ledger never counts a contribution twice. The leaderboard ranks members (ties share a rank, first to get
//! there first), leaves admins and suspended or deleted accounts out, and the member sees what earned their points. The
//! admin view lists everyone with points, split by source, with who validated each row.
//!
//! ## What is tested
//! `beta::*` and `beta_score::*` (src/beta.rs, src/beta_score.rs). Port of the feedback test of
//! `src/server/beta.test.ts` and of every test of `src/server/beta-score.test.ts` (the account-deletion case belongs to
//! the identity service), plus the branches the TS tests don't reach.
//!
//! ## How
//! Reports sent through the service; the clock frozen and moved one second at a time when the order of the points
//! matters (ties are broken by who got there first).

mod common;

use chrono::Duration;
use common::{code, iso, setup, Ctx};
use engagement::beta::*;
use engagement::beta_score::*;
use engagement::feature_requests::{create_feature_request, delete_feature_request, update_feature_request};
use engagement::rules::quests::{quest_source_id, tree_source_id};
use platform::ErrorCode;

async fn report(ctx: &Ctx, user: &str, kind: &str) -> String {
    ctx.p.clock.advance(Duration::seconds(1));
    send_feedback(&ctx.p, user, FeedbackInput { kind, message: &format!("{kind} from {user}"), ..Default::default() }).await.unwrap();
    sqlx::query_scalar(r#"SELECT "id" FROM "Feedback" WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 1"#).bind(user).fetch_one(ctx.pool()).await.unwrap()
}

async fn request(ctx: &Ctx, user: &str) -> String {
    create_feature_request(&ctx.p, user, "Dark mode", "Please.", vec![]).await.unwrap().id
}

async fn rate(ctx: &Ctx, admin: &str, id: &str, points: i64) {
    ctx.p.clock.advance(Duration::seconds(1));
    rate_feedback(&ctx.p, admin, id, points).await.unwrap();
}

struct People {
    admin: String,
    jeanne: String,
    paul: String,
}

async fn people(ctx: &Ctx) -> People {
    ctx.at(iso("2026-10-15T10:00:00Z"));
    People { admin: ctx.admin("admin@test.local", "admin").await, jeanne: ctx.member("jeanne@test.local", "jeanne", false).await, paul: ctx.member("paul@test.local", "paul", false).await }
}

/* ---------- feedback ---------- */

/// Recorded trimmed with its context; blank or over 2 000 characters refused; moderators handle (by whom) or reopen it;
/// an unknown report is not found; the badge counts open reports and pending access requests.
#[tokio::test]
async fn feedback_is_recorded_and_handled() {
    let ctx = setup().await;
    let admin = ctx.admin("admin@test.local", "admin").await;
    let member = ctx.member("m@test.local", "member", false).await;
    assert_eq!(code(send_feedback(&ctx.p, &member, FeedbackInput { kind: "BUG", message: "   ", ..Default::default() }).await), ErrorCode::INVALID_INPUT);
    let long = "x".repeat(2001);
    let err = send_feedback(&ctx.p, &member, FeedbackInput { kind: "BUG", message: &long, ..Default::default() }).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), "At most 2000 characters.".to_string()));
    send_feedback(&ctx.p, &member, FeedbackInput { kind: "BUG", message: " The ×10 button does nothing ", page: Some("explore · case:golden"), user_agent: Some("Firefox") }).await.unwrap();
    let list = list_feedback(&ctx.p, "OPEN").await.unwrap();
    let f = &list[0];
    assert_eq!((f.kind.as_str(), f.message.as_str(), f.page.as_deref(), f.user_agent.as_deref(), f.from.as_str()), ("BUG", "The ×10 button does nothing", Some("explore · case:golden"), Some("Firefox"), "member"));
    assert_eq!(beta_counts(&ctx.p).await.unwrap().feedback, 1);

    set_feedback_status(&ctx.p, &admin, &f.id, "RESOLVED").await.unwrap();
    assert!(list_feedback(&ctx.p, "OPEN").await.unwrap().is_empty());
    assert_eq!(list_feedback(&ctx.p, "RESOLVED").await.unwrap()[0].resolved_by.as_deref(), Some("admin"));
    set_feedback_status(&ctx.p, &admin, &f.id, "OPEN").await.unwrap();
    let reopened = &list_feedback(&ctx.p, "OPEN").await.unwrap()[0];
    assert_eq!((reopened.resolved_at.as_deref(), reopened.resolved_by.as_deref()), (None, None));
    assert_eq!(code(set_feedback_status(&ctx.p, &admin, "nope", "OPEN").await), ErrorCode::NOT_FOUND);
}

/// The page is cut at 200 characters, the browser at 300; empty ones are kept as none; open reports are listed oldest
/// first, handled ones newest first.
#[tokio::test]
async fn feedback_context_is_cut_and_lists_are_ordered() {
    let ctx = setup().await;
    let pp = people(&ctx).await;
    let page = "p".repeat(250);
    let agent = "a".repeat(350);
    send_feedback(&ctx.p, &pp.jeanne, FeedbackInput { kind: "IDEA", message: "first", page: Some(&page), user_agent: Some(&agent) }).await.unwrap();
    ctx.p.clock.advance(Duration::seconds(1));
    send_feedback(&ctx.p, &pp.jeanne, FeedbackInput { kind: "OTHER", message: "second", page: Some(""), user_agent: None }).await.unwrap();
    let open = list_feedback(&ctx.p, "OPEN").await.unwrap();
    assert_eq!(open.iter().map(|f| f.message.as_str()).collect::<Vec<_>>(), vec!["first", "second"]);
    assert_eq!((open[0].page.as_ref().unwrap().len(), open[0].user_agent.as_ref().unwrap().len()), (200, 300));
    assert_eq!((open[1].page.as_deref(), open[1].user_agent.as_deref()), (None, None));
    for f in &open {
        set_feedback_status(&ctx.p, &pp.admin, &f.id, "RESOLVED").await.unwrap();
    }
    assert_eq!(list_feedback(&ctx.p, "RESOLVED").await.unwrap().iter().map(|f| f.message.as_str()).collect::<Vec<_>>(), vec!["second", "first"]);
    let mine = list_my_feedback(&ctx.p, &pp.jeanne).await.unwrap();
    assert_eq!(mine.iter().map(|f| f.message.as_str()).collect::<Vec<_>>(), vec!["second", "first"]);
}

/// Pending access requests are counted for the admin badge.
#[tokio::test]
async fn the_badge_counts_pending_access_requests() {
    let ctx = setup().await;
    ctx.exec(r#"INSERT INTO "AccessRequest" ("id", "email", "firstName", "lastName") VALUES ('a1', 'a@test.local', 'A', 'A'), ('a2', 'b@test.local', 'B', 'B')"#).await;
    ctx.exec(r#"UPDATE "AccessRequest" SET "status" = 'APPROVED' WHERE "id" = 'a2'"#).await;
    assert_eq!(beta_counts(&ctx.p).await.unwrap(), BetaCounts { access_requests: 1, feedback: 0 });
}

/* ---------- beta score ---------- */

/// Re-rating replaces the points, 0 takes them back, rating marks the report handled.
#[tokio::test]
async fn rating_feedback_replaces_and_takes_back_points() {
    let ctx = setup().await;
    let pp = people(&ctx).await;
    let id = report(&ctx, &pp.jeanne, "BUG").await;
    rate(&ctx, &pp.admin, &id, 15).await;
    let me = beta_scoreboard(&ctx.p, &pp.jeanne).await.unwrap().me;
    assert_eq!((me.points, me.rank), (15, Some(1)));
    let mine = list_my_feedback(&ctx.p, &pp.jeanne).await.unwrap();
    assert_eq!((mine[0].id.as_str(), mine[0].status.as_str(), mine[0].points), (id.as_str(), "RESOLVED", 15));
    assert_eq!(list_feedback(&ctx.p, "RESOLVED").await.unwrap()[0].points, 15);
    rate(&ctx, &pp.admin, &id, 50).await;
    assert_eq!(beta_scoreboard(&ctx.p, &pp.jeanne).await.unwrap().me.points, 50);
    rate(&ctx, &pp.admin, &id, 0).await;
    let me = beta_scoreboard(&ctx.p, &pp.jeanne).await.unwrap().me;
    assert_eq!((me.points, me.rank), (0, None));
    // Taking the points back does not reopen it.
    assert_eq!(list_my_feedback(&ctx.p, &pp.jeanne).await.unwrap()[0].status, "RESOLVED");
}

/// A rating outside the scale is INVALID_INPUT, an unknown report NOT_FOUND.
#[tokio::test]
async fn ratings_outside_the_scale_are_refused() {
    let ctx = setup().await;
    let pp = people(&ctx).await;
    let id = report(&ctx, &pp.jeanne, "BUG").await;
    assert_eq!(code(rate_feedback(&ctx.p, &pp.admin, &id, 1000).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(rate_feedback(&ctx.p, &pp.admin, &id, 7).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(rate_feedback(&ctx.p, &pp.admin, "nope", 5).await), ErrorCode::NOT_FOUND);
}

/// A feature request's points follow its status: accepted 10, shipped 30, turned down 0, deleted: gone.
#[tokio::test]
async fn feature_request_points_follow_its_status() {
    let ctx = setup().await;
    let pp = people(&ctx).await;
    let id = request(&ctx, &pp.paul).await;
    let points = || async { beta_scoreboard(&ctx.p, &pp.paul).await.unwrap().me.points };
    assert_eq!(points().await, 0);
    update_feature_request(&ctx.p, &pp.admin, &id, "ACCEPTED", None).await.unwrap();
    update_feature_request(&ctx.p, &pp.admin, &id, "IN_PROGRESS", None).await.unwrap();
    assert_eq!(points().await, 10);
    update_feature_request(&ctx.p, &pp.admin, &id, "SHIPPED", None).await.unwrap();
    assert_eq!(points().await, 30);
    update_feature_request(&ctx.p, &pp.admin, &id, "REJECTED", Some("Changed our mind")).await.unwrap();
    assert_eq!(points().await, 0);
    update_feature_request(&ctx.p, &pp.admin, &id, "SHIPPED", None).await.unwrap();
    delete_feature_request(&ctx.p, &id).await.unwrap();
    assert_eq!(ctx.count("BetaPoint", "").await, 0);
}

/// Ties share a rank (first to get there listed first), admins are left out, and the history says what earned the points.
#[tokio::test]
async fn the_leaderboard_ranks_members_and_leaves_admins_out() {
    let ctx = setup().await;
    let pp = people(&ctx).await;
    let j = report(&ctx, &pp.jeanne, "BUG").await;
    rate(&ctx, &pp.admin, &j, 15).await;
    let p1 = report(&ctx, &pp.paul, "IDEA").await;
    rate(&ctx, &pp.admin, &p1, 5).await;
    let r = request(&ctx, &pp.paul).await;
    ctx.p.clock.advance(Duration::seconds(1));
    update_feature_request(&ctx.p, &pp.admin, &r, "ACCEPTED", None).await.unwrap();
    let a = report(&ctx, &pp.admin, "BUG").await;
    rate(&ctx, &pp.admin, &a, 50).await;

    let board = beta_scoreboard(&ctx.p, &pp.paul).await.unwrap();
    assert_eq!(board.participants, 2);
    assert_eq!(
        board.leaderboard,
        vec![
            LeaderboardRow { rank: 1, username: "jeanne".into(), points: 15, me: false },
            LeaderboardRow { rank: 1, username: "paul".into(), points: 15, me: true },
        ]
    );
    assert_eq!((board.me.points, board.me.rank), (15, Some(1)));
    assert_eq!((board.history[0].reason.as_str(), board.history[0].points, board.history[0].kind.as_str(), board.history[0].text.as_str()), ("FEATURE_ACCEPTED", 10, "FEATURE", "Dark mode"));
    assert_eq!((board.history[1].reason.as_str(), board.history[1].kind.as_str()), ("FEEDBACK", "IDEA"));
    let admin_me = beta_scoreboard(&ctx.p, &pp.admin).await.unwrap().me;
    assert_eq!((admin_me.points, admin_me.rank), (50, None));
}

/// Banned and deleted members don't compete; a long report is cut at 90 characters with "…" in the history; a ledger
/// row about nothing known reads as OTHER.
#[tokio::test]
async fn excluded_members_and_history_texts() {
    let ctx = setup().await;
    let pp = people(&ctx).await;
    let long = format!("{}tail", "x".repeat(95));
    send_feedback(&ctx.p, &pp.jeanne, FeedbackInput { kind: "BUG", message: &long, ..Default::default() }).await.unwrap();
    let id: String = ctx.scalar(&format!(r#"SELECT "id" FROM "Feedback" WHERE "userId" = '{}'"#, pp.jeanne)).await;
    rate(&ctx, &pp.admin, &id, 5).await;
    ctx.exec(&format!(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ('x', '{}', 'FEATURE_SHIPPED', 'gone', 20)"#, pp.jeanne)).await;
    let history = beta_scoreboard(&ctx.p, &pp.jeanne).await.unwrap().history;
    let fb = history.iter().find(|h| h.reason == "FEEDBACK").unwrap();
    assert_eq!(fb.text, format!("{}…", "x".repeat(90)));
    let other = history.iter().find(|h| h.reason == "FEATURE_SHIPPED").unwrap();
    assert_eq!((other.kind.as_str(), other.text.as_str()), ("OTHER", ""));

    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, pp.jeanne)).await;
    assert_eq!(beta_scoreboard(&ctx.p, &pp.paul).await.unwrap().participants, 0);
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = NULL, "deletedAt" = now() WHERE "id" = '{}'"#, pp.jeanne)).await;
    assert_eq!(beta_scoreboard(&ctx.p, &pp.paul).await.unwrap().participants, 0);
}

/// The leaderboard shows the top 20; a member below it still sees their rank.
#[tokio::test]
async fn the_leaderboard_shows_the_top_twenty() {
    let ctx = setup().await;
    let pp = people(&ctx).await;
    for i in 0..21 {
        let u = ctx.member(&format!("m{i}@test.local"), &format!("m{i}"), false).await;
        ctx.exec(&format!(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ('p{i}', '{u}', 'FEEDBACK', 's{i}', {})"#, 100 - i)).await;
    }
    ctx.exec(&format!(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ('pj', '{}', 'FEEDBACK', 'sj', 1)"#, pp.jeanne)).await;
    let board = beta_scoreboard(&ctx.p, &pp.jeanne).await.unwrap();
    assert_eq!((board.leaderboard.len(), board.participants, board.me.rank), (20, 22, Some(22)));
}

/// The admin view: every member with points, split by source (feedback, features, daily, weekly, tree), with who rated
/// or moved each row; admins listed without a rank; an unknown member is NOT_FOUND.
#[tokio::test]
async fn the_admin_view_splits_scores_by_source() {
    let ctx = setup().await;
    let pp = people(&ctx).await;
    let fb = report(&ctx, &pp.jeanne, "BUG").await;
    rate(&ctx, &pp.admin, &fb, 30).await;
    let fr = request(&ctx, &pp.paul).await;
    update_feature_request(&ctx.p, &pp.admin, &fr, "SHIPPED", None).await.unwrap();
    for (id, source, points) in [("q1", quest_source_id(&pp.jeanne, "d20000", "visit"), 1), ("q2", quest_source_id(&pp.jeanne, "w19998", "regular"), 10), ("q3", tree_source_id(&pp.jeanne, "first_case"), 3)] {
        ctx.exec(&format!(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ('{id}', '{}', 'QUEST', '{source}', {points})"#, pp.jeanne)).await;
    }
    let a = report(&ctx, &pp.admin, "BUG").await;
    rate(&ctx, &pp.admin, &a, 5).await;

    let board = admin_beta_leaderboard(&ctx.p).await.unwrap();
    assert_eq!(board.iter().map(|m| (m.username.as_str(), m.rank, m.excluded, m.points)).collect::<Vec<_>>(), vec![("jeanne", Some(1), None, 44), ("paul", Some(2), None, 30), ("admin", None, Some("admin"), 5)]);
    let j = &board[0];
    assert_eq!(j.entries, 4);
    assert_eq!((j.by.feedback, j.by.daily.points, j.by.weekly.points, j.by.tree.points, j.by.features.entries), (SourceTotal { points: 30, entries: 1 }, 1, 10, 3, 0));
    assert_eq!(board[1].by.features, SourceTotal { points: 30, entries: 2 });

    let points = admin_beta_points(&ctx.p, &pp.jeanne).await.unwrap();
    assert_eq!(points.entries.len(), 4);
    let feedback = points.entries.iter().find(|e| e["reason"] == "FEEDBACK").unwrap();
    assert_eq!((feedback["points"].clone(), feedback["feedback"]["kind"].clone(), feedback["feedback"]["status"].clone(), feedback["feedback"]["ratedBy"].clone()), (30.into(), "BUG".into(), "RESOLVED".into(), "admin".into()));
    let quests: Vec<serde_json::Value> = points.entries.iter().filter_map(|e| e.get("quest").cloned()).collect();
    for expected in [serde_json::json!({ "period": "daily", "key": "visit", "day": 20000 }), serde_json::json!({ "period": "weekly", "key": "regular", "day": 19998 }), serde_json::json!({ "period": "tree", "key": "first_case", "day": null })] {
        assert!(quests.contains(&expected), "{expected}");
    }
    let paul = admin_beta_points(&ctx.p, &pp.paul).await.unwrap();
    assert!(paul.entries.iter().all(|e| e["feature"]["title"] == "Dark mode" && e["feature"]["status"] == "SHIPPED" && e["feature"]["changedBy"] == "admin"));
    assert_eq!(code(admin_beta_points(&ctx.p, "nope").await), ErrorCode::NOT_FOUND);
}

/// Banned and deleted accounts are marked as such on the admin view.
#[tokio::test]
async fn the_admin_view_marks_excluded_accounts() {
    let ctx = setup().await;
    let pp = people(&ctx).await;
    for (i, u) in [&pp.jeanne, &pp.paul].iter().enumerate() {
        ctx.exec(&format!(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ('b{i}', '{u}', 'FEEDBACK', 's{i}', 5)"#)).await;
    }
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, pp.jeanne)).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "deletedAt" = now() WHERE "id" = '{}'"#, pp.paul)).await;
    let board = admin_beta_leaderboard(&ctx.p).await.unwrap();
    let mut excluded: Vec<(&str, Option<&str>)> = board.iter().map(|m| (m.username.as_str(), m.excluded)).collect();
    excluded.sort();
    assert_eq!(excluded, vec![("jeanne", Some("banned")), ("paul", Some("deleted"))]);
}

/* ---------- moderation emails (review-alerts.test.ts) ---------- */

async fn wait_mails(ctx: &Ctx, n: usize) -> Vec<platform::mail_transport::OutgoingMail> {
    for _ in 0..300 {
        if ctx.p.mailer.sent().len() >= n {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    ctx.p.mailer.sent()
}

/// Port of "emails the admins each beta feedback, in their language, with a link to the right tab": FEEDBACK_RECEIVED
/// to the French-speaking admin, the message quoted, the browser named, the feedback tab of APP_URL.
#[tokio::test]
async fn each_feedback_emails_the_admins_in_their_language() {
    let ctx = common::setup_with(platform::Settings::development().with("APP_URL", "http://app.test")).await;
    let admin = ctx.admin("admin@test.local", "admin").await;
    ctx.exec(&format!(r#"UPDATE "User" SET "locale" = 'fr' WHERE "id" = '{admin}'"#)).await;
    let jeanne = ctx.member("jeanne@test.local", "jeanne", false).await;
    send_feedback(&ctx.p, &jeanne, FeedbackInput { kind: "BUG", message: "The case won't open", page: Some("explore"), user_agent: Some("Firefox") }).await.unwrap();
    let sent = wait_mails(&ctx, 1).await;
    assert_eq!((sent.len(), sent[0].to.as_str(), sent[0].subject.as_str()), (1, "admin@test.local", "Bug signalé par @jeanne"));
    assert_eq!(sent[0].text, "« The case won't open »\n\nPage : explore\nNavigateur : Firefox\n\nÀ examiner dans le panneau de modération :\nhttp://app.test/#admin=feedback");
    // The log row is written right after the delivery.
    let mut kind = None;
    for _ in 0..300 {
        kind = sqlx::query_scalar::<_, String>(r#"SELECT "kind" FROM "EmailLog""#).fetch_optional(ctx.pool()).await.unwrap();
        if kind.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let kind = kind.unwrap();
    assert_eq!(kind, "FEEDBACK_RECEIVED");
}

/// Port of "only emails the super admin when SUPER_ADMIN_EMAIL is set": the idea goes to that address only (French,
/// it has no account), "Idée de @jeanne"; other kinds say "Feedback from".
#[tokio::test]
async fn only_the_super_admin_is_emailed_when_set() {
    let ctx = common::setup_with(platform::Settings::development().with("SUPER_ADMIN_EMAIL", "boss@test.local")).await;
    ctx.admin("admin@test.local", "admin").await;
    let jeanne = ctx.member("jeanne@test.local", "jeanne", false).await;
    send_feedback(&ctx.p, &jeanne, FeedbackInput { kind: "IDEA", message: "Dark mode", ..Default::default() }).await.unwrap();
    let sent = wait_mails(&ctx, 1).await;
    assert_eq!((sent.len(), sent[0].to.as_str(), sent[0].subject.as_str()), (1, "boss@test.local", "Idée de @jeanne"));
    assert!(sent[0].text.starts_with("« Dark mode »\n\n\nÀ examiner"), "no page nor browser lines: {}", sent[0].text);
    ctx.p.mailer.clear();
    send_feedback(&ctx.p, &jeanne, FeedbackInput { kind: "OTHER", message: "Hi", ..Default::default() }).await.unwrap();
    assert_eq!(wait_mails(&ctx, 1).await[0].subject, "Retour de @jeanne");
}
