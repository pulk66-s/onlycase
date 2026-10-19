//! Creator streaks (`src/server/streaks.ts`). A member checks in on a creator's page once a (Paris calendar) day;
//! consecutive days make a streak. The creator sets goals ("7 days in a row → 2 cases of this drop", optionally again every
//! 7 days) and a member reaching one earns a `StreakReward`: free openings of that drop. Each opening is a normal fair draw
//! recorded as a free purchase (provider "streak"). Nothing here ever costs money.

use std::collections::HashMap;

use catalog::creator::require_creator;
use chrono::NaiveDateTime;
use economy::draw::{fulfill_in_tx, STREAK_PROVIDER};
use economy::limit::assert_not_self_excluded;
use platform::db::new_id;
use platform::{vars, Error, ErrorCode, Platform, Result};
use serde::Serialize;

use crate::rules::streak::{check_in, days_to_goal, goal_issue, live_streak, reached_milestone, streak_day, GoalTerms, StreakState, MAX_ACTIVE_STREAK_GOALS};
use crate::subscriptions::OpenResult;
use crate::util::{assert_client_seed_bound, case_available, check_key, check_quantity};

/* ---------- Creator side: goals ---------- */

#[derive(Debug, Clone)]
pub struct GoalInput {
    pub case_id: String,
    pub days: i64,
    pub reward_cases: i64,
    pub repeat: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct GoalRow {
    pub id: String,
    pub creator_id: String,
    pub case_id: String,
    pub days: i32,
    pub reward_cases: i32,
    pub repeat: bool,
    pub active: bool,
}

const GOAL_COLUMNS: &str = r#""id", "creatorId", "caseId", "days", "rewardCases", "repeat", "active""#;

fn check_terms(terms: GoalTerms) -> Result<()> {
    match goal_issue(terms) {
        Some((template, vars)) => Err(Error::with_vars(ErrorCode::INVALID_INPUT, template, vars)),
        None => Ok(()),
    }
}

/// `checkOpenGoals`: two open goals of the same length would read as one: refused. And at most a handful at once.
async fn check_open_goals(p: &Platform, creator_id: &str, days: i64, except_id: Option<&str>) -> Result<()> {
    let open: Vec<i32> = sqlx::query_scalar(r#"SELECT "days" FROM "StreakGoal" WHERE "creatorId" = $1 AND "active" = true AND ($2::text IS NULL OR "id" <> $2)"#)
        .bind(creator_id)
        .bind(except_id)
        .fetch_all(&p.pool)
        .await?;
    if open.len() >= MAX_ACTIVE_STREAK_GOALS {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "You can offer at most {max} streak goals at the same time.", vars! { "max" => MAX_ACTIVE_STREAK_GOALS }));
    }
    if open.iter().any(|d| i64::from(*d) == days) {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "You already have a streak goal of {n} days.", vars! { "n" => days }));
    }
    Ok(())
}

/// `createStreakGoal`: on one of the creator's own drops.
pub async fn create_streak_goal(p: &Platform, user_id: &str, input: GoalInput) -> Result<GoalRow> {
    let creator = require_creator(p, user_id).await?;
    let case_id: Option<String> = sqlx::query_scalar(r#"SELECT c."id" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."id" = $1 AND s."creatorId" = $2"#)
        .bind(&input.case_id)
        .bind(&creator.id)
        .fetch_optional(&p.pool)
        .await?;
    let case_id = case_id.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let terms = GoalTerms { days: input.days, reward_cases: input.reward_cases, repeat: input.repeat };
    check_terms(terms)?;
    check_open_goals(p, &creator.id, terms.days, None).await?;
    Ok(sqlx::query_as(&format!(
        r#"INSERT INTO "StreakGoal" ("id", "creatorId", "caseId", "days", "rewardCases", "repeat", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING {GOAL_COLUMNS}"#
    ))
    .bind(new_id())
    .bind(&creator.id)
    .bind(&case_id)
    .bind(terms.days as i32)
    .bind(terms.reward_cases as i32)
    .bind(terms.repeat)
    .bind(p.now())
    .fetch_one(&p.pool)
    .await?)
}

async fn owned_goal(p: &Platform, user_id: &str, goal_id: &str) -> Result<GoalRow> {
    let creator = require_creator(p, user_id).await?;
    let goal: Option<GoalRow> = sqlx::query_as(&format!(r#"SELECT {GOAL_COLUMNS} FROM "StreakGoal" WHERE "id" = $1 AND "creatorId" = $2"#))
        .bind(goal_id)
        .bind(&creator.id)
        .fetch_optional(&p.pool)
        .await?;
    goal.ok_or(Error::app(ErrorCode::NOT_FOUND))
}

#[derive(Debug, Clone, Default)]
pub struct GoalUpdate {
    pub days: Option<i64>,
    pub reward_cases: Option<i64>,
    pub repeat: Option<bool>,
    pub active: Option<bool>,
}

/// `updateStreakGoal`: everything but the drop can change; rewards already earned are kept. Withdrawn goals stop rewarding.
pub async fn update_streak_goal(p: &Platform, user_id: &str, goal_id: &str, input: GoalUpdate) -> Result<()> {
    let goal = owned_goal(p, user_id, goal_id).await?;
    let terms = GoalTerms {
        days: input.days.unwrap_or(i64::from(goal.days)),
        reward_cases: input.reward_cases.unwrap_or(i64::from(goal.reward_cases)),
        repeat: input.repeat.unwrap_or(goal.repeat),
    };
    check_terms(terms)?;
    let active = input.active.unwrap_or(goal.active);
    if active {
        check_open_goals(p, &goal.creator_id, terms.days, Some(&goal.id)).await?;
    }
    sqlx::query(r#"UPDATE "StreakGoal" SET "days" = $2, "rewardCases" = $3, "repeat" = $4, "active" = $5 WHERE "id" = $1"#)
        .bind(goal_id)
        .bind(terms.days as i32)
        .bind(terms.reward_cases as i32)
        .bind(terms.repeat)
        .bind(active)
        .execute(&p.pool)
        .await?;
    Ok(())
}

/// `deleteStreakGoal`: only a goal nobody ever reached can be deleted; otherwise it is withdrawn.
pub async fn delete_streak_goal(p: &Platform, user_id: &str, goal_id: &str) -> Result<()> {
    owned_goal(p, user_id, goal_id).await?;
    let rewards: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "StreakReward" WHERE "goalId" = $1"#).bind(goal_id).fetch_one(&p.pool).await?;
    if rewards > 0 {
        return Err(Error::msg(ErrorCode::SERIES_LOCKED, "Members already reached this goal: withdraw it instead of deleting it."));
    }
    sqlx::query(r#"DELETE FROM "StreakGoal" WHERE "id" = $1"#).bind(goal_id).execute(&p.pool).await?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalCase {
    pub id: String,
    pub name: String,
    pub series_title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioGoal {
    pub id: String,
    pub days: i32,
    pub reward_cases: i32,
    pub repeat: bool,
    pub active: bool,
    pub case: GoalCase,
    pub rewarded: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioStreaks {
    pub on_streak: i64,
    pub goals: Vec<StudioGoal>,
}

/// `listCreatorStreakGoals`: the creator's goals for the studio (open first, shortest first), with how many rewards they
/// gave, and the members currently on a streak.
pub async fn list_creator_streak_goals(p: &Platform, creator_id: &str) -> Result<StudioStreaks> {
    let today = streak_day(p.now());
    #[allow(clippy::type_complexity)]
    let goals: Vec<(String, i32, i32, bool, bool, String, String, String)> = sqlx::query_as(
        r#"SELECT g."id", g."days", g."rewardCases", g."repeat", g."active", c."id", c."name", s."title"
           FROM "StreakGoal" g JOIN "Case" c ON c."id" = g."caseId" JOIN "Series" s ON s."id" = c."seriesId"
           WHERE g."creatorId" = $1 ORDER BY g."active" DESC, g."days" ASC"#,
    )
    .bind(creator_id)
    .fetch_all(&p.pool)
    .await?;
    let rewarded: HashMap<String, i64> = sqlx::query_as::<_, (String, i64)>(
        r#"SELECT r."goalId", count(*) FROM "StreakReward" r JOIN "StreakGoal" g ON g."id" = r."goalId" WHERE g."creatorId" = $1 GROUP BY r."goalId""#,
    )
    .bind(creator_id)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .collect();
    let on_streak: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "CreatorStreak" WHERE "creatorId" = $1 AND "lastDay" >= $2"#)
        .bind(creator_id)
        .bind(today - 1)
        .fetch_one(&p.pool)
        .await?;
    Ok(StudioStreaks {
        on_streak,
        goals: goals
            .into_iter()
            .map(|(id, days, reward_cases, repeat, active, case_id, name, series_title)| StudioGoal {
                rewarded: rewarded.get(&id).copied().unwrap_or(0),
                id,
                days,
                reward_cases,
                repeat,
                active,
                case: GoalCase { id: case_id, name, series_title },
            })
            .collect(),
    })
}

/* ---------- Member side ---------- */

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CaseRef {
    pub slug: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicGoal {
    pub id: String,
    pub days: i32,
    pub reward_cases: i32,
    pub repeat: bool,
    pub case: CaseRef,
    pub days_left: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyStanding {
    pub current: i32,
    pub best: i32,
    pub checked_in_today: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CreatorStreakBlock {
    pub goals: Vec<PublicGoal>,
    pub me: Option<MyStanding>,
}

/// Open goals whose drop is on sale, as (id, days, rewardCases, repeat, caseId, slug, name).
#[allow(clippy::type_complexity)]
async fn open_goals<'c>(conn: impl sqlx::PgExecutor<'c>, creator_id: &str, ordered: bool) -> Result<Vec<(String, i32, i32, bool, String, String, String)>> {
    let order = if ordered { r#"ORDER BY g."days" ASC"# } else { "" };
    Ok(sqlx::query_as(&format!(
        r#"SELECT g."id", g."days", g."rewardCases", g."repeat", c."id", c."slug", c."name"
           FROM "StreakGoal" g JOIN "Case" c ON c."id" = g."caseId" JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId"
           WHERE g."creatorId" = $1 AND g."active" = true AND c."active" = true AND s."status" = 'LIVE' AND cr."active" = true {order}"#
    ))
    .bind(creator_id)
    .fetch_all(conn)
    .await?)
}

async fn streak_row(p: &Platform, user_id: &str, creator_id: &str) -> Result<Option<StreakState>> {
    Ok(sqlx::query_as(r#"SELECT "current", "best", "lastDay", "runStartDay" FROM "CreatorStreak" WHERE "userId" = $1 AND "creatorId" = $2"#)
        .bind(user_id)
        .bind(creator_id)
        .fetch_optional(&p.pool)
        .await?)
}

/// `getCreatorStreak`: a creator's streak block for their public page: open goals, and where the viewer stands.
pub async fn get_creator_streak(p: &Platform, creator_id: &str, user_id: Option<&str>) -> Result<CreatorStreakBlock> {
    let today = streak_day(p.now());
    let goals = open_goals(&p.pool, creator_id, true).await?;
    let row = match user_id {
        Some(u) => streak_row(p, u, creator_id).await?,
        None => None,
    };
    let current = live_streak(row.as_ref(), today);
    Ok(CreatorStreakBlock {
        goals: goals
            .into_iter()
            .map(|(id, days, reward_cases, repeat, _, slug, name)| PublicGoal {
                days_left: days_to_goal(GoalTerms { days: i64::from(days), reward_cases: i64::from(reward_cases), repeat }, i64::from(current)),
                id,
                days,
                reward_cases,
                repeat,
                case: CaseRef { slug, name },
            })
            .collect(),
        me: user_id.map(|_| MyStanding { current, best: row.map_or(0, |r| r.best), checked_in_today: row.is_some_and(|r| r.last_day == today) }),
    })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EarnedReward {
    pub id: String,
    pub days: i64,
    pub cases: i32,
    pub case: CaseRef,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckInResult {
    pub current: i32,
    pub best: i32,
    pub already_checked_in: bool,
    /// Goals reached by this check-in.
    pub rewards: Vec<EarnedReward>,
}

/// `checkInStreak`: today's check-in on a creator's page: extends the member's streak (or starts a new one) and grants the
/// goals it reaches. Idempotent within a day. Lock order: CreatorStreak → StreakReward. `today` is only for the demo
/// members, which replay past days in order; members always check in today.
pub async fn check_in_streak(p: &Platform, user_id: &str, handle: &str, today: Option<i32>) -> Result<CheckInResult> {
    let today = today.unwrap_or_else(|| streak_day(p.now()));
    let creator: Option<(String, String, bool)> =
        sqlx::query_as(r#"SELECT "id", "userId", "active" FROM "Creator" WHERE "handle" = $1"#).bind(handle.to_lowercase()).fetch_optional(&p.pool).await?;
    let (creator_id, creator_user_id) = match creator {
        Some((id, owner, true)) => (id, owner),
        _ => return Err(Error::app(ErrorCode::NOT_FOUND)),
    };
    if creator_user_id == user_id {
        return Err(Error::msg(ErrorCode::OWN_CASE, "You can't keep a streak on your own page."));
    }
    let user: Option<(Option<NaiveDateTime>, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "ageVerifiedAt", "selfExcludedUntil" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let (age, excluded) = user.ok_or(Error::app(ErrorCode::UNAUTHENTICATED))?;
    p.flags.assert_age_verified(age).await?;
    assert_not_self_excluded(excluded, p.now())?;

    let mut tx = p.pool.begin().await?;
    // A new streak starts from "a long time ago", so the first check-in is day 1.
    sqlx::query(
        r#"INSERT INTO "CreatorStreak" ("id", "userId", "creatorId", "current", "best", "lastDay", "runStartDay", "updatedAt")
           VALUES ($1, $2, $3, 0, 0, 0, 0, NOW()) ON CONFLICT ("userId", "creatorId") DO NOTHING"#,
    )
    .bind(format!("st_{}", uuid::Uuid::new_v4()))
    .bind(user_id)
    .bind(&creator_id)
    .execute(&mut *tx)
    .await?;
    let row: StreakState = sqlx::query_as(r#"SELECT "current", "best", "lastDay", "runStartDay" FROM "CreatorStreak" WHERE "userId" = $1 AND "creatorId" = $2 FOR UPDATE"#)
        .bind(user_id)
        .bind(&creator_id)
        .fetch_one(&mut *tx)
        .await?;
    let next = check_in(Some(&row), today);
    let already_checked_in = row.last_day == today;
    if !already_checked_in {
        sqlx::query(r#"UPDATE "CreatorStreak" SET "current" = $3, "best" = $4, "lastDay" = $5, "runStartDay" = $6, "updatedAt" = $7 WHERE "userId" = $1 AND "creatorId" = $2"#)
            .bind(user_id)
            .bind(&creator_id)
            .bind(next.current)
            .bind(next.best)
            .bind(next.last_day)
            .bind(next.run_start_day)
            .bind(p.now())
            .execute(&mut *tx)
            .await?;
    }

    // Every open goal the run has reached and not rewarded yet (a goal added mid-run is granted as soon as it is reached).
    let goals = open_goals(&mut *tx, &creator_id, false).await?;
    let mut rewards = Vec::new();
    for (goal_id, days, reward_cases, repeat, case_id, slug, name) in goals {
        let Some(milestone) = reached_milestone(GoalTerms { days: i64::from(days), reward_cases: i64::from(reward_cases), repeat }, i64::from(next.current)) else {
            continue;
        };
        let created: Option<(String, i32)> = sqlx::query_as(
            r#"INSERT INTO "StreakReward" ("id", "userId", "goalId", "caseId", "runStartDay", "milestone", "cases", "credits", "createdAt")
               VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8) ON CONFLICT DO NOTHING RETURNING "id", "cases""#,
        )
        .bind(new_id())
        .bind(user_id)
        .bind(&goal_id)
        .bind(&case_id)
        .bind(next.run_start_day)
        .bind(milestone as i32)
        .bind(reward_cases)
        .bind(p.now())
        .fetch_optional(&mut *tx)
        .await?;
        if let Some((id, cases)) = created {
            rewards.push(EarnedReward { id, days: milestone, cases, case: CaseRef { slug, name } });
        }
    }
    tx.commit().await?;
    Ok(CheckInResult { current: next.current, best: next.best, already_checked_in, rewards })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreakCreator {
    pub handle: String,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyStreak {
    pub creator: StreakCreator,
    pub current: i32,
    pub best: i32,
    pub checked_in_today: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RewardCase {
    pub slug: String,
    pub name: String,
    pub available: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MyReward {
    pub id: String,
    pub days: i32,
    pub credits: i32,
    pub creator: StreakCreator,
    pub case: RewardCase,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MyStreaks {
    pub streaks: Vec<MyStreak>,
    pub rewards: Vec<MyReward>,
}

/// `listMyStreaks`: the member's streaks (latest first, 50 at most, creators still active) and the rewards they still
/// have to open (newest first).
pub async fn list_my_streaks(p: &Platform, user_id: &str) -> Result<MyStreaks> {
    let today = streak_day(p.now());
    #[allow(clippy::type_complexity)]
    let streaks: Vec<(i32, i32, i32, i32, String, String, bool)> = sqlx::query_as(
        r#"SELECT s."current", s."best", s."lastDay", s."runStartDay", c."handle", c."displayName", c."active"
           FROM "CreatorStreak" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE s."userId" = $1 AND s."current" > 0 ORDER BY s."lastDay" DESC LIMIT 50"#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    #[allow(clippy::type_complexity)]
    let rewards: Vec<(String, i32, i32, String, String, String, String, bool, String, bool)> = sqlx::query_as(
        r#"SELECT r."id", r."milestone", r."credits", cr."handle", cr."displayName", c."slug", c."name", c."active", s."status"::text, cr."active"
           FROM "StreakReward" r JOIN "Case" c ON c."id" = r."caseId" JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId"
           WHERE r."userId" = $1 AND r."credits" > 0 ORDER BY r."createdAt" DESC"#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(MyStreaks {
        streaks: streaks
            .into_iter()
            .filter(|s| s.6)
            .map(|(current, best, last_day, run_start_day, handle, display_name, _)| {
                let state = StreakState { current, best, last_day, run_start_day };
                MyStreak { creator: StreakCreator { handle, display_name }, current: live_streak(Some(&state), today), best, checked_in_today: last_day == today }
            })
            .collect(),
        rewards: rewards
            .into_iter()
            .map(|(id, milestone, credits, handle, display_name, slug, name, case_active, status, creator_active)| MyReward {
                id,
                days: milestone,
                credits,
                creator: StreakCreator { handle, display_name },
                case: RewardCase { slug, name, available: case_available(case_active, &status, creator_active) },
            })
            .collect(),
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StreakCredits {
    pub id: String,
    pub credits: i32,
    pub days: i32,
}

/// `streakCreditsFor`: the member's streak rewards that can open this case (oldest first), for the case page.
pub async fn streak_credits_for(p: &Platform, user_id: &str, case_id: &str) -> Result<Vec<StreakCredits>> {
    let rows: Vec<(String, i32, i32)> = sqlx::query_as(
        r#"SELECT "id", "credits", "milestone" FROM "StreakReward" WHERE "userId" = $1 AND "caseId" = $2 AND "credits" > 0 ORDER BY "createdAt" ASC"#,
    )
    .bind(user_id)
    .bind(case_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(rows.into_iter().map(|(id, credits, days)| StreakCredits { id, credits, days }).collect())
}

/// `openFromStreakReward`: opens `quantity` cases earned with a streak reward. Idempotent per key.
/// Lock order: StreakReward → Purchase → …
pub async fn open_from_streak_reward(p: &Platform, user_id: &str, reward_id: &str, quantity: i64, idempotency_key: &str) -> Result<OpenResult> {
    check_quantity(quantity)?;
    check_key(idempotency_key)?;
    if let Some(previous) = replay_opening(p, user_id, reward_id, idempotency_key).await? {
        return Ok(previous);
    }
    assert_client_seed_bound(&mut *p.pool.acquire().await?, user_id).await?;
    match open_tx(p, user_id, reward_id, quantity as i32, idempotency_key).await {
        Err(e) if e.is_unique_violation() => match replay_opening(p, user_id, reward_id, idempotency_key).await? {
            Some(again) => Ok(again),
            None => Err(e),
        },
        other => other,
    }
}

async fn open_tx(p: &Platform, user_id: &str, reward_id: &str, quantity: i32, idempotency_key: &str) -> Result<OpenResult> {
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let reward: Option<(i32, String)> = sqlx::query_as(r#"SELECT "credits", "caseId" FROM "StreakReward" WHERE "id" = $1 AND "userId" = $2 FOR UPDATE"#)
        .bind(reward_id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;
    let (credits, case_id) = reward.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let user: Option<(Option<NaiveDateTime>, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "ageVerifiedAt", "selfExcludedUntil" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&mut *tx).await?;
    let (age, excluded) = user.ok_or(Error::app(ErrorCode::UNAUTHENTICATED))?;
    p.flags.assert_age_verified(age).await?;
    assert_not_self_excluded(excluded, now)?;
    if credits < quantity {
        return Err(Error::msg(ErrorCode::NO_CREDITS, "Not enough cases left on this reward."));
    }
    let (case_active, status, creator_active): (bool, String, bool) = sqlx::query_as(
        r#"SELECT c."active", s."status"::text, cr."active" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId" WHERE c."id" = $1"#,
    )
    .bind(&case_id)
    .fetch_one(&mut *tx)
    .await?;
    if !case_available(case_active, &status, creator_active) {
        return Err(Error::app(ErrorCode::CASE_UNAVAILABLE));
    }
    sqlx::query(r#"UPDATE "StreakReward" SET "credits" = "credits" - $2 WHERE "id" = $1"#).bind(reward_id).bind(quantity).execute(&mut *tx).await?;
    let purchase_id = new_id();
    sqlx::query(
        r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "streakRewardId", "quantity", "amountCents", "provider", "idempotencyKey", "status", "paidAt", "createdAt")
           VALUES ($1, $2, $3, $4, $5, 0, $6, $7, 'PAID', $8, $8)"#,
    )
    .bind(&purchase_id)
    .bind(user_id)
    .bind(&case_id)
    .bind(reward_id)
    .bind(quantity)
    .bind(STREAK_PROVIDER)
    .bind(idempotency_key)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    let result = fulfill_in_tx(&mut tx, p, &purchase_id).await?;
    tx.commit().await?;
    Ok(OpenResult { result, credits: credits - quantity })
}

async fn replay_opening(p: &Platform, user_id: &str, reward_id: &str, idempotency_key: &str) -> Result<Option<OpenResult>> {
    let row: Option<(String, String, Option<String>)> =
        sqlx::query_as(r#"SELECT "id", "provider", "streakRewardId" FROM "Purchase" WHERE "userId" = $1 AND "idempotencyKey" = $2"#)
            .bind(user_id)
            .bind(idempotency_key)
            .fetch_optional(&p.pool)
            .await?;
    let Some((id, provider, reward)) = row else { return Ok(None) };
    if provider != STREAK_PROVIDER || reward.as_deref() != Some(reward_id) {
        return Err(Error::app(ErrorCode::IDEMPOTENCY_CONFLICT));
    }
    let mut tx = p.pool.begin().await?;
    let result = fulfill_in_tx(&mut tx, p, &id).await?;
    tx.commit().await?;
    let credits: i32 = sqlx::query_scalar(r#"SELECT "credits" FROM "StreakReward" WHERE "id" = $1"#).bind(reward_id).fetch_one(&p.pool).await?;
    Ok(Some(OpenResult { result, credits }))
}
