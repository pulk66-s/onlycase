//! Beta quests (`src/server/quests.ts`; the catalogue and the balance are in [`crate::rules::quests`]). Progress is read
//! from what the member did during the period; a claim adds a QUEST row to the beta score ledger, whose (reason,
//! sourceId) is unique per member, period and quest.

use std::collections::{HashMap, HashSet};

use chrono::NaiveDateTime;
use draw_engine::rarity::{fx_level, parse_tiers};
use economy::draw::SHARDS_PROVIDER;
use platform::db::new_id;
use platform::time::iso;
use platform::{Error, ErrorCode, Flag, Platform, Result};
use serde::Serialize;
use serde_json::Value;

use crate::beta_score::beta_ranking;
use crate::rules::quests::{
    current_period, level_of, parse_quest_source, paris_day_start, quest_source_id, quests_for, tree_source_id, tree_total, Level, Period, QuestDef, QuestPeriod,
    TreeQuest, QUEST_TREE,
};
use crate::rules::streak::streak_day;

/// A period's time window: [start of its first Paris day, its end).
struct Window {
    gte: NaiveDateTime,
    lt: NaiveDateTime,
}

fn window_of(p: &Period) -> Window {
    Window { gte: paris_day_start(p.first_day), lt: p.ends_at }
}

/// Prisma's `startsWith`: `LIKE 'prefix%'` (no escaping, as Prisma generates it).
fn starts_with(prefix: &str) -> String {
    format!("{prefix}%")
}

/// `claimedKeys`: the quest claims of a period, the keys already paid.
async fn claimed_keys(p: &Platform, user_id: &str, period: &Period) -> Result<HashSet<String>> {
    let rows: Vec<String> = sqlx::query_scalar(r#"SELECT "sourceId" FROM "BetaPoint" WHERE "userId" = $1 AND "reason" = 'QUEST' AND "sourceId" LIKE $2"#)
        .bind(user_id)
        .bind(starts_with(&format!("{user_id}:{}:", period.key)))
        .fetch_all(&p.pool)
        .await?;
    Ok(rows.iter().filter_map(|s| parse_quest_source(s).map(|q| q.key)).collect())
}

/// Rarity keys of each case's collection.
async fn tiers_of(p: &Platform, case_ids: Vec<String>) -> Result<HashMap<String, Vec<String>>> {
    let cases: Vec<(String, Value)> =
        sqlx::query_as(r#"SELECT c."id", s."rarities" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."id" = ANY($1)"#).bind(&case_ids).fetch_all(&p.pool).await?;
    cases.into_iter().map(|(id, raw)| Ok((id, parse_tiers(&raw)?.into_iter().map(|t| t.key).collect()))).collect()
}

/// `rarePulls`: draws of the third rarity of their collection or rarer.
async fn rare_pulls(p: &Platform, user_id: &str, w: &Window) -> Result<i64> {
    let groups: Vec<(String, String, i64)> = sqlx::query_as(
        r#"SELECT "caseId", "rarity", count(*) FROM "Opening" WHERE "userId" = $1 AND "createdAt" >= $2 AND "createdAt" < $3 GROUP BY "caseId", "rarity""#,
    )
    .bind(user_id)
    .bind(w.gte)
    .bind(w.lt)
    .fetch_all(&p.pool)
    .await?;
    if groups.is_empty() {
        return Ok(0);
    }
    let mut ids: Vec<String> = groups.iter().map(|g| g.0.clone()).collect();
    ids.dedup();
    let tiers = tiers_of(p, ids).await?;
    Ok(groups.iter().filter(|(case_id, rarity, _)| tiers.get(case_id).and_then(|t| t.iter().position(|k| k == rarity)).is_some_and(|i| i >= 2)).map(|g| g.2).sum())
}

async fn creators_opened(p: &Platform, user_id: &str, w: &Window) -> Result<i64> {
    Ok(sqlx::query_scalar(
        r#"SELECT count(DISTINCT s."creatorId") FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId"
           WHERE c."id" IN (SELECT "caseId" FROM "Opening" WHERE "userId" = $1 AND "createdAt" >= $2 AND "createdAt" < $3)"#,
    )
    .bind(user_id)
    .bind(w.gte)
    .bind(w.lt)
    .fetch_one(&p.pool)
    .await?)
}

/// `activeDays`: days of the week (Paris) with at least one daily quest claimed.
async fn active_days(p: &Platform, user_id: &str, period: &Period) -> Result<i64> {
    let rows: Vec<String> = sqlx::query_scalar(
        r#"SELECT "sourceId" FROM "BetaPoint" WHERE "userId" = $1 AND "reason" = 'QUEST' AND "sourceId" LIKE $2 AND "createdAt" >= $3"#,
    )
    .bind(user_id)
    .bind(starts_with(&format!("{user_id}:d")))
    .bind(paris_day_start(period.first_day))
    .fetch_all(&p.pool)
    .await?;
    let days: HashSet<i64> = rows
        .iter()
        .filter_map(|s| parse_quest_source(s).map(|q| q.day))
        .filter(|d| *d >= i64::from(period.first_day) && *d <= i64::from(period.last_day))
        .collect();
    Ok(days.len() as i64)
}

async fn count(p: &Platform, sql: &str, user_id: &str, w: Option<&Window>) -> Result<i64> {
    let q = sqlx::query_scalar(sql).bind(user_id);
    let q = match w {
        Some(w) => q.bind(w.gte).bind(w.lt),
        None => q,
    };
    Ok(q.fetch_one(&p.pool).await?)
}

/// `measure`: how far the member got on one metric over the period.
pub async fn measure(p: &Platform, metric: &str, user_id: &str, period: &Period) -> Result<i64> {
    let w = window_of(period);
    let win = r#""createdAt" >= $2 AND "createdAt" < $3"#;
    match metric {
        "visit" => Ok(1),
        "openings" => count(p, &format!(r#"SELECT count(*) FROM "Opening" WHERE "userId" = $1 AND {win}"#), user_id, Some(&w)).await,
        "newPhotos" => count(p, &format!(r#"SELECT count(*) FROM "Opening" WHERE "userId" = $1 AND {win} AND "isNew" = true"#), user_id, Some(&w)).await,
        "rarePulls" => rare_pulls(p, user_id, &w).await,
        "creators" => creators_opened(p, user_id, &w).await,
        "checkIn" => Ok(sqlx::query_scalar(r#"SELECT count(*) FROM "CreatorStreak" WHERE "userId" = $1 AND "lastDay" = $2"#)
            .bind(user_id)
            .bind(streak_day(p.now()))
            .fetch_one(&p.pool)
            .await?),
        "streak5" => Ok(sqlx::query_scalar(r#"SELECT count(*) FROM "CreatorStreak" WHERE "userId" = $1 AND "current" >= 5 AND "lastDay" >= $2 AND "lastDay" <= $3"#)
            .bind(user_id)
            .bind(period.first_day)
            .bind(period.last_day)
            .fetch_one(&p.pool)
            .await?),
        "decrafts" => count(p, &format!(r#"SELECT count(*) FROM "ShardTransaction" WHERE "userId" = $1 AND "reason" = 'DECRAFT' AND {win}"#), user_id, Some(&w)).await,
        "crafts" => count(
            p,
            &format!(r#"SELECT count(*) FROM "Purchase" WHERE "userId" = $1 AND "provider" = '{SHARDS_PROVIDER}' AND "status" IN ('PAID', 'FULFILLED') AND {win}"#),
            user_id,
            Some(&w),
        )
        .await,
        "messages" => count(p, &format!(r#"SELECT count(*) FROM "Message" WHERE "senderId" = $1 AND {win}"#), user_id, Some(&w)).await,
        "tradeOffers" => count(p, &format!(r#"SELECT count(*) FROM "TradeOffer" WHERE "senderId" = $1 AND {win}"#), user_id, Some(&w)).await,
        "tradesDone" => count(
            p,
            r#"SELECT count(*) FROM "TradeOffer" WHERE "status" = 'ACCEPTED' AND "closedAt" >= $2 AND "closedAt" < $3 AND ("senderId" = $1 OR "recipientId" = $1)"#,
            user_id,
            Some(&w),
        )
        .await,
        "completions" => count(p, r#"SELECT count(*) FROM "SeriesCompletion" WHERE "userId" = $1 AND "completedAt" >= $2 AND "completedAt" < $3"#, user_id, Some(&w)).await,
        "feedback" => count(p, &format!(r#"SELECT count(*) FROM "Feedback" WHERE "userId" = $1 AND {win}"#), user_id, Some(&w)).await,
        "featureRequests" => count(p, &format!(r#"SELECT count(*) FROM "FeatureRequest" WHERE "userId" = $1 AND {win}"#), user_id, Some(&w)).await,
        "activeDays" => active_days(p, user_id, period).await,
        other => Err(Error::internal(format!("unknown quest metric {other}"))),
    }
}

/// One quest of the day or the week, with the member's progress.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct QuestState {
    pub key: &'static str,
    pub period: QuestPeriod,
    pub metric: &'static str,
    pub title: &'static str,
    pub icon: &'static str,
    pub target: i64,
    pub points: i32,
    pub progress: i64,
    pub done: bool,
    pub claimed: bool,
}

struct PeriodQuests {
    period: Period,
    quests: Vec<QuestState>,
}

/// `periodQuests`: a period's quests with the member's progress on each.
async fn period_quests(p: &Platform, user_id: &str, period: QuestPeriod, now: NaiveDateTime) -> Result<PeriodQuests> {
    let current = current_period(period, now);
    let flags: HashMap<Flag, bool> = p.flags.state().await?.into_iter().collect();
    let defs: Vec<QuestDef> = quests_for(period, current.first_day, |f| flags.get(&f).copied().unwrap_or(f.default_enabled()));
    let claimed = claimed_keys(p, user_id, &current).await?;
    let mut progress = Vec::with_capacity(defs.len());
    for q in &defs {
        progress.push(if q.metric == "sweep" { 0 } else { measure(p, q.metric, user_id, &current).await? });
    }
    let quests = defs
        .iter()
        .enumerate()
        .map(|(i, q)| {
            let value = if q.metric == "sweep" { defs.iter().filter(|d| d.metric != "sweep" && claimed.contains(d.key)).count() as i64 } else { progress[i] };
            QuestState {
                key: q.key,
                period,
                metric: q.metric,
                title: q.title,
                icon: q.icon,
                target: q.target,
                points: q.points,
                progress: value.min(q.target),
                done: value >= q.target,
                claimed: claimed.contains(q.key),
            }
        })
        .collect();
    Ok(PeriodQuests { period: current, quests })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct QuestStreak {
    pub days: i64,
    pub today: bool,
}

/// `questStreak`: consecutive days (up to today, or yesterday while today's quests aren't claimed yet) with a daily quest claimed.
async fn quest_streak(p: &Platform, user_id: &str) -> Result<QuestStreak> {
    let rows: Vec<String> = sqlx::query_scalar(
        r#"SELECT "sourceId" FROM "BetaPoint" WHERE "userId" = $1 AND "reason" = 'QUEST' AND "sourceId" LIKE $2 ORDER BY "createdAt" DESC LIMIT 2000"#,
    )
    .bind(user_id)
    .bind(starts_with(&format!("{user_id}:d")))
    .fetch_all(&p.pool)
    .await?;
    let days: HashSet<i64> = rows.iter().filter_map(|s| parse_quest_source(s).map(|q| q.day)).collect();
    let today = i64::from(streak_day(p.now()));
    let mut day = if days.contains(&today) { today } else { today - 1 };
    let mut run = 0;
    while days.contains(&day) {
        run += 1;
        day -= 1;
    }
    Ok(QuestStreak { days: run, today: days.contains(&today) })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodBoard {
    pub ends_at: String,
    pub quests: Vec<QuestState>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TreeBoard {
    pub total: i32,
    pub quests: Vec<TreeQuestState>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestBoard {
    pub points: i64,
    pub from_quests: i64,
    pub level: Level,
    pub rank: Option<usize>,
    pub participants: usize,
    pub streak: QuestStreak,
    pub claimable: usize,
    pub daily: PeriodBoard,
    pub weekly: PeriodBoard,
    pub tree: TreeBoard,
}

/// `questBoard`: the member's quests of the day and of the week, the tree, their beta level, rank and quest streak.
pub async fn quest_board(p: &Platform, user_id: &str) -> Result<QuestBoard> {
    let now = p.now();
    let daily = period_quests(p, user_id, QuestPeriod::Daily, now).await?;
    let weekly = period_quests(p, user_id, QuestPeriod::Weekly, now).await?;
    let tree = tree_quests(p, user_id).await?;
    let ranking = beta_ranking(p).await?;
    let mine: Vec<(String, Option<i64>)> =
        sqlx::query_as(r#"SELECT "reason"::text, SUM("points")::bigint FROM "BetaPoint" WHERE "userId" = $1 GROUP BY "reason""#).bind(user_id).fetch_all(&p.pool).await?;
    let streak = quest_streak(p, user_id).await?;
    let points: i64 = mine.iter().map(|r| r.1.unwrap_or(0)).sum();
    let from_quests = mine.iter().find(|r| r.0 == "QUEST").and_then(|r| r.1).unwrap_or(0);
    let claimable = daily.quests.iter().map(|q| (q.done, q.claimed)).chain(weekly.quests.iter().map(|q| (q.done, q.claimed))).chain(tree.iter().map(|q| (q.done, q.claimed))).filter(|(d, c)| *d && !*c).count();
    Ok(QuestBoard {
        points,
        from_quests,
        level: level_of(points),
        rank: ranking.rank_of(user_id),
        participants: ranking.participants(),
        streak,
        claimable,
        daily: PeriodBoard { ends_at: iso::format(&daily.period.ends_at), quests: daily.quests },
        weekly: PeriodBoard { ends_at: iso::format(&weekly.period.ends_at), quests: weekly.quests },
        tree: TreeBoard { total: tree_total(), quests: tree },
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Claimed {
    pub points: i32,
}

/// `claimQuest`: claims a finished quest; another period's, unfinished or already claimed pays nothing.
pub async fn claim_quest(p: &Platform, user_id: &str, period: QuestPeriod, key: &str) -> Result<Claimed> {
    let PeriodQuests { period: current, quests } = period_quests(p, user_id, period, p.now()).await?;
    let q = quests.iter().find(|x| x.key == key).ok_or_else(|| Error::msg(ErrorCode::NOT_FOUND, "This quest is over: a new one has started."))?;
    if !q.done {
        return Err(Error::msg(ErrorCode::QUEST_NOT_DONE, "This quest isn't finished yet."));
    }
    Ok(Claimed { points: award(p, user_id, &current, q).await? })
}

async fn insert_quest_point(p: &Platform, user_id: &str, source_id: &str, points: i32) -> Result<i32> {
    let created = sqlx::query(
        r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points", "createdAt") VALUES ($1, $2, 'QUEST', $3, $4, $5) ON CONFLICT DO NOTHING"#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(source_id)
    .bind(points)
    .bind(p.now())
    .execute(&p.pool)
    .await?;
    Ok(if created.rows_affected() > 0 { points } else { 0 })
}

/// `award`: pays a quest once: the points it added (0 when it was already claimed).
async fn award(p: &Platform, user_id: &str, period: &Period, q: &QuestState) -> Result<i32> {
    insert_quest_point(p, user_id, &quest_source_id(user_id, &period.key, q.key), q.points).await
}

/// `claimAllQuests`: every finished quest of the day and the week, then the sweep bonus of a period whose quests are
/// now all in, then down the tree until nothing is left to claim.
pub async fn claim_all_quests(p: &Platform, user_id: &str) -> Result<Claimed> {
    let mut total = 0;
    for period in [QuestPeriod::Daily, QuestPeriod::Weekly] {
        let PeriodQuests { period: current, quests } = period_quests(p, user_id, period, p.now()).await?;
        let others: Vec<&QuestState> = quests.iter().filter(|q| q.metric != "sweep").collect();
        for q in &others {
            if q.done && !q.claimed {
                total += award(p, user_id, &current, q).await?;
            }
        }
        if let Some(sweep) = quests.iter().find(|q| q.metric == "sweep") {
            if !sweep.claimed && others.iter().all(|q| q.done) {
                total += award(p, user_id, &current, sweep).await?;
            }
        }
    }
    loop {
        let ready: Vec<TreeQuestState> = tree_quests(p, user_id).await?.into_iter().filter(|q| q.done && !q.claimed).collect();
        if ready.is_empty() {
            break;
        }
        for q in &ready {
            total += award_tree(p, user_id, q).await?;
        }
    }
    Ok(Claimed { points: total })
}

/* ---------- Quest tree ---------- */

/// `bestRarity`: the highest rarity the member ever pulled, as an effects level.
async fn best_rarity(p: &Platform, user_id: &str) -> Result<i64> {
    let groups: Vec<(String, String)> =
        sqlx::query_as(r#"SELECT "caseId", "rarity" FROM "Opening" WHERE "userId" = $1 GROUP BY "caseId", "rarity""#).bind(user_id).fetch_all(&p.pool).await?;
    if groups.is_empty() {
        return Ok(0);
    }
    let mut ids: Vec<String> = groups.iter().map(|g| g.0.clone()).collect();
    ids.sort();
    ids.dedup();
    let tiers = tiers_of(p, ids).await?;
    Ok(groups
        .iter()
        .map(|(case_id, rarity)| {
            let keys = tiers.get(case_id).cloned().unwrap_or_default();
            keys.iter().position(|k| k == rarity).map_or(0, |i| i64::from(fx_level(i, keys.len())))
        })
        .max()
        .unwrap_or(0)
        .max(0))
}

/// `measureAllTime`: how far the member got on one tree metric, over their whole history.
pub async fn measure_all_time(p: &Platform, metric: &str, user_id: &str) -> Result<i64> {
    let sql = match metric {
        "bestRarity" => return best_rarity(p, user_id).await,
        "openings" => r#"SELECT count(*) FROM "Opening" WHERE "userId" = $1"#,
        "photos" => r#"SELECT count(*) FROM "InventoryItem" WHERE "userId" = $1 AND "quantity" > 0"#,
        "decrafts" => r#"SELECT count(*) FROM "ShardTransaction" WHERE "userId" = $1 AND "reason" = 'DECRAFT'"#,
        "crafts" => r#"SELECT count(*) FROM "Purchase" WHERE "userId" = $1 AND "provider" = 'shards' AND "status" IN ('PAID', 'FULFILLED')"#,
        "messages" => r#"SELECT count(*) FROM "Message" m JOIN "Conversation" c ON c."id" = m."conversationId" WHERE m."senderId" = $1 AND c."userId" = $1"#,
        "tradesDone" => r#"SELECT count(*) FROM "TradeOffer" WHERE "status" = 'ACCEPTED' AND ("senderId" = $1 OR "recipientId" = $1)"#,
        "completions" => r#"SELECT count(*) FROM "SeriesCompletion" WHERE "userId" = $1"#,
        "feedback" => r#"SELECT count(*) FROM "Feedback" WHERE "userId" = $1"#,
        "featureRequests" => r#"SELECT count(*) FROM "FeatureRequest" WHERE "userId" = $1"#,
        "bestStreak" => r#"SELECT COALESCE(MAX("best"), 0)::bigint FROM "CreatorStreak" WHERE "userId" = $1"#,
        "subscriptions" => r#"SELECT count(*) FROM "Subscription" WHERE "userId" = $1 AND "currentPeriodStart" IS NOT NULL"#,
        "referrals" => r#"SELECT count(*) FROM "Referral" WHERE "referrerId" = $1"#,
        "ratedFeedback" => r#"SELECT count(*) FROM "BetaPoint" WHERE "userId" = $1 AND "reason" = 'FEEDBACK'"#,
        "acceptedFeatures" => r#"SELECT count(*) FROM "BetaPoint" WHERE "userId" = $1 AND "reason" = 'FEATURE_ACCEPTED'"#,
        other => return Err(Error::internal(format!("unknown tree metric {other}"))),
    };
    count(p, sql, user_id, None).await
}

/// A quest of the tree with the member's progress: unlocked once every quest it requires is claimed.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TreeQuestState {
    #[serde(flatten)]
    pub quest: TreeQuest,
    pub progress: i64,
    pub unlocked: bool,
    pub done: bool,
    pub claimed: bool,
}

impl std::ops::Deref for TreeQuestState {
    type Target = TreeQuest;
    fn deref(&self) -> &TreeQuest {
        &self.quest
    }
}

/// `treeQuests`.
pub async fn tree_quests(p: &Platform, user_id: &str) -> Result<Vec<TreeQuestState>> {
    let mut metrics: Vec<&str> = Vec::new();
    for q in &QUEST_TREE {
        if q.metric != "unlocked" && !metrics.contains(&q.metric) {
            metrics.push(q.metric);
        }
    }
    let mut value: HashMap<&str, i64> = HashMap::new();
    for m in metrics {
        value.insert(m, measure_all_time(p, m, user_id).await?);
    }
    let prefix = format!("{user_id}:t:");
    let rows: Vec<String> = sqlx::query_scalar(r#"SELECT "sourceId" FROM "BetaPoint" WHERE "userId" = $1 AND "reason" = 'QUEST' AND "sourceId" LIKE $2"#)
        .bind(user_id)
        .bind(starts_with(&prefix))
        .fetch_all(&p.pool)
        .await?;
    // `sourceId.slice(prefix.length)`.
    let claimed: HashSet<String> = rows.iter().map(|s| s.get(prefix.len()..).unwrap_or("").to_string()).collect();
    Ok(QUEST_TREE
        .iter()
        .map(|q| {
            let unlocked = q.requires.iter().all(|k| claimed.contains(*k));
            let v = if q.metric == "unlocked" { i64::from(unlocked) } else { value.get(q.metric).copied().unwrap_or(0) };
            TreeQuestState { quest: q.clone(), progress: v.min(q.target), unlocked, done: unlocked && v >= q.target, claimed: claimed.contains(q.key) }
        })
        .collect())
}

async fn award_tree(p: &Platform, user_id: &str, q: &TreeQuestState) -> Result<i32> {
    insert_quest_point(p, user_id, &tree_source_id(user_id, q.key), q.points).await
}

/// `claimTreeQuest`: it must be unlocked (the quests it requires claimed) and done. A second claim is a no-op.
pub async fn claim_tree_quest(p: &Platform, user_id: &str, key: &str) -> Result<Claimed> {
    let q = tree_quests(p, user_id).await?.into_iter().find(|x| x.key == key).ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if !q.unlocked {
        return Err(Error::msg(ErrorCode::QUEST_NOT_DONE, "Claim the quests it requires first."));
    }
    if !q.done {
        return Err(Error::msg(ErrorCode::QUEST_NOT_DONE, "This quest isn't finished yet."));
    }
    Ok(Claimed { points: award_tree(p, user_id, &q).await? })
}
