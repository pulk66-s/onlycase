import { describe, expect, it } from "vitest";
import { checkIn, daysToGoal, goalIssue, liveStreak, reachedMilestone, streakDay } from "./streak";

describe("streakDay", () => {
  it("follows the Paris calendar, not UTC", () => {
    // 23:30 UTC on 14 October is already 15 October in Paris (UTC+2 in summer time).
    expect(streakDay(new Date("2026-10-14T23:30:00Z"))).toBe(streakDay(new Date("2026-10-15T10:00:00Z")));
    expect(streakDay(new Date("2026-10-15T21:59:00Z")) + 1).toBe(streakDay(new Date("2026-10-15T22:01:00Z")));
    // Winter time (UTC+1).
    expect(streakDay(new Date("2026-12-31T23:30:00Z"))).toBe(streakDay(new Date("2027-01-01T12:00:00Z")));
  });
});

describe("checkIn", () => {
  it("starts, continues, ignores a second check-in the same day, and restarts after a missed day", () => {
    let s = checkIn(null, 100);
    expect(s).toEqual({ current: 1, best: 1, lastDay: 100, runStartDay: 100 });
    s = checkIn(s, 101);
    s = checkIn(s, 102);
    expect(s).toEqual({ current: 3, best: 3, lastDay: 102, runStartDay: 100 });
    expect(checkIn(s, 102)).toBe(s);
    s = checkIn(s, 104);
    expect(s).toEqual({ current: 1, best: 3, lastDay: 104, runStartDay: 104 });
  });

  it("shows a broken streak as 0 until the next check-in", () => {
    const s = { current: 5, best: 5, lastDay: 100, runStartDay: 96 };
    expect(liveStreak(s, 100)).toBe(5);
    expect(liveStreak(s, 101)).toBe(5); // not checked in yet today: still alive
    expect(liveStreak(s, 102)).toBe(0);
    expect(liveStreak(null, 102)).toBe(0);
  });
});

describe("goals", () => {
  const once = { days: 7, rewardCases: 1, repeat: false };
  const every = { days: 7, rewardCases: 1, repeat: true };

  it("are reached once, or at every multiple when repeating", () => {
    expect(reachedMilestone(once, 6)).toBeNull();
    expect(reachedMilestone(once, 7)).toBe(7);
    expect(reachedMilestone(once, 20)).toBe(7);
    expect(reachedMilestone(every, 13)).toBe(7);
    expect(reachedMilestone(every, 14)).toBe(14);
  });

  it("count the check-ins left before the next reward", () => {
    expect(daysToGoal(once, 0)).toBe(7);
    expect(daysToGoal(once, 5)).toBe(2);
    expect(daysToGoal(once, 7)).toBeNull();
    expect(daysToGoal(every, 7)).toBe(7);
    expect(daysToGoal(every, 9)).toBe(5);
  });

  it("have bounded terms", () => {
    expect(goalIssue(once)).toBeNull();
    expect(goalIssue({ ...once, days: 1 })).not.toBeNull();
    expect(goalIssue({ ...once, days: 366 })).not.toBeNull();
    expect(goalIssue({ ...once, rewardCases: 0 })).not.toBeNull();
    expect(goalIssue({ ...once, rewardCases: 11 })).not.toBeNull();
  });
});
