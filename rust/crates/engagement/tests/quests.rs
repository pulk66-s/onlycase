//! # Feature: beta quests and the quest tree
//!
//! Each day and each week brings a few quests (the same for everyone, only for features that are on), measured from what
//! the member did during the period. A finished quest is claimed once into the beta score (a second claim pays 0); the
//! sweep bonus pays once every other quest of the period is claimed; "claim all" takes everything at once, down the tree.
//! The board also shows the quest streak (consecutive days with a daily quest claimed), the active days of the week, the
//! level and the rank (admins play but don't compete). The tree's one-time quests unlock once the quests they require are
//! claimed; the master quest needs everything before it.
//!
//! ## What is tested
//! `quests::*` (src/quests.rs). Port of every test of `src/server/quests.test.ts`, plus the metrics and branches the TS
//! tests don't reach.
//!
//! ## How
//! Every feature switched off but the ones a test needs (`only_flags`), so the drawn quests are predictable; activity
//! created through the real services (purchases, feedback) or in SQL; ledger rows inserted in SQL to set up a history.

mod common;

use chrono::Duration;
use common::{code, setup, Ctx};
use engagement::beta::{send_feedback, FeedbackInput};
use engagement::beta_score::beta_scoreboard;
use engagement::quests::*;
use engagement::rules::quests::{current_period, quest_source_id, tree_total, QuestPeriod, QUEST_TREE};
use engagement::rules::streak::streak_day;
use platform::ErrorCode;

async fn quest(ctx: &Ctx, user: &str, period: QuestPeriod, key: &str) -> Option<QuestState> {
    let board = quest_board(&ctx.p, user).await.unwrap();
    let quests = if period == QuestPeriod::Daily { board.daily.quests } else { board.weekly.quests };
    quests.into_iter().find(|q| q.key == key)
}

async fn node(ctx: &Ctx, user: &str, key: &str) -> TreeQuestState {
    quest_board(&ctx.p, user).await.unwrap().tree.quests.into_iter().find(|q| q.key == key).unwrap()
}

async fn feedback(ctx: &Ctx, user: &str, message: &str) {
    send_feedback(&ctx.p, user, FeedbackInput { kind: "BUG", message, ..Default::default() }).await.unwrap();
}

/// A quest pays once, into the beta score and its history.
#[tokio::test]
async fn a_quest_pays_once_into_the_beta_score() {
    let ctx = setup().await;
    ctx.only_flags(&["feedback"]).await;
    let visit = quest(&ctx, &ctx.fan, QuestPeriod::Daily, "visit").await.unwrap();
    assert_eq!((visit.done, visit.claimed, visit.points), (true, false, 1));
    assert_eq!(claim_quest(&ctx.p, &ctx.fan, QuestPeriod::Daily, "visit").await.unwrap().points, 1);
    assert_eq!(claim_quest(&ctx.p, &ctx.fan, QuestPeriod::Daily, "visit").await.unwrap().points, 0);
    assert!(quest(&ctx, &ctx.fan, QuestPeriod::Daily, "visit").await.unwrap().claimed);
    let board = beta_scoreboard(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!((board.me.points, board.me.rank), (1, Some(1)));
    assert_eq!((board.history[0].reason.as_str(), board.history[0].points, board.history[0].kind.as_str(), board.history[0].text.as_str()), ("QUEST", 1, "QUEST", "daily:visit"));
}

/// Progress comes from what the member did; an unfinished quest is QUEST_NOT_DONE, a quest not offered NOT_FOUND.
#[tokio::test]
async fn progress_is_measured_from_what_the_member_did() {
    let ctx = setup().await;
    ctx.only_flags(&["feedback"]).await;
    let q = quest(&ctx, &ctx.fan, QuestPeriod::Weekly, "feedback1").await.unwrap();
    assert_eq!((q.progress, q.target, q.done), (0, 1, false));
    assert_eq!(code(claim_quest(&ctx.p, &ctx.fan, QuestPeriod::Weekly, "feedback1").await), ErrorCode::QUEST_NOT_DONE);
    assert_eq!(code(claim_quest(&ctx.p, &ctx.fan, QuestPeriod::Weekly, "open50").await), ErrorCode::NOT_FOUND);
    feedback(&ctx, &ctx.fan, "The leaderboard flickers on my phone.").await;
    let q = quest(&ctx, &ctx.fan, QuestPeriod::Weekly, "feedback1").await.unwrap();
    assert_eq!((q.progress, q.done), (1, true));
    assert_eq!(claim_quest(&ctx.p, &ctx.fan, QuestPeriod::Weekly, "feedback1").await.unwrap().points, 5);
}

/// The cases opened today count (each draw of a ×10), and so do the new photos.
#[tokio::test]
async fn the_cases_opened_during_the_day_count() {
    let ctx = setup().await;
    ctx.only_flags(&["purchases"]).await;
    ctx.buy(&ctx.fan, 10).await;
    let daily = quest_board(&ctx.p, &ctx.fan).await.unwrap().daily.quests;
    let open = daily.iter().find(|q| q.metric == "openings").unwrap();
    assert!(open.done && open.progress == open.target);
    assert!(daily.iter().find(|q| q.metric == "newPhotos").unwrap().done);
}

/// The sweep pays once every other quest of the period is claimed; "claim all" takes everything once.
#[tokio::test]
async fn the_sweep_and_claim_all() {
    let ctx = setup().await;
    ctx.only_flags(&["feedback"]).await;
    let sweep = quest(&ctx, &ctx.fan, QuestPeriod::Daily, "sweep").await.unwrap();
    assert_eq!((sweep.target, sweep.progress, sweep.done), (1, 0, false));
    assert_eq!(code(claim_quest(&ctx.p, &ctx.fan, QuestPeriod::Daily, "sweep").await), ErrorCode::QUEST_NOT_DONE);
    feedback(&ctx, &ctx.fan, "Show the quests on the home page.").await;
    assert_eq!(quest_board(&ctx.p, &ctx.fan).await.unwrap().claimable, 3);
    // visit 1 + daily sweep 3 + feedback1 5 + first_feedback 3 (the weekly sweep still needs 5 active days)
    assert_eq!(claim_all_quests(&ctx.p, &ctx.fan).await.unwrap().points, 12);
    assert_eq!(claim_all_quests(&ctx.p, &ctx.fan).await.unwrap().points, 0);
    assert_eq!(quest_board(&ctx.p, &ctx.fan).await.unwrap().points, 12);
}

/// The quest streak counts consecutive days with a daily quest claimed; the weekly "regular" quest counts active days.
#[tokio::test]
async fn the_quest_streak_and_the_active_days() {
    let ctx = setup().await;
    ctx.only_flags(&[]).await;
    let today = streak_day(ctx.p.now());
    for ago in [1, 2, 4] {
        sqlx::query(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points", "createdAt") VALUES ($1, $2, 'QUEST', $3, 1, $4)"#)
            .bind(format!("bp{ago}"))
            .bind(&ctx.fan)
            .bind(quest_source_id(&ctx.fan, &format!("d{}", today - ago), "visit"))
            .bind(ctx.p.now() - Duration::days(i64::from(ago)))
            .execute(ctx.pool())
            .await
            .unwrap();
    }
    assert_eq!(quest_board(&ctx.p, &ctx.fan).await.unwrap().streak, QuestStreak { days: 2, today: false });
    claim_quest(&ctx.p, &ctx.fan, QuestPeriod::Daily, "visit").await.unwrap();
    let board = quest_board(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!(board.streak, QuestStreak { days: 3, today: true });
    let week = current_period(QuestPeriod::Weekly, ctx.p.now());
    let in_week = [0, 1, 2, 4].iter().filter(|ago| today - **ago >= week.first_day).count() as i64;
    assert_eq!(board.weekly.quests.iter().find(|q| q.key == "regular").unwrap().progress, in_week);
}

/// A level and a rank; admins play but don't compete.
#[tokio::test]
async fn levels_and_ranks_admins_do_not_compete() {
    let ctx = setup().await;
    ctx.only_flags(&[]).await;
    let admin = ctx.admin("admin@test.local", "admin").await;
    claim_quest(&ctx.p, &admin, QuestPeriod::Daily, "visit").await.unwrap();
    ctx.exec(&format!(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ('b1', '{}', 'FEEDBACK', 'f1', 30)"#, ctx.fan)).await;
    let board = quest_board(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!((board.points, board.from_quests, board.rank, board.participants), (30, 0, Some(1), 1));
    assert_eq!((board.level.level, board.level.title), (2, "Explorer"));
    let admin_board = quest_board(&ctx.p, &admin).await.unwrap();
    assert_eq!((admin_board.points, admin_board.from_quests, admin_board.rank), (1, 1, None));
}

/// The period ends at the next Paris midnight (daily) and on Sunday night (weekly), as the board says.
#[tokio::test]
async fn the_board_says_when_each_period_ends() {
    let ctx = setup().await;
    ctx.at(common::iso("2026-10-15T21:30:00Z"));
    let board = quest_board(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!((board.daily.ends_at.as_str(), board.weekly.ends_at.as_str()), ("2026-10-15T22:00:00.000Z", "2026-10-18T22:00:00.000Z"));
}

/// Every metric of the day and the week counts the activity inside the period window only: openings, new photos, rare
/// pulls (third rarity or rarer), creators opened, check-in today, 5-day streak, decrafts, crafts (paid or fulfilled),
/// messages, trade offers, trades accepted (either side), completions, feedback, feature requests.
#[tokio::test]
async fn every_metric_counts_inside_its_window_only() {
    let ctx = setup().await;
    let now = ctx.p.now();
    let week = current_period(QuestPeriod::Weekly, now);
    let day = streak_day(now);
    let other = ctx.buyer("o@test.local", "other").await;
    let (fan, creator, series, case) = (ctx.fan.clone(), ctx.demo.creator_id.clone(), ctx.demo.series_id.clone(), ctx.demo.case_id.clone());
    let photos: Vec<(String, String)> = sqlx::query_as(r#"SELECT "id", "rarity" FROM "Photo" WHERE "isBonus" = false ORDER BY "number""#).fetch_all(ctx.pool()).await.unwrap();
    let rare = photos.iter().find(|p| p.1 == "RARE").unwrap().0.clone();
    let common = photos[0].0.clone();
    let old = "'2020-01-01'";
    // One opening of each kind inside the week (a rare new one, a common duplicate), one long before.
    ctx.exec(&format!(r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "status") VALUES ('pu', '{fan}', '{case}', 10, 2690, 'mock', 'pu-key-123', 'FULFILLED')"#)).await;
    let seed: String = ctx.scalar(&format!(r#"SELECT "id" FROM "ServerSeed" WHERE "userId" = '{fan}'"#)).await;
    for (i, (photo, rarity, is_new, at)) in [(rare.as_str(), "RARE", true, "now()"), (common.as_str(), "COMMON", false, "now()"), (common.as_str(), "COMMON", true, old)].iter().enumerate() {
        ctx.exec(&format!(
            r#"INSERT INTO "Opening" ("id", "purchaseId", "index", "userId", "caseId", "serverSeedId", "clientSeed", "nonce", "rarity", "photoId", "isNew", "shardsGained", "pityLegendaryBefore", "pityRareBefore", "createdAt")
               VALUES ('o{i}', 'pu', {i}, '{fan}', '{case}', '{seed}', 'c', {i}, '{rarity}', '{photo}', {is_new}, 0, 0, 0, {at})"#
        ))
        .await;
    }
    ctx.exec(&format!(r#"INSERT INTO "CreatorStreak" ("id", "userId", "creatorId", "current", "best", "lastDay", "runStartDay", "updatedAt") VALUES ('cs', '{fan}', '{creator}', 5, 5, {day}, {}, now())"#, day - 4)).await;
    for (id, at) in [("st1", "now()"), ("st2", old)] {
        ctx.exec(&format!(r#"INSERT INTO "ShardTransaction" ("id", "userId", "seriesId", "delta", "reason", "photoId", "createdAt") VALUES ('{id}', '{fan}', '{series}', 10, 'DECRAFT', '{rare}', {at})"#)).await;
    }
    for (id, status) in [("c1", "PAID"), ("c2", "FULFILLED"), ("c3", "PENDING")] {
        ctx.exec(&format!(r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "status") VALUES ('{id}', '{fan}', '{case}', 1, 0, 'shards', '{id}-key-123', '{status}')"#)).await;
    }
    ctx.exec(&format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('cv', '{fan}', '{creator}')"#)).await;
    ctx.exec(&format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('m1', 'cv', '{fan}', 'Hi'), ('m2', 'cv', '{fan}', 'Old')"#)).await;
    ctx.exec(r#"UPDATE "Message" SET "createdAt" = '2020-01-01' WHERE "id" = 'm2'"#).await;
    ctx.exec(&format!(r#"INSERT INTO "TradeOffer" ("id", "senderId", "recipientId", "expiresAt") VALUES ('t1', '{fan}', '{other}', now() + interval '1 day')"#)).await;
    ctx.exec(&format!(r#"INSERT INTO "TradeOffer" ("id", "senderId", "recipientId", "expiresAt", "status", "closedAt") VALUES ('t2', '{other}', '{fan}', now() + interval '1 day', 'ACCEPTED', now()), ('t3', '{fan}', '{other}', now(), 'ACCEPTED', {old})"#)).await;
    ctx.exec(&format!(r#"INSERT INTO "SeriesCompletion" ("userId", "seriesId") VALUES ('{fan}', '{series}')"#)).await;
    feedback(&ctx, &fan, "In the window").await;
    ctx.exec(&format!(r#"INSERT INTO "Feedback" ("id", "userId", "kind", "message", "createdAt") VALUES ('fb-old', '{fan}', 'BUG', 'x', {old})"#)).await;
    ctx.exec(&format!(r#"INSERT INTO "FeatureRequest" ("id", "userId", "title", "description") VALUES ('fr', '{fan}', 'T', 'D')"#)).await;

    let m = |metric: &'static str| {
        let (p, fan, week) = (ctx.p.clone(), fan.clone(), week.clone());
        async move { measure(&p, metric, &fan, &week).await.unwrap() }
    };
    assert_eq!(m("visit").await, 1);
    assert_eq!(m("openings").await, 2);
    assert_eq!(m("newPhotos").await, 1);
    assert_eq!(m("rarePulls").await, 1);
    assert_eq!(m("creators").await, 1);
    assert_eq!(m("checkIn").await, 1);
    assert_eq!(m("streak5").await, 1);
    assert_eq!(m("decrafts").await, 1);
    assert_eq!(m("crafts").await, 2);
    assert_eq!(m("messages").await, 1);
    assert_eq!(m("tradeOffers").await, 2); // t1 and t3 were both proposed this week (t3 closed long ago)
    assert_eq!(m("tradesDone").await, 1);
    assert_eq!(m("completions").await, 1);
    assert_eq!(m("feedback").await, 1);
    assert_eq!(m("featureRequests").await, 1);
    assert_eq!(m("activeDays").await, 0);

    // All time (the tree): every row counts, wherever it falls.
    let a = |metric: &'static str| {
        let (p, fan) = (ctx.p.clone(), fan.clone());
        async move { measure_all_time(&p, metric, &fan).await.unwrap() }
    };
    assert_eq!(a("openings").await, 3);
    assert_eq!(a("decrafts").await, 2);
    assert_eq!(a("crafts").await, 2);
    assert_eq!(a("messages").await, 2);
    assert_eq!(a("tradesDone").await, 2);
    assert_eq!(a("feedback").await, 2);
    assert_eq!(a("bestStreak").await, 5);
    assert_eq!(a("bestRarity").await, 2);
    assert_eq!(a("completions").await, 1);
    assert_eq!(a("featureRequests").await, 1);
    assert_eq!(a("subscriptions").await, 0);
    assert_eq!(a("referrals").await, 0);
    assert_eq!(a("ratedFeedback").await, 0);
    assert_eq!(a("acceptedFeatures").await, 0);
}

/* ---------- quest tree ---------- */

/// A quest unlocks once the quests it requires are claimed, and pays once.
#[tokio::test]
async fn tree_quests_unlock_in_order_and_pay_once() {
    let ctx = setup().await;
    ctx.only_flags(&["purchases"]).await;
    let first = node(&ctx, &ctx.fan, "first_case").await;
    assert_eq!((first.unlocked, first.done, first.progress), (true, false, 0));
    ctx.buy(&ctx.fan, 10).await;
    let ten = node(&ctx, &ctx.fan, "openings_10").await;
    assert_eq!((ten.unlocked, ten.done, ten.progress), (false, false, 10));
    assert_eq!(code(claim_tree_quest(&ctx.p, &ctx.fan, "openings_10").await), ErrorCode::QUEST_NOT_DONE);
    assert_eq!(code(claim_tree_quest(&ctx.p, &ctx.fan, "nope").await), ErrorCode::NOT_FOUND);
    assert_eq!(claim_tree_quest(&ctx.p, &ctx.fan, "first_case").await.unwrap().points, 3);
    assert_eq!(claim_tree_quest(&ctx.p, &ctx.fan, "first_case").await.unwrap().points, 0);
    let ten = node(&ctx, &ctx.fan, "openings_10").await;
    assert!(ten.unlocked && ten.done);
    assert_eq!(claim_tree_quest(&ctx.p, &ctx.fan, "openings_10").await.unwrap().points, 5);
    let fifty = node(&ctx, &ctx.fan, "openings_50").await;
    assert_eq!((fifty.unlocked, fifty.done, fifty.progress, fifty.target), (true, false, 10, 50));
    let board = beta_scoreboard(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!(board.me.points, 8);
    let mut texts: Vec<String> = board.history.iter().map(|h| h.text.clone()).collect();
    texts.sort();
    assert_eq!(texts, vec!["tree:first_case", "tree:openings_10"]);
}

/// An unlocked quest not finished yet is QUEST_NOT_DONE with its own message.
#[tokio::test]
async fn an_unlocked_unfinished_tree_quest_is_not_done() {
    let ctx = setup().await;
    ctx.only_flags(&[]).await;
    let err = claim_tree_quest(&ctx.p, &ctx.fan, "first_case").await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::QUEST_NOT_DONE), "This quest isn't finished yet.".to_string()));
    let err = claim_tree_quest(&ctx.p, &ctx.fan, "openings_10").await.unwrap_err();
    assert_eq!(err.message(), "Claim the quests it requires first.");
}

/// "Claim all" goes down the tree when several eras are already done.
#[tokio::test]
async fn claim_all_goes_down_the_tree() {
    let ctx = setup().await;
    ctx.only_flags(&["feedback", "featureRequests"]).await;
    feedback(&ctx, &ctx.fan, "The tree overflows on my phone.").await;
    ctx.exec(&format!(r#"INSERT INTO "FeatureRequest" ("id", "userId", "title", "description") VALUES ('fr1', '{}', 'Dark mode', 'Please.')"#, ctx.fan)).await;
    ctx.exec(&format!(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ('b1', '{}', 'FEEDBACK', 'f1', 15)"#, ctx.fan)).await;
    assert!(claim_all_quests(&ctx.p, &ctx.fan).await.unwrap().points > 0);
    let tree = quest_board(&ctx.p, &ctx.fan).await.unwrap().tree;
    assert_eq!(tree.total, tree_total());
    let mut claimed: Vec<&str> = tree.quests.iter().filter(|q| q.claimed).map(|q| q.key).collect();
    claimed.sort();
    assert_eq!(claimed, vec!["first_feedback", "first_idea", "rated_report"]);
    let referral = tree.quests.iter().find(|q| q.key == "referral").unwrap();
    assert!(referral.unlocked && !referral.done);
}

/// The master quest opens only once everything before it is claimed; the whole tree is then worth TREE_TOTAL.
#[tokio::test]
async fn the_master_quest_needs_everything_before_it() {
    let ctx = setup().await;
    ctx.only_flags(&[]).await;
    for q in QUEST_TREE.iter().filter(|q| q.key != "master") {
        ctx.exec(&format!(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ('t-{}', '{}', 'QUEST', '{}:t:{}', {})"#, q.key, ctx.fan, ctx.fan, q.key, q.points)).await;
    }
    let master = node(&ctx, &ctx.fan, "master").await;
    assert_eq!((master.unlocked, master.done, master.claimed), (true, true, false));
    assert_eq!(claim_tree_quest(&ctx.p, &ctx.fan, "master").await.unwrap().points, 40);
    assert_eq!(quest_board(&ctx.p, &ctx.fan).await.unwrap().points, i64::from(tree_total()));
}

/// The highest rarity pulled is read as an effects level: a legendary (the rarest) unlocks every rarity quest.
#[tokio::test]
async fn the_best_rarity_is_an_effects_level() {
    let ctx = setup().await;
    ctx.only_flags(&["purchases"]).await;
    assert_eq!(node(&ctx, &ctx.fan, "rare_pull").await.progress, 0);
    ctx.exec(&format!(r#"INSERT INTO "PityState" ("userId", "caseId", "sinceLegendary", "sinceRare") VALUES ('{}', '{}', 89, 0)"#, ctx.fan, ctx.demo.case_id)).await;
    ctx.buy(&ctx.fan, 1).await;
    assert_eq!(node(&ctx, &ctx.fan, "legendary_pull").await.progress, 4);
}
