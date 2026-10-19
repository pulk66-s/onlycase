//! # Feature: creator streaks
//!
//! A member checks in on a creator's page once a (Paris) day; consecutive days make a streak, broken by a missed day.
//! The creator sets goals ("3 days in a row → 2 cases of this drop", optionally repeating) — bounded terms, one per
//! length, five at once — and a member reaching one earns a reward once per run (again on a new run, at every multiple
//! for a repeating goal). Rewards open as free, fair draws that are not sales, idempotently. Goals can be withdrawn, and
//! deleted only while nobody reached them. One's own page, an unverified age or a self-exclusion refuse the check-in.
//!
//! ## What is tested
//! `streaks::*` (src/streaks.rs). Port of every test of `src/server/streaks.test.ts`, plus every branch of the TS.
//!
//! ## How
//! The demo collection of `lunarivera`; the clock is frozen at noon in Paris (2026-10-15T10:00Z) and moved day by day,
//! like `vi.setSystemTime` in the TS test.

mod common;

use chrono::Duration;
use common::{code, iso, key, setup, Ctx};
use engagement::streaks::*;
use platform::ErrorCode;

const HANDLE: &str = "lunarivera";

/// Moves the clock to noon (Paris) `n` days after the start of the test.
fn on_day(ctx: &Ctx, n: i64) {
    ctx.at(iso("2026-10-15T10:00:00Z") + Duration::days(n));
}

async fn start() -> Ctx {
    let ctx = setup().await;
    on_day(&ctx, 0);
    ctx
}

async fn goal(ctx: &Ctx, days: i64, reward_cases: i64, repeat: bool) -> Result<GoalRow, platform::Error> {
    create_streak_goal(&ctx.p, &ctx.demo.creator_user_id, GoalInput { case_id: ctx.demo.case_id.clone(), days, reward_cases, repeat }).await
}

async fn check(ctx: &Ctx, user: &str) -> CheckInResult {
    check_in_streak(&ctx.p, user, HANDLE, None).await.unwrap()
}

/* ---------- goals ---------- */

/// On the creator's own drops, bounded terms (2–365 days, 1–10 cases), one per length, five at once.
#[tokio::test]
async fn goals_are_bounded_one_per_length_five_at_once() {
    let ctx = start().await;
    let g = goal(&ctx, 3, 2, false).await.unwrap();
    assert_eq!((g.days, g.reward_cases, g.repeat, g.active), (3, 2, false, true));
    assert_eq!(code(goal(&ctx, 3, 2, false).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(goal(&ctx, 1, 2, false).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(goal(&ctx, 10, 11, false).await), ErrorCode::INVALID_INPUT);
    for days in [7, 14, 30, 60] {
        goal(&ctx, days, 1, false).await.unwrap();
    }
    assert_eq!(code(goal(&ctx, 90, 1, false).await), ErrorCode::INVALID_INPUT);

    let other = ctx.other_creator("_o").await;
    let foreign = create_streak_goal(&ctx.p, &other.creator_user_id, GoalInput { case_id: ctx.demo.case_id.clone(), days: 5, reward_cases: 1, repeat: false }).await;
    assert_eq!(code(foreign), ErrorCode::NOT_FOUND);
    assert_eq!(code(create_streak_goal(&ctx.p, &ctx.fan, GoalInput { case_id: ctx.demo.case_id.clone(), days: 5, reward_cases: 1, repeat: false }).await), ErrorCode::CREATOR_REQUIRED);
}

/// Withdrawn goals disappear from the page; a reached goal can't be deleted, an unused one can; the studio counts
/// rewards and members on a streak.
#[tokio::test]
async fn goals_are_withdrawn_and_deleted_only_while_nobody_reached_them() {
    let ctx = start().await;
    let g = goal(&ctx, 2, 2, false).await.unwrap();
    check(&ctx, &ctx.fan).await;
    on_day(&ctx, 1);
    check(&ctx, &ctx.fan).await;
    assert_eq!(code(delete_streak_goal(&ctx.p, &ctx.demo.creator_user_id, &g.id).await), ErrorCode::SERIES_LOCKED);
    update_streak_goal(&ctx.p, &ctx.demo.creator_user_id, &g.id, GoalUpdate { active: Some(false), ..Default::default() }).await.unwrap();
    assert!(get_creator_streak(&ctx.p, &ctx.demo.creator_id, Some(&ctx.fan)).await.unwrap().goals.is_empty());
    let unused = goal(&ctx, 5, 1, false).await.unwrap();
    delete_streak_goal(&ctx.p, &ctx.demo.creator_user_id, &unused.id).await.unwrap();

    let studio = list_creator_streak_goals(&ctx.p, &ctx.demo.creator_id).await.unwrap();
    assert_eq!(studio.on_streak, 1);
    assert_eq!(studio.goals.len(), 1);
    assert_eq!((studio.goals[0].id.as_str(), studio.goals[0].rewarded, studio.goals[0].active), (g.id.as_str(), 1, false));
}

/// An edit is checked like a creation (terms, same length as another open goal), reopening checks the open goals, and
/// someone else's goal is not found.
#[tokio::test]
async fn goal_edits_are_checked() {
    let ctx = start().await;
    let creator = ctx.demo.creator_user_id.clone();
    let a = goal(&ctx, 3, 1, false).await.unwrap();
    let b = goal(&ctx, 5, 1, false).await.unwrap();
    assert_eq!(code(update_streak_goal(&ctx.p, &creator, &b.id, GoalUpdate { days: Some(3), ..Default::default() }).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(update_streak_goal(&ctx.p, &creator, &b.id, GoalUpdate { reward_cases: Some(0), ..Default::default() }).await), ErrorCode::INVALID_INPUT);
    update_streak_goal(&ctx.p, &creator, &b.id, GoalUpdate { days: Some(4), repeat: Some(true), ..Default::default() }).await.unwrap();
    let (days, repeat): (i32, bool) = sqlx::query_as(r#"SELECT "days", "repeat" FROM "StreakGoal" WHERE "id" = $1"#).bind(&b.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((days, repeat), (4, true));
    // Its own length doesn't count against itself.
    update_streak_goal(&ctx.p, &creator, &a.id, GoalUpdate { days: Some(3), ..Default::default() }).await.unwrap();
    update_streak_goal(&ctx.p, &creator, &a.id, GoalUpdate { active: Some(false), ..Default::default() }).await.unwrap();
    goal(&ctx, 3, 2, false).await.unwrap();
    assert_eq!(code(update_streak_goal(&ctx.p, &creator, &a.id, GoalUpdate { active: Some(true), ..Default::default() }).await), ErrorCode::INVALID_INPUT);
    let other = ctx.other_creator("_o").await;
    assert_eq!(code(update_streak_goal(&ctx.p, &other.creator_user_id, &a.id, GoalUpdate::default()).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(delete_streak_goal(&ctx.p, &other.creator_user_id, &a.id).await), ErrorCode::NOT_FOUND);
}

/* ---------- check-ins ---------- */

/// Consecutive days, once a day, broken after a missed day (shown as 0 until the next check-in).
#[tokio::test]
async fn check_ins_count_consecutive_days() {
    let ctx = start().await;
    let r = check(&ctx, &ctx.fan).await;
    assert_eq!((r.current, r.already_checked_in), (1, false));
    let r = check(&ctx, &ctx.fan).await;
    assert_eq!((r.current, r.already_checked_in), (1, true));
    on_day(&ctx, 1);
    let r = check(&ctx, &ctx.fan).await;
    assert_eq!((r.current, r.best), (2, 2));
    let me = get_creator_streak(&ctx.p, &ctx.demo.creator_id, Some(&ctx.fan)).await.unwrap().me.unwrap();
    assert_eq!(me, MyStanding { current: 2, best: 2, checked_in_today: true });
    on_day(&ctx, 3);
    let me = get_creator_streak(&ctx.p, &ctx.demo.creator_id, Some(&ctx.fan)).await.unwrap().me.unwrap();
    assert_eq!(me, MyStanding { current: 0, best: 2, checked_in_today: false });
    let r = check(&ctx, &ctx.fan).await;
    assert_eq!((r.current, r.best), (1, 2));
}

/// A goal is granted once per run (not on a replay the same day, not the day after), and again on a new run.
#[tokio::test]
async fn a_goal_is_granted_once_per_run() {
    let ctx = start().await;
    goal(&ctx, 3, 2, false).await.unwrap();
    for d in [0, 1] {
        on_day(&ctx, d);
        assert!(check(&ctx, &ctx.fan).await.rewards.is_empty());
    }
    on_day(&ctx, 2);
    let reached = check(&ctx, &ctx.fan).await;
    assert_eq!(reached.rewards.len(), 1);
    assert_eq!((reached.rewards[0].days, reached.rewards[0].cases, reached.rewards[0].case.name.as_str()), (3, 2, "Case Golden Hour"));
    assert!(check(&ctx, &ctx.fan).await.rewards.is_empty());
    on_day(&ctx, 3);
    assert!(check(&ctx, &ctx.fan).await.rewards.is_empty());
    for d in [5, 6, 7] {
        on_day(&ctx, d);
        check(&ctx, &ctx.fan).await;
    }
    assert_eq!(ctx.count("StreakReward", "").await, 2);
}

/// A repeating goal is granted at every multiple of its length.
#[tokio::test]
async fn a_repeating_goal_is_granted_at_every_multiple() {
    let ctx = start().await;
    goal(&ctx, 2, 1, true).await.unwrap();
    for d in 0..6 {
        on_day(&ctx, d);
        check(&ctx, &ctx.fan).await;
    }
    let milestones: Vec<i32> = sqlx::query_scalar(r#"SELECT "milestone" FROM "StreakReward" ORDER BY "milestone""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(milestones, vec![2, 4, 6]);
}

/// A goal added mid-run is granted as soon as it is reached, even by a second check-in the same day.
#[tokio::test]
async fn a_goal_added_mid_run_is_granted_at_once() {
    let ctx = start().await;
    check(&ctx, &ctx.fan).await;
    on_day(&ctx, 1);
    check(&ctx, &ctx.fan).await;
    goal(&ctx, 2, 1, false).await.unwrap();
    let r = check(&ctx, &ctx.fan).await;
    assert!(r.already_checked_in);
    assert_eq!(r.rewards.len(), 1);
}

/// Goals of a drop off sale are neither shown nor granted.
#[tokio::test]
async fn goals_of_a_drop_off_sale_are_not_granted() {
    let ctx = start().await;
    goal(&ctx, 2, 1, false).await.unwrap();
    ctx.exec(r#"UPDATE "Case" SET "active" = false"#).await;
    check(&ctx, &ctx.fan).await;
    on_day(&ctx, 1);
    assert!(check(&ctx, &ctx.fan).await.rewards.is_empty());
    assert!(get_creator_streak(&ctx.p, &ctx.demo.creator_id, None).await.unwrap().goals.is_empty());
}

/// Refused on one's own page, for an unverified age, while self-excluded; an unknown or inactive creator is not found;
/// the handle is matched case-insensitively.
#[tokio::test]
async fn check_ins_are_refused_when_they_must_be() {
    let ctx = start().await;
    assert_eq!(code(check_in_streak(&ctx.p, &ctx.demo.creator_user_id, HANDLE, None).await), ErrorCode::OWN_CASE);
    let minor = ctx.member("m@test.local", "minor", false).await;
    assert_eq!(code(check_in_streak(&ctx.p, &minor, HANDLE, None).await), ErrorCode::AGE_NOT_VERIFIED);
    assert_eq!(check_in_streak(&ctx.p, &ctx.fan, "LunaRivera", None).await.unwrap().current, 1);
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() + interval '1 day' WHERE "id" = '{}'"#, ctx.fan)).await;
    on_day(&ctx, 0);
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = '2026-10-16T00:00:00' WHERE "id" = '{}'"#, ctx.fan)).await;
    assert_eq!(code(check_in_streak(&ctx.p, &ctx.fan, HANDLE, None).await), ErrorCode::SELF_EXCLUDED);
    assert_eq!(code(check_in_streak(&ctx.p, &ctx.fan, "nobody", None).await), ErrorCode::NOT_FOUND);
    ctx.exec(r#"UPDATE "Creator" SET "active" = false"#).await;
    let other = ctx.member("o@test.local", "other", true).await;
    assert_eq!(code(check_in_streak(&ctx.p, &other, HANDLE, None).await), ErrorCode::NOT_FOUND);
}

/// Demo members replay past days: an explicit `today` is used instead of the clock.
#[tokio::test]
async fn an_explicit_day_replays_past_days() {
    let ctx = start().await;
    let today = engagement::rules::streak::streak_day(ctx.p.now());
    check_in_streak(&ctx.p, &ctx.fan, HANDLE, Some(today - 2)).await.unwrap();
    check_in_streak(&ctx.p, &ctx.fan, HANDLE, Some(today - 1)).await.unwrap();
    assert_eq!(check_in_streak(&ctx.p, &ctx.fan, HANDLE, Some(today)).await.unwrap().current, 3);
}

/// The public block: open goals shortest first with the check-ins left for the viewer; no standing when signed out.
#[tokio::test]
async fn the_public_block_shows_open_goals_and_the_viewer() {
    let ctx = start().await;
    goal(&ctx, 7, 1, false).await.unwrap();
    goal(&ctx, 3, 2, true).await.unwrap();
    check(&ctx, &ctx.fan).await;
    let block = get_creator_streak(&ctx.p, &ctx.demo.creator_id, Some(&ctx.fan)).await.unwrap();
    assert_eq!(block.goals.iter().map(|g| (g.days, g.days_left)).collect::<Vec<_>>(), vec![(3, Some(2)), (7, Some(6))]);
    assert_eq!(block.goals[0].case.slug, ctx.demo.case_slug);
    assert!(get_creator_streak(&ctx.p, &ctx.demo.creator_id, None).await.unwrap().me.is_none());
}

/* ---------- rewards ---------- */

async fn earn(ctx: &Ctx) -> String {
    goal(ctx, 2, 3, false).await.unwrap();
    check(ctx, &ctx.fan).await;
    on_day(ctx, 1);
    check(ctx, &ctx.fan).await.rewards[0].id.clone()
}

/// Free, fair draws that are not sales, idempotent per key, never beyond the credits; someone else's reward does not
/// exist for them.
#[tokio::test]
async fn rewards_open_as_free_fair_draws() {
    let ctx = start().await;
    let id = earn(&ctx).await;
    assert_eq!(streak_credits_for(&ctx.p, &ctx.fan, &ctx.demo.case_id).await.unwrap(), vec![StreakCredits { id: id.clone(), credits: 3, days: 2 }]);
    let k = key();
    let a = open_from_streak_reward(&ctx.p, &ctx.fan, &id, 2, &k).await.unwrap();
    let b = open_from_streak_reward(&ctx.p, &ctx.fan, &id, 2, &k).await.unwrap();
    assert_eq!(a.credits, 1);
    assert_eq!(a.result.openings.iter().map(|o| o.nonce).collect::<Vec<_>>(), b.result.openings.iter().map(|o| o.nonce).collect::<Vec<_>>());
    assert_eq!(ctx.count("Opening", "").await, 2);
    assert_eq!(ctx.count("Purchase", &format!(r#""streakRewardId" = '{id}' AND "amountCents" = 0 AND "provider" = 'streak' AND "status" = 'FULFILLED'"#)).await, 1);
    assert_eq!(ctx.count("Invoice", "").await, 0);
    assert_eq!(code(open_from_streak_reward(&ctx.p, &ctx.fan, &id, 2, &key()).await), ErrorCode::NO_CREDITS);
    let other = ctx.member("x@test.local", "xother", true).await;
    assert_eq!(code(open_from_streak_reward(&ctx.p, &other, &id, 1, &key()).await), ErrorCode::NOT_FOUND);
}

/// Quantity 1–10, a valid key, a client seed, the drop on sale, the age and no self-exclusion; a key of another opening
/// is a conflict.
#[tokio::test]
async fn reward_openings_check_their_inputs() {
    let ctx = start().await;
    let id = earn(&ctx).await;
    assert_eq!(code(open_from_streak_reward(&ctx.p, &ctx.fan, &id, 0, &key()).await), ErrorCode::INVALID_QUANTITY);
    assert_eq!(code(open_from_streak_reward(&ctx.p, &ctx.fan, &id, 1, "bad").await), ErrorCode::IDEMPOTENCY_CONFLICT);
    let k = key();
    open_from_streak_reward(&ctx.p, &ctx.fan, &id, 1, &k).await.unwrap();
    let id2 = {
        goal(&ctx, 4, 1, false).await.unwrap();
        for d in [2, 3] {
            on_day(&ctx, d);
            check(&ctx, &ctx.fan).await;
        }
        sqlx::query_scalar::<_, String>(r#"SELECT "id" FROM "StreakReward" WHERE "milestone" = 4"#).fetch_one(ctx.pool()).await.unwrap()
    };
    assert_eq!(code(open_from_streak_reward(&ctx.p, &ctx.fan, &id2, 1, &k).await), ErrorCode::IDEMPOTENCY_CONFLICT);
    ctx.exec(r#"UPDATE "Case" SET "active" = false"#).await;
    assert_eq!(code(open_from_streak_reward(&ctx.p, &ctx.fan, &id, 1, &key()).await), ErrorCode::CASE_UNAVAILABLE);
    ctx.exec(r#"UPDATE "Case" SET "active" = true"#).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = '2027-01-01' WHERE "id" = '{}'"#, ctx.fan)).await;
    assert_eq!(code(open_from_streak_reward(&ctx.p, &ctx.fan, &id, 1, &key()).await), ErrorCode::SELF_EXCLUDED);
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = NULL, "ageVerifiedAt" = NULL WHERE "id" = '{}'"#, ctx.fan)).await;
    assert_eq!(code(open_from_streak_reward(&ctx.p, &ctx.fan, &id, 1, &key()).await), ErrorCode::AGE_NOT_VERIFIED);
    ctx.exec(&format!(r#"UPDATE "ServerSeed" SET "clientSeed" = NULL WHERE "userId" = '{}'"#, ctx.fan)).await;
    assert_eq!(code(open_from_streak_reward(&ctx.p, &ctx.fan, &id, 1, &key()).await), ErrorCode::CLIENT_SEED_REQUIRED);
}

/// The profile lists the live streaks and the rewards left to open.
#[tokio::test]
async fn rewards_and_streaks_are_listed_on_the_profile() {
    let ctx = start().await;
    let id = earn(&ctx).await;
    let mine = list_my_streaks(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!(mine.streaks.len(), 1);
    assert_eq!((mine.streaks[0].creator.handle.as_str(), mine.streaks[0].current, mine.streaks[0].best, mine.streaks[0].checked_in_today), (HANDLE, 2, 2, true));
    assert_eq!(mine.rewards.len(), 1);
    assert_eq!((mine.rewards[0].id.as_str(), mine.rewards[0].days, mine.rewards[0].credits, mine.rewards[0].case.available), (id.as_str(), 2, 3, true));
    assert_eq!(mine.rewards[0].case.name, "Case Golden Hour");
    // A creator switched off disappears from the streaks (the rewards stay, marked unavailable).
    ctx.exec(r#"UPDATE "Creator" SET "active" = false"#).await;
    let mine = list_my_streaks(&ctx.p, &ctx.fan).await.unwrap();
    assert!(mine.streaks.is_empty());
    assert!(!mine.rewards[0].case.available);
}
