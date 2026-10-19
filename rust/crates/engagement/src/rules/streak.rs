//! Creator streaks (`src/lib/streak.ts`). A member checks in on a creator's page once a day; consecutive days make a
//! streak. Days are Europe/Paris calendar days, counted as days since 1970-01-01, so "today" flips at midnight in France.

use chrono::NaiveDateTime;
use chrono_tz::Europe::Paris;
use platform::Vars;

pub const STREAK_DAYS_MIN: i64 = 2;
pub const STREAK_DAYS_MAX: i64 = 365;
pub const STREAK_REWARD_MIN: i64 = 1;
pub const STREAK_REWARD_MAX: i64 = 10;
/// Goals a creator can offer at the same time.
pub const MAX_ACTIVE_STREAK_GOALS: usize = 5;

/// `streakDay(at)`: the Paris calendar day of `at` (UTC), as a day number.
pub fn streak_day(at: NaiveDateTime) -> i32 {
    let local = at.and_utc().with_timezone(&Paris).date_naive();
    (local - chrono::NaiveDate::from_ymd_opt(1970, 1, 1).expect("epoch")).num_days() as i32
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub struct StreakState {
    pub current: i32,
    pub best: i32,
    pub last_day: i32,
    pub run_start_day: i32,
}

/// `liveStreak`: a run whose last check-in is older than yesterday is broken (0).
pub fn live_streak(s: Option<&StreakState>, today: i32) -> i32 {
    match s {
        Some(s) if s.last_day >= today - 1 => s.current,
        _ => 0,
    }
}

/// `checkIn`: the state after a check-in on `today`. Checking in twice the same day changes nothing.
pub fn check_in(s: Option<&StreakState>, today: i32) -> StreakState {
    if let Some(s) = s.filter(|s| s.last_day == today) {
        return *s;
    }
    let continues = s.is_some_and(|s| s.last_day == today - 1);
    let current = if continues { s.unwrap().current + 1 } else { 1 };
    StreakState {
        current,
        best: s.map_or(0, |s| s.best).max(current),
        last_day: today,
        run_start_day: if continues { s.unwrap().run_start_day } else { today },
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GoalTerms {
    pub days: i64,
    pub reward_cases: i64,
    pub repeat: bool,
}

/// `reachedMilestone`: the goal's length for a one-off goal, the last multiple of it for a repeating one.
pub fn reached_milestone(goal: GoalTerms, current: i64) -> Option<i64> {
    if current < goal.days {
        return None;
    }
    Some(if goal.repeat { (current / goal.days) * goal.days } else { goal.days })
}

/// `daysToGoal`: check-ins still needed for the next reward of a goal, from a live streak of `current` days.
pub fn days_to_goal(goal: GoalTerms, current: i64) -> Option<i64> {
    if !goal.repeat {
        return if current >= goal.days { None } else { Some(goal.days - current) };
    }
    Some((current / goal.days + 1) * goal.days - current)
}

/// `goalIssue`: the first problem with a goal's terms, as an English template and its values.
pub fn goal_issue(g: GoalTerms) -> Option<(&'static str, Vars)> {
    if g.days < STREAK_DAYS_MIN || g.days > STREAK_DAYS_MAX {
        return Some(("A streak goal lasts between {min} and {max} days.", Vars::new().with("min", STREAK_DAYS_MIN).with("max", STREAK_DAYS_MAX)));
    }
    if g.reward_cases < STREAK_REWARD_MIN || g.reward_cases > STREAK_REWARD_MAX {
        return Some(("A streak goal gives between {min} and {max} cases.", Vars::new().with("min", STREAK_REWARD_MIN).with("max", STREAK_REWARD_MAX)));
    }
    None
}
