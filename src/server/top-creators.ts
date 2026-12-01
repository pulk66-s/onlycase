import { z } from "zod";
import {
  lastRefreshAt, MIN_FANS, NEW_CREATOR_DAYS, PERIOD_DAYS, rankCreators, REFRESH_HOUR, TOP_PERIODS, TOP_TABS,
  type TopCandidate, type TopPeriod, type TopRanking, type TopScore, type TopTab,
} from "@/lib/top-creators";
import { prisma } from "./db";

/*
 * « Top créateurs » (`GET /api/top-creators`): three rankings of the creators, each over 7 days, 30 days or since the launch.
 *
 * - « Les plus collectionnés »: collections completed (SeriesCompletion.completedAt) on the creator's series.
 * - « Coups de cœur »: distinct members who starred one of the creator's cases (Favourite.createdAt).
 * - « Nouveaux talents »: distinct collectors (InventoryItem.firstObtainedAt), creators who joined less than 90 days ago.
 *
 * Only what members do counts: this module never reads a payment, an opening, a subscription, an invoice or any amount
 * (top-creators.test.ts scans it). Who never counts: the creator's own account, the team (moderators, role ADMIN), banned and
 * erased accounts. Listed: active creators with at least one collection on sale (the Explorer's rule). A creator needs
 * MIN_FANS distinct fans in the tab's metric to be ranked; ties go alphabetical (name, then handle).
 *
 * The counts of the nine lists are computed together and kept in memory, no table: again every day at 6 h (Paris) by the
 * background task (src/instrumentation.ts), or on the first request after that time or after a restart (lazily, one
 * computation at a time). Who is listed is checked again on every request: a creator banned, closed or taken off sale since
 * the computation leaves the list at once, and the ranks close up.
 */

/** The creators listed at computation time, and each one's count per tab and period (key `tab:period`). */
export type TopSnapshot = { computedAt: Date; candidates: TopCandidate[]; scores: Map<string, Map<string, TopScore>> };

const DAY_MS = 86_400_000;
const keyOf = (tab: TopTab, period: TopPeriod) => `${tab}:${period}`;

/** Per creator: the value and the distinct fans over 7 days, 30 days and since the launch (actors: `u`, creator: `c`). */
type Row = { id: string; v7: number; f7: number; v30: number; f30: number; va: number; fa: number };

async function collected(since7: Date, since30: Date) {
  return prisma.$queryRaw<Row[]>`
    SELECT s."creatorId" AS id,
      (count(*) FILTER (WHERE x."completedAt" >= ${since7}))::int AS v7, (count(DISTINCT x."userId") FILTER (WHERE x."completedAt" >= ${since7}))::int AS f7,
      (count(*) FILTER (WHERE x."completedAt" >= ${since30}))::int AS v30, (count(DISTINCT x."userId") FILTER (WHERE x."completedAt" >= ${since30}))::int AS f30,
      count(*)::int AS va, (count(DISTINCT x."userId"))::int AS fa
    FROM "SeriesCompletion" x
    JOIN "Series" s ON s."id" = x."seriesId"
    JOIN "Creator" c ON c."id" = s."creatorId"
    JOIN "User" u ON u."id" = x."userId"
    WHERE u."id" <> c."userId" AND u."role" <> 'ADMIN' AND u."bannedAt" IS NULL AND u."deletedAt" IS NULL
    GROUP BY s."creatorId"`;
}

async function liked(since7: Date, since30: Date) {
  return prisma.$queryRaw<Row[]>`
    SELECT s."creatorId" AS id,
      (count(DISTINCT x."userId") FILTER (WHERE x."createdAt" >= ${since7}))::int AS v7,
      (count(DISTINCT x."userId") FILTER (WHERE x."createdAt" >= ${since30}))::int AS v30,
      (count(DISTINCT x."userId"))::int AS va, 0 AS f7, 0 AS f30, 0 AS fa
    FROM "Favourite" x
    JOIN "Case" k ON k."id" = x."caseId"
    JOIN "Series" s ON s."id" = k."seriesId"
    JOIN "Creator" c ON c."id" = s."creatorId"
    JOIN "User" u ON u."id" = x."userId"
    WHERE u."id" <> c."userId" AND u."role" <> 'ADMIN' AND u."bannedAt" IS NULL AND u."deletedAt" IS NULL
    GROUP BY s."creatorId"`;
}

async function collectors(since7: Date, since30: Date) {
  return prisma.$queryRaw<Row[]>`
    SELECT s."creatorId" AS id,
      (count(DISTINCT x."userId") FILTER (WHERE x."firstObtainedAt" >= ${since7}))::int AS v7,
      (count(DISTINCT x."userId") FILTER (WHERE x."firstObtainedAt" >= ${since30}))::int AS v30,
      (count(DISTINCT x."userId"))::int AS va, 0 AS f7, 0 AS f30, 0 AS fa
    FROM "InventoryItem" x
    JOIN "Photo" p ON p."id" = x."photoId"
    JOIN "Series" s ON s."id" = p."seriesId"
    JOIN "Creator" c ON c."id" = s."creatorId"
    JOIN "User" u ON u."id" = x."userId"
    WHERE u."id" <> c."userId" AND u."role" <> 'ADMIN' AND u."bannedAt" IS NULL AND u."deletedAt" IS NULL
    GROUP BY s."creatorId"`;
}

/** Active creators with at least one collection on sale (LIVE, with an active case), and how many such collections. */
async function candidates() {
  return prisma.$queryRaw<TopCandidate[]>`
    SELECT c."id", c."handle", c."displayName", c."createdAt", (count(DISTINCT s."id"))::int AS "seriesCount"
    FROM "Creator" c
    JOIN "Series" s ON s."creatorId" = c."id" AND s."status" = 'LIVE'
    WHERE c."active" AND EXISTS (SELECT 1 FROM "Case" k WHERE k."seriesId" = s."id" AND k."active")
    GROUP BY c."id"`;
}

/** Of these creators, those still listed right now (same rule as `candidates`). */
async function stillVisible(ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT c."id" FROM "Creator" c
    WHERE c."id" = ANY(${ids}) AND c."active" AND EXISTS (
      SELECT 1 FROM "Series" s JOIN "Case" k ON k."seriesId" = s."id" AND k."active"
      WHERE s."creatorId" = c."id" AND s."status" = 'LIVE')`;
  return new Set(rows.map((r) => r.id));
}

/** The score of each creator in each period. A distinct-members metric is its own fan count. */
function scoresOf(rows: Row[], distinctValue: boolean): Record<TopPeriod, Map<string, TopScore>> {
  const out = { "7d": new Map(), "30d": new Map(), all: new Map() } as Record<TopPeriod, Map<string, TopScore>>;
  for (const r of rows) {
    out["7d"].set(r.id, { value: r.v7, fans: distinctValue ? r.v7 : r.f7 });
    out["30d"].set(r.id, { value: r.v30, fans: distinctValue ? r.v30 : r.f30 });
    out.all.set(r.id, { value: r.va, fans: distinctValue ? r.va : r.fa });
  }
  return out;
}

/** Computes the counts of the nine rankings as of `now` (no cache). */
export async function computeTopCreators(now = new Date()): Promise<TopSnapshot> {
  const since = (p: TopPeriod) => new Date(now.getTime() - PERIOD_DAYS[p]! * DAY_MS);
  const [s7, s30] = [since("7d"), since("30d")];
  const [list, c, l, n] = await Promise.all([candidates(), collected(s7, s30), liked(s7, s30), collectors(s7, s30)]);
  const byTab: Record<TopTab, Record<TopPeriod, Map<string, TopScore>>> = { collected: scoresOf(c, false), liked: scoresOf(l, true), new: scoresOf(n, true) };
  const scores = new Map<string, Map<string, TopScore>>();
  for (const tab of TOP_TABS) for (const period of TOP_PERIODS) scores.set(keyOf(tab, period), byTab[tab][period]);
  return { computedAt: now, candidates: list, scores };
}

/** One ranking of a snapshot, among the creators in `visible` (all of the snapshot's when omitted); ranks start at 1. */
export function rankingOf(snap: TopSnapshot, tab: TopTab, period: TopPeriod, visible?: Set<string>): TopRanking {
  const list = visible ? snap.candidates.filter((c) => visible.has(c.id)) : snap.candidates;
  return rankCreators(tab, list, snap.scores.get(keyOf(tab, period))!, snap.computedAt);
}

/* ---------- the in-memory cache ---------- */

/*
 * Kept on globalThis, not in module variables: Next bundles this module twice, once in the route's chunk and once in the
 * instrumentation chunk (the background task), each with its own module state. On globalThis, the task fills the copy the
 * route reads (same reason as the Prisma client in db.ts). top-creators.test.ts checks that a second copy of the module
 * shares the cache.
 */
type TopCache = { cache: TopSnapshot | null; computing: Promise<TopSnapshot> | null; startedAt: Date };
const KEY = Symbol.for("onlycase.topCreators");
const store = globalThis as unknown as Record<symbol, TopCache | undefined>;
/** Start of this process: the background task never computes before the first 6 h after it (a restart stays lazy). */
const memo = (store[KEY] ??= { cache: null, computing: null, startedAt: new Date() });

/** Computes again, one computation at a time: concurrent callers share it. */
function refresh(now: Date) {
  memo.computing ??= computeTopCreators(now)
    .then((s) => (memo.cache = s))
    .finally(() => { memo.computing = null; });
  return memo.computing;
}

/** The current counts: computed now when missing, or older than the latest 6 h (Paris). */
export async function topSnapshot(now = new Date()) {
  if (memo.cache && memo.cache.computedAt.getTime() >= lastRefreshAt(now).getTime()) return memo.cache;
  return refresh(now);
}

/**
 * The background task (every few minutes): computes again once 6 h (Paris) has passed since the last computation, or since
 * the process started when nothing was computed yet. Returns whether it computed.
 */
export async function refreshTopCreatorsIfDue(now = new Date()) {
  const reference = memo.cache?.computedAt ?? memo.startedAt;
  if (reference.getTime() >= lastRefreshAt(now).getTime()) return false;
  await refresh(now);
  return true;
}

/** Tests: forgets the cache, as a restart at `at` would. */
export function resetTopCreatorsCache(at = new Date()) {
  memo.cache = null;
  memo.computing = null;
  memo.startedAt = at;
}

/* ---------- the endpoint ---------- */

export const topQuery = z.object({
  tab: z.enum(TOP_TABS).default("collected"),
  period: z.enum(TOP_PERIODS).default("30d"),
});

export function parseTopParams(params: URLSearchParams) {
  const raw: Record<string, string> = {};
  for (const key of Object.keys(topQuery.shape)) {
    const v = params.get(key);
    if (v !== null && v !== "") raw[key] = v;
  }
  return topQuery.parse(raw);
}

/** One ranking, as `GET /api/top-creators` answers it: the cached counts, among the creators still listed right now. */
export async function getTopCreators(tab: TopTab, period: TopPeriod, now = new Date()) {
  const snap = await topSnapshot(now);
  const list = rankingOf(snap, tab, period, await stillVisible(snap.candidates.map((c) => c.id)));
  return {
    tab, period, computedAt: snap.computedAt, refreshHour: REFRESH_HOUR, minFans: MIN_FANS, newCreatorDays: NEW_CREATOR_DAYS,
    lowData: list.lowData, ranked: list.ranked, discover: list.discover,
  };
}
