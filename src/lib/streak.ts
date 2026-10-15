/**
 * Creator streaks, shared between the server and the UI. A member checks in on a creator's page once a day; consecutive days
 * make a streak. The creator sets goals ("7 days in a row → 2 free cases of this drop") and the member earns them on the way.
 * Days are Europe/Paris calendar days, counted as days since 1970-01-01, so "today" flips at midnight in France.
 */

export const STREAK_DAYS_MIN = 2;
export const STREAK_DAYS_MAX = 365;
export const STREAK_REWARD_MIN = 1;
export const STREAK_REWARD_MAX = 10;
/** Goals a creator can offer at the same time. */
export const MAX_ACTIVE_STREAK_GOALS = 5;

const DAY_MS = 86_400_000;
const PARIS = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" });

/** The Paris calendar day of `at`, as a day number. */
export function streakDay(at: Date = new Date()): number {
  return Math.round(Date.parse(`${PARIS.format(at)}T00:00:00Z`) / DAY_MS);
}

export type StreakState = { current: number; best: number; lastDay: number; runStartDay: number };

/** The streak as it stands on `today`: a run whose last check-in is older than yesterday is broken (0). */
export function liveStreak(s: StreakState | null, today: number): number {
  return s && s.lastDay >= today - 1 ? s.current : 0;
}

/** The state after a check-in on `today`. Checking in twice the same day changes nothing. */
export function checkIn(s: StreakState | null, today: number): StreakState {
  if (s && s.lastDay === today) return s;
  const continues = !!s && s.lastDay === today - 1;
  const current = continues ? s.current + 1 : 1;
  return { current, best: Math.max(s?.best ?? 0, current), lastDay: today, runStartDay: continues ? s.runStartDay : today };
}

export type GoalTerms = { days: number; rewardCases: number; repeat: boolean };

/**
 * The milestone of a goal reached by a run of `current` days, or null: the goal's length for a one-off goal, the last multiple of
 * it for a repeating one (7, 14, 21… for "every 7 days"). One reward per goal, run and milestone.
 */
export function reachedMilestone(goal: GoalTerms, current: number): number | null {
  if (current < goal.days) return null;
  return goal.repeat ? Math.floor(current / goal.days) * goal.days : goal.days;
}

/** Check-ins still needed for the next reward of a goal not earned yet, from a live streak of `current` days; null when none is left. */
export function daysToGoal(goal: GoalTerms, current: number): number | null {
  if (!goal.repeat) return current >= goal.days ? null : goal.days - current;
  return (Math.floor(current / goal.days) + 1) * goal.days - current;
}

/** The first problem with a goal's terms, as an English template and its values, or null. */
export function goalIssue(g: GoalTerms): [string, Record<string, string | number>] | null {
  if (!Number.isInteger(g.days) || g.days < STREAK_DAYS_MIN || g.days > STREAK_DAYS_MAX) {
    return ["A streak goal lasts between {min} and {max} days.", { min: STREAK_DAYS_MIN, max: STREAK_DAYS_MAX }];
  }
  if (!Number.isInteger(g.rewardCases) || g.rewardCases < STREAK_REWARD_MIN || g.rewardCases > STREAK_REWARD_MAX) {
    return ["A streak goal gives between {min} and {max} cases.", { min: STREAK_REWARD_MIN, max: STREAK_REWARD_MAX }];
  }
  return null;
}
