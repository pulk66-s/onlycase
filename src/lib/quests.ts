import type { FlagKey } from "./flags";
import { streakDay } from "./streak";

/**
 * Beta quests: daily and weekly goals that earn beta points (on top of the hand-rated contributions, see beta-score.ts), and the
 * levels the beta score climbs through. Shared by the server (which measures progress and awards the points) and the quests page.
 *
 * Progress is measured from what the member already did (openings, trades, check-ins…): nothing is tracked on the side. Each
 * quest pays once per period, when the member claims it. Days are Europe/Paris calendar days (as for streaks), weeks start on Monday.
 *
 * Balance: play money is unlimited during the beta, so volume can never be what pays. Quests are capped per period and stay
 * small next to the contributions: a full day of quests is worth less than one "Useful" report, a full week about two of them.
 */

export type QuestPeriod = "daily" | "weekly";

/** What a quest counts. Each one is measured over the quest's period only. */
export type QuestMetric =
  | "visit" // claiming it is the action: come by once a day
  | "openings" // cases opened (each draw of a ×10 counts)
  | "newPhotos" // photos discovered (first copy)
  | "rarePulls" // draws of the third rarity of the collection or rarer ("Rare" with the default rarities)
  | "creators" // different creators whose cases were opened
  | "checkIn" // a check-in on a creator's page today
  | "streak5" // a live streak of 5 days or more with a creator
  | "decrafts" // photos whose spare copies were turned back into shards
  | "crafts" // cases opened with shards
  | "messages" // messages sent
  | "tradeOffers" // trade offers proposed
  | "tradesDone" // trades accepted (either side)
  | "completions" // collections completed
  | "feedback" // bug reports or ideas sent
  | "featureRequests" // feature requests suggested
  | "activeDays" // days of the week with at least one daily quest claimed
  | "sweep"; // the period's other quests, claimed

export type QuestDef = {
  key: string;
  period: QuestPeriod;
  metric: QuestMetric;
  target: number;
  points: number;
  /** English title (translated in the UI); {n} is the target. */
  title: string;
  icon: string;
  /** Only offered while this feature is on. */
  flag?: FlagKey;
};

/** Always offered, every day / every week. */
const FIXED: QuestDef[] = [
  { key: "visit", period: "daily", metric: "visit", target: 1, points: 1, title: "Come by today", icon: "👋" },
  { key: "regular", period: "weekly", metric: "activeDays", target: 5, points: 10, title: "Claim a daily quest on {n} different days", icon: "📅" },
];

/** Daily pool: DAILY_PICKS of them are drawn each day, the same for everyone. */
const DAILY_POOL: QuestDef[] = [
  { key: "open3", period: "daily", metric: "openings", target: 3, points: 2, title: "Open {n} cases", icon: "📦", flag: "purchases" },
  { key: "open10", period: "daily", metric: "openings", target: 10, points: 3, title: "Open {n} cases", icon: "📦", flag: "purchases" },
  { key: "new2", period: "daily", metric: "newPhotos", target: 2, points: 2, title: "Discover {n} new photos", icon: "✨", flag: "purchases" },
  { key: "checkin", period: "daily", metric: "checkIn", target: 1, points: 2, title: "Check in on a creator's page", icon: "🔥", flag: "streaks" },
  { key: "decraft1", period: "daily", metric: "decrafts", target: 1, points: 2, title: "Decraft a spare copy", icon: "♻️", flag: "decraft" },
  { key: "craft1", period: "daily", metric: "crafts", target: 1, points: 3, title: "Open a case with your shards", icon: "✦", flag: "craft" },
  { key: "message1", period: "daily", metric: "messages", target: 1, points: 2, title: "Send a message to a creator", icon: "💬", flag: "messaging" },
  { key: "offer1", period: "daily", metric: "tradeOffers", target: 1, points: 3, title: "Propose a trade", icon: "🔁", flag: "trading" },
];

/** Weekly pool: WEEKLY_PICKS of them are drawn each week. */
const WEEKLY_POOL: QuestDef[] = [
  { key: "open50", period: "weekly", metric: "openings", target: 50, points: 8, title: "Open {n} cases", icon: "📦", flag: "purchases" },
  { key: "rare3", period: "weekly", metric: "rarePulls", target: 3, points: 8, title: "Pull {n} Rare photos or better", icon: "💎", flag: "purchases" },
  { key: "creators3", period: "weekly", metric: "creators", target: 3, points: 8, title: "Open cases from {n} different creators", icon: "🧭", flag: "purchases" },
  { key: "complete1", period: "weekly", metric: "completions", target: 1, points: 15, title: "Complete a collection", icon: "🏅", flag: "purchases" },
  { key: "streak5", period: "weekly", metric: "streak5", target: 1, points: 10, title: "Reach a 5-day streak with a creator", icon: "🔥", flag: "streaks" },
  { key: "decraft10", period: "weekly", metric: "decrafts", target: 10, points: 6, title: "Decraft spare copies of {n} photos", icon: "♻️", flag: "decraft" },
  { key: "trades2", period: "weekly", metric: "tradesDone", target: 2, points: 10, title: "Complete {n} trades", icon: "🤝", flag: "trading" },
  { key: "feedback1", period: "weekly", metric: "feedback", target: 1, points: 5, title: "Send a bug report or an idea", icon: "🐞", flag: "feedback" },
  { key: "feature1", period: "weekly", metric: "featureRequests", target: 1, points: 5, title: "Suggest a feature on the board", icon: "💡", flag: "featureRequests" },
];

/** Paid on top once every other quest of the period is claimed. */
const SWEEPS: QuestDef[] = [
  { key: "sweep", period: "daily", metric: "sweep", target: 0, points: 3, title: "Claim all of today's quests", icon: "🎯" },
  { key: "sweep", period: "weekly", metric: "sweep", target: 0, points: 10, title: "Claim all of this week's quests", icon: "🏆" },
];

export const DAILY_PICKS = 3;
export const WEEKLY_PICKS = 3;

const DAY_MS = 86_400_000;

/** A period: its key (stored with the claims), its Paris-day bounds and the instant it ends. */
export type Period = { period: QuestPeriod; key: string; firstDay: number; lastDay: number; endsAt: Date };

/** The Monday (Paris day number) of the week of `day`. 1970-01-01, day 0, was a Thursday. */
export const weekStart = (day: number) => day - ((day + 3) % 7);

/** The instant a Paris calendar day starts (midnight in Paris: 22:00 or 23:00 UTC the day before). */
export function parisDayStart(day: number): Date {
  for (const hours of [1, 2]) {
    const at = new Date(day * DAY_MS - hours * 3_600_000);
    if (streakDay(at) === day && streakDay(new Date(at.getTime() - 1)) === day - 1) return at;
  }
  return new Date(day * DAY_MS);
}

export function currentPeriod(period: QuestPeriod, now: Date = new Date()): Period {
  const today = streakDay(now);
  const firstDay = period === "daily" ? today : weekStart(today);
  const lastDay = period === "daily" ? today : firstDay + 6;
  return { period, key: `${period === "daily" ? "d" : "w"}${firstDay}`, firstDay, lastDay, endsAt: parisDayStart(lastDay + 1) };
}

/** A small deterministic generator, so the day's quests are the same for every member and every instance. */
function seeded(seed: number) {
  let s = seed >>> 0 || 1;
  return () => { s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return s / 2 ** 32; };
}

/**
 * The quests of a period: the fixed one, a draw from the pool (among the features that are on), then the sweep bonus.
 * Two consecutive days never draw from the same sequence, but the same day always gives the same quests.
 */
export function questsFor(p: Pick<Period, "period" | "firstDay">, enabled: (flag: FlagKey) => boolean): QuestDef[] {
  const pool = (p.period === "daily" ? DAILY_POOL : WEEKLY_POOL).filter((q) => !q.flag || enabled(q.flag));
  const rand = seeded(p.firstDay * 7919 + (p.period === "daily" ? 1 : 2));
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  // Two quests counting the same thing (open 3 / open 10) would be done by the same action: keep the first of each metric.
  const picked: QuestDef[] = [];
  for (const q of shuffled) {
    if (picked.length >= (p.period === "daily" ? DAILY_PICKS : WEEKLY_PICKS)) break;
    if (!picked.some((x) => x.metric === q.metric)) picked.push(q);
  }
  const fixed = FIXED.filter((q) => q.period === p.period);
  const sweep = SWEEPS.find((q) => q.period === p.period)!;
  const quests = [...fixed, ...picked];
  return [...quests, { ...sweep, target: quests.length }];
}

/** Every quest that can be offered, by period and key (to name a claim in the points history). */
export const QUEST_CATALOG: QuestDef[] = [...FIXED, ...DAILY_POOL, ...WEEKLY_POOL, ...SWEEPS];

/** A claim's ledger source: unique per member, period and quest, so a quest never pays twice. */
export const questSourceId = (userId: string, periodKey: string, questKey: string) => `${userId}:${periodKey}:${questKey}`;
export function parseQuestSource(sourceId: string): { period: QuestPeriod; day: number; key: string } | null {
  const m = /:([dw])(\d+):(\w+)$/.exec(sourceId);
  return m ? { period: m[1] === "d" ? "daily" : "weekly", day: Number(m[2]), key: m[3] } : null;
}

/* Levels ------------------------------------------------------------------------------------------------------------------ */

/** Beta points needed to reach each level (level 1 = 0 points), then +LEVEL_STEP_AFTER per level past the list. */
const LEVEL_THRESHOLDS = [0, 20, 50, 100, 170, 260, 380, 530, 720, 950, 1220, 1530];
const LEVEL_STEP_AFTER = 350;
const LEVEL_TITLES = ["Newcomer", "Explorer", "Tester", "Bug hunter", "Sharp eye", "Pathfinder", "Veteran", "Expert", "Elite", "Master", "Legend", "Mythic"];

export const levelThreshold = (level: number) =>
  level <= LEVEL_THRESHOLDS.length ? LEVEL_THRESHOLDS[level - 1] : LEVEL_THRESHOLDS.at(-1)! + (level - LEVEL_THRESHOLDS.length) * LEVEL_STEP_AFTER;

export type Level = { level: number; title: string; points: number; from: number; to: number; progress: number };

/** Where a score stands: its level, that level's title, and how far it is to the next one (progress from 0 to 1). */
export function levelOf(points: number): Level {
  let level = 1;
  while (points >= levelThreshold(level + 1)) level++;
  const from = levelThreshold(level), to = levelThreshold(level + 1);
  return { level, title: LEVEL_TITLES[Math.min(level, LEVEL_TITLES.length) - 1], points, from, to, progress: (points - from) / (to - from) };
}

/** Every level title, for the rules (and the translation tests). */
export const LEVELS = LEVEL_TITLES.map((title, i) => ({ level: i + 1, title, from: levelThreshold(i + 1) }));
