/**
 * « Top créateurs » (Explorer), the rules shared by the server and the UI. Creators are ranked only on what members do:
 * collections completed, favourites, collectors. Never on money: no purchase, opening, subscription, amount or éclats is
 * read to rank them (a test scans this file and src/server/top-creators.ts for it).
 */

export const TOP_TABS = ["collected", "liked", "new"] as const;
export type TopTab = (typeof TOP_TABS)[number];
export const TOP_PERIODS = ["7d", "30d", "all"] as const;
export type TopPeriod = (typeof TOP_PERIODS)[number];

/** Days covered by a period (null: since the launch). */
export const PERIOD_DAYS: Record<TopPeriod, number | null> = { "7d": 7, "30d": 30, all: null };
/** A creator is ranked only with at least this many distinct fans in the tab's metric. */
export const MIN_FANS = 3;
/** « Nouveaux talents »: creators who joined less than this many days ago. */
export const NEW_CREATOR_DAYS = 90;
/** Under this many creators ranked, no podium: the « Pas encore assez d'activité » state and the « À découvrir » list. */
export const LOW_DATA_UNDER = 3;
/** The ranking is computed again every day at this hour, Paris time. */
export const REFRESH_HOUR = 6;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Shown before the demo creators' names (src/lib/demo.ts): neither part of their initials nor of their alphabetical order. */
const BOT = "[Bot] ";
const unprefixed = (name: string) => (name.startsWith(BOT) ? name.slice(BOT.length) : name);

/** Lower case without accents: the order of names, identical in the Rust port (like the Explorer search). */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** By code points (as Rust compares strings), not by UTF-16 units: the same order for characters above U+FFFF. */
function cmp(a: string, b: string) {
  const x = Array.from(a, (c) => c.codePointAt(0)!), y = Array.from(b, (c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return x.length - y.length;
}
const byText = (a: string, b: string) => cmp(fold(a), fold(b)) || cmp(a, b);

/** Alphabetical order of creators: display name (without « [Bot] »), then handle. */
export const byCreatorName = (a: { displayName: string; handle: string }, b: { displayName: string; handle: string }) =>
  byText(unprefixed(a.displayName), unprefixed(b.displayName)) || cmp(a.handle, b.handle);

/** The avatar's initials: the first letter or digit of the first two words of the name (« Maëlle Surf » → « MS »). */
export function initialsOf(displayName: string, handle: string) {
  const name = unprefixed(displayName);
  const letters = name.split(/\s+/u).map((w) => w.match(/[\p{L}\p{N}]/u)?.[0]).filter((c): c is string => !!c);
  const out = letters.slice(0, 2).join("") || Array.from(handle).slice(0, 2).join("");
  return out.toUpperCase();
}

const PARIS = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });

/** The Paris date and hour of `ms`. */
function parisParts(ms: number) {
  const p = Object.fromEntries(PARIS.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: Math.round(Date.parse(`${p.year}-${p.month}-${p.day}T00:00:00Z`) / DAY_MS), hour: Number(p.hour) };
}

/** The instant of `REFRESH_HOUR`:00 in Paris on Paris day `day` (days since 1970-01-01). */
export function parisRefreshAt(day: number) {
  for (const offset of [1, 2]) {
    const at = day * DAY_MS + (REFRESH_HOUR - offset) * HOUR_MS;
    const p = parisParts(at);
    if (p.day === day && p.hour === REFRESH_HOUR) return new Date(at);
  }
  return new Date(day * DAY_MS + REFRESH_HOUR * HOUR_MS);
}

/** The latest daily refresh time (6 h, Paris) at or before `now`: a ranking computed before it is out of date. */
export function lastRefreshAt(now: Date) {
  const today = parisRefreshAt(parisParts(now.getTime()).day);
  return today.getTime() <= now.getTime() ? today : parisRefreshAt(parisParts(now.getTime()).day - 1);
}

/** A creator that can be listed (active, with a collection on sale), and their count in one tab and period. */
export type TopCandidate = { id: string; handle: string; displayName: string; createdAt: Date; seriesCount: number };
export type TopScore = { value: number; fans: number };

export type TopRow = { rank: number; handle: string; displayName: string; initials: string; value: number; seriesCount: number; joinedDaysAgo: number };
export type TopOther = { handle: string; displayName: string; initials: string; seriesCount: number; isNew: boolean };
export type TopRanking = { ranked: TopRow[]; discover: TopOther[]; lowData: boolean };

const daysSince = (at: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - at.getTime()) / DAY_MS));
export const isNewCreator = (createdAt: Date, now: Date) => now.getTime() - createdAt.getTime() < NEW_CREATOR_DAYS * DAY_MS;

/**
 * One list: the candidates with at least `MIN_FANS` distinct fans, highest count first, ties in alphabetical order. With
 * fewer than `LOW_DATA_UNDER` ranked, `lowData` and `discover`: the other candidates (only new ones in « Nouveaux talents »)
 * in alphabetical order, without a rank.
 */
export function rankCreators(tab: TopTab, candidates: TopCandidate[], scores: Map<string, TopScore>, now: Date): TopRanking {
  const pool = tab === "new" ? candidates.filter((c) => isNewCreator(c.createdAt, now)) : candidates;
  const ranked = pool
    .filter((c) => (scores.get(c.id)?.fans ?? 0) >= MIN_FANS && (scores.get(c.id)?.value ?? 0) > 0)
    .sort((a, b) => scores.get(b.id)!.value - scores.get(a.id)!.value || byCreatorName(a, b))
    .map((c, i) => ({
      rank: i + 1, handle: c.handle, displayName: c.displayName, initials: initialsOf(c.displayName, c.handle),
      value: scores.get(c.id)!.value, seriesCount: c.seriesCount, joinedDaysAgo: daysSince(c.createdAt, now),
    }));
  const lowData = ranked.length < LOW_DATA_UNDER;
  const inRanking = new Set(ranked.map((r) => r.handle));
  const discover = !lowData ? [] : pool
    .filter((c) => !inRanking.has(c.handle))
    .sort(byCreatorName)
    .map((c) => ({ handle: c.handle, displayName: c.displayName, initials: initialsOf(c.displayName, c.handle), seriesCount: c.seriesCount, isNew: isNewCreator(c.createdAt, now) }));
  return { ranked, discover, lowData };
}
