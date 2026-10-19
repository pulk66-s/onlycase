/**
 * Golden vectors for the Rust port of the engagement rules (src/lib/streak.ts, quests.ts, referral.ts), computed by the
 * TypeScript code itself. Run from the repository root: `npx tsx rust/tools/engagement-golden.ts`
 * (rewrites rust/crates/engagement/tests/golden.json).
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { FLAG_KEYS, type FlagKey } from "../../src/lib/flags";
import {
  currentPeriod, levelOf, parisDayStart, parseQuestSource, parseTreeSource, questsFor, questSourceId, TREE_TOTAL, treeSourceId, weekStart,
} from "../../src/lib/quests";
import { newReferralCode, normalizeReferralCode } from "../../src/lib/referral";
import { checkIn, daysToGoal, goalIssue, liveStreak, reachedMilestone, streakDay, type StreakState } from "../../src/lib/streak";

const instants = [
  "2026-10-14T21:59:59.999Z", "2026-10-14T22:00:00.000Z", "2026-10-14T23:30:00Z", "2026-10-15T10:00:00Z", "2026-10-25T00:30:00Z",
  "2026-10-25T01:00:00Z", "2026-10-25T22:59:59.999Z", "2026-10-25T23:00:00Z", "2026-03-28T22:59:00Z", "2026-03-28T23:00:00Z",
  "2026-03-29T00:59:00Z", "2026-03-29T01:00:00Z", "2026-03-29T21:59:59.999Z", "2026-03-29T22:00:00Z", "2026-12-31T22:59:59.999Z",
  "2026-12-31T23:00:00Z", "2027-01-01T12:00:00Z", "1970-01-01T00:00:00Z", "2024-02-29T23:30:00Z", "2030-06-30T21:59:00Z",
];
const streakDays = instants.map((at) => ({ at, day: streakDay(new Date(at)) }));

const states: (StreakState | null)[] = [null, { current: 3, best: 5, lastDay: 100, runStartDay: 98 }, { current: 1, best: 1, lastDay: 99, runStartDay: 99 }];
const checkIns = [];
const lives = [];
for (const s of states) {
  for (const today of [98, 99, 100, 101, 102, 150]) {
    checkIns.push({ state: s, today, next: checkIn(s, today) });
    lives.push({ state: s, today, live: liveStreak(s, today) });
  }
}

const goals = [];
for (const days of [1, 2, 3, 7, 10, 365, 366]) {
  for (const rewardCases of [0, 1, 10, 11]) {
    for (const repeat of [false, true]) {
      const g = { days, rewardCases, repeat };
      const issue = goalIssue(g);
      goals.push({
        goal: g,
        issue: issue && { template: issue[0], vars: issue[1] },
        milestones: [0, 1, 2, 6, 7, 13, 14, 20, 21, 400].map((current) => ({ current, milestone: days > 0 ? reachedMilestone(g, current) : null, left: days > 0 ? daysToGoal(g, current) : null })),
      });
    }
  }
}

const flagSets: Record<string, FlagKey[]> = {
  all: [...FLAG_KEYS],
  none: [],
  feedback: ["feedback"],
  purchases: ["purchases"],
  noTrading: FLAG_KEYS.filter((f) => f !== "trading"),
  feedbackFeatures: ["feedback", "featureRequests"],
};
const draws = [];
for (const [name, on] of Object.entries(flagSets)) {
  for (let day = 20_000; day < 20_070; day++) {
    for (const period of ["daily", "weekly"] as const) {
      draws.push({ flags: name, period, firstDay: day, quests: questsFor({ period, firstDay: day }, (f) => on.includes(f)).map((q) => ({ key: q.key, target: q.target })) });
    }
  }
}

const days = [0, 1, 6, 7, 20_000, 20_386, 20_387, 20_388, 20_540, 20_541, 20_542, 20_738, 21_000];
const dayStarts = days.map((day) => ({ day, start: parisDayStart(day).toISOString(), weekStart: weekStart(day) }));
const periods = instants.flatMap((at) => (["daily", "weekly"] as const).map((period) => {
  const p = currentPeriod(period, new Date(at));
  return { at, period, key: p.key, firstDay: p.firstDay, lastDay: p.lastDay, endsAt: p.endsAt.toISOString() };
}));

const levels = [0, 1, 19, 20, 35, 49, 50, 99, 100, 1529, 1530, 1879, 1880, 2229, 2230, 5000].map((points) => ({ points, level: levelOf(points) }));

const sources = [
  questSourceId("cuid123", "d20377", "visit"), questSourceId("u", "w19998", "regular"), treeSourceId("cuid123", "first_case"), "feedback-id",
  "a:b:d5:visit", ":d5:visit", "d5:visit", "x:d:visit", "x:d5:", "x:e5:visit", "x:d5:vi-sit", "x:t:key", ":t:key", "t:key", "x:t:", "x:t:k-y", "x:y:t:abc",
  "uuid-with-dashes:d0042:open3", "x:dé5:visit", "x:d5:é",
].map((sourceId) => ({ sourceId, quest: parseQuestSource(sourceId), tree: parseTreeSource(sourceId) }));

const codes = ["  abcd2345 ", "ABCD2345", "abcd2346", "ABCD234", "ABCD23450", "OOOOOOOO", "ZZZZZZZZ", "ß2345678", "", null].map((raw) => ({ raw, code: normalizeReferralCode(raw) }));
const byteSets = [[0, 1, 2, 3, 4, 5, 6, 7], [30, 31, 32, 62, 255, 254, 128, 93], [9, 9, 9, 9, 9, 9, 9, 9]];
const newCodes = byteSets.map((bytes) => ({ bytes, code: newReferralCode(() => Uint8Array.from(bytes)) }));

const out = fileURLToPath(new URL("../crates/engagement/tests/golden.json", import.meta.url));
writeFileSync(out, JSON.stringify({ streakDays, checkIns, lives, goals, draws, dayStarts, periods, levels, sources, codes, newCodes, treeTotal: TREE_TOTAL }) + "\n");
console.log(`wrote ${out}: ${draws.length} draws, ${goals.length} goals, ${periods.length} periods`);
