import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET } from "@/app/api/top-creators/route";
import { DEFAULT_DRAW_CONFIG } from "@/lib/draw/config";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { createSession } from "./session";
import {
  computeTopCreators, getTopCreators, rankingOf, refreshTopCreatorsIfDue, resetTopCreatorsCache, topSnapshot,
} from "./top-creators";
import { TOP_PERIODS, TOP_TABS } from "@/lib/top-creators";
import { createUser } from "./users";

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

type Made = Awaited<ReturnType<typeof createDemoSeries>>;
const made: Record<string, Made> = {};

/** A creator with one collection on sale (18 photos), renamed, who joined `joinedDaysAgo` days ago. */
async function creator(handle: string, displayName: string, joinedDaysAgo = 200) {
  const m = await createDemoSeries({ suffix: `-${handle}` });
  await prisma.creator.update({ where: { id: m.creator.id }, data: { handle, displayName, createdAt: ago(joinedDaysAgo) } });
  made[handle] = m;
  return m;
}

let n = 0;
async function member(opts: { role?: "ADMIN"; banned?: boolean } = {}) {
  n++;
  const u = await createUser({ email: `m${n}@test.local`, username: `m${n}`, ageVerifiedAt: new Date() });
  if (opts.role || opts.banned) await prisma.user.update({ where: { id: u.id }, data: { role: opts.role, bannedAt: opts.banned ? new Date() : undefined } });
  return u.id;
}
const members = (count: number) => Promise.all(Array.from({ length: count }, () => member()));

const complete = (userId: string, handle: string, daysAgo = 1) =>
  prisma.seriesCompletion.create({ data: { userId, seriesId: made[handle].series.id, completedAt: ago(daysAgo) } });
const star = (userId: string, handle: string, daysAgo = 1) =>
  prisma.favourite.create({ data: { userId, caseId: made[handle].case.id, createdAt: ago(daysAgo) } });
async function collect(userId: string, handle: string, daysAgo = 1) {
  const photo = await prisma.photo.findFirstOrThrow({ where: { seriesId: made[handle].series.id, isBonus: false } });
  await prisma.inventoryItem.create({ data: { userId, photoId: photo.id, quantity: 1, source: "DRAW", firstObtainedAt: ago(daysAgo) } });
}

const handles = (rows: { handle: string }[]) => rows.map((r) => r.handle);
const ranking = async (tab: "collected" | "liked" | "new", period: "7d" | "30d" | "all") => {
  resetTopCreatorsCache();
  return getTopCreators(tab, period);
};

beforeEach(async () => {
  await resetDb();
  resetTopCreatorsCache();
  for (const k of Object.keys(made)) delete made[k];
});
afterEach(() => {
  sessionToken = undefined;
  vi.useRealTimers();
});

describe("top creators: the three tabs and the periods", () => {
  it("« Les plus collectionnés » counts completions over 7 days, 30 days and since the launch", async () => {
    await creator("maelle", "Maëlle Surf");
    await creator("ines", "Inès K.");
    await creator("hugo", "Hugo Lens");
    const fans = await members(6);
    for (const f of fans.slice(0, 3)) await complete(f, "maelle", 2);
    for (const f of fans.slice(0, 4)) await complete(f, "ines", 20);
    for (const f of fans) await complete(f, "hugo", 100);
    expect((await ranking("collected", "7d")).ranked.map((r) => [r.rank, r.handle, r.value])).toEqual([[1, "maelle", 3]]);
    expect((await ranking("collected", "30d")).ranked.map((r) => [r.handle, r.value])).toEqual([["ines", 4], ["maelle", 3]]);
    const all = await ranking("collected", "all");
    expect(all.ranked.map((r) => [r.handle, r.value])).toEqual([["hugo", 6], ["ines", 4], ["maelle", 3]]);
    expect(all.ranked[0]).toEqual({ rank: 1, handle: "hugo", displayName: "Hugo Lens", initials: "HL", value: 6, seriesCount: 1, joinedDaysAgo: 200 });
    expect(all.lowData).toBe(false);
  });

  it("« Coups de cœur » counts distinct members, each once whatever the number of cases starred", async () => {
    await creator("noah", "Noah Vidal");
    const second = await prisma.case.create({ data: { seriesId: made.noah.series.id, slug: "noah-2", name: "Deux", priceCents: 1, bundlePriceCents: 1, drawConfig: DEFAULT_DRAW_CONFIG } });
    const fans = await members(4);
    for (const f of fans) await star(f, "noah", 3);
    await prisma.favourite.create({ data: { userId: fans[0], caseId: second.id, createdAt: ago(3) } });
    await star((await members(1))[0], "noah", 40);
    expect((await ranking("liked", "7d")).ranked.map((r) => [r.handle, r.value])).toEqual([["noah", 4]]);
    expect((await ranking("liked", "all")).ranked.map((r) => [r.handle, r.value])).toEqual([["noah", 5]]);
  });

  it("« Nouveaux talents » counts distinct collectors, for creators who joined less than 90 days ago", async () => {
    await creator("yanis", "Yanis Roche", 21);
    await creator("leon", "Léon Bardet", 89);
    await creator("old", "Ancien", 91);
    const fans = await members(5);
    for (const f of fans) for (const h of ["yanis", "old"]) await collect(f, h, 3);
    for (const f of fans.slice(0, 3)) await collect(f, "leon", 10);
    expect((await ranking("new", "7d")).ranked.map((r) => [r.handle, r.value])).toEqual([["yanis", 5]]);
    const month = await ranking("new", "30d");
    expect(month.ranked.map((r) => [r.handle, r.value, r.joinedDaysAgo])).toEqual([["yanis", 5, 21], ["leon", 3, 89]]);
    expect(handles(month.discover)).toEqual([]);
    expect(month.lowData).toBe(true);
  });
});

describe("top creators: who counts and who is listed", () => {
  it(`ranks a creator only with 3 distinct fans`, async () => {
    await creator("a", "Anouk");
    const [f1, f2, f3] = await members(3);
    // Two fans, many completions... the demo series is one series: give the creator more to complete.
    const extra = await createDemoSeries({ suffix: "-a2" });
    await prisma.series.update({ where: { id: extra.series.id }, data: { creatorId: made.a.creator.id } });
    for (const f of [f1, f2]) { await complete(f, "a"); await prisma.seriesCompletion.create({ data: { userId: f, seriesId: extra.series.id, completedAt: ago(1) } }); }
    expect((await ranking("collected", "all")).ranked).toEqual([]);
    await complete(f3, "a");
    expect((await ranking("collected", "all")).ranked.map((r) => [r.handle, r.value])).toEqual([["a", 5]]);
  });

  it("never counts the creator's own account, the team (admins), banned or erased members", async () => {
    await creator("a", "Anouk");
    const own = made.a.creator.userId;
    const admin = await member({ role: "ADMIN" });
    const banned = await member({ banned: true });
    const erased = await member();
    await prisma.user.update({ where: { id: erased }, data: { deletedAt: new Date() } });
    const real = await members(2);
    for (const u of [own, admin, banned, erased, ...real]) { await complete(u, "a"); await star(u, "a"); await collect(u, "a"); }
    await prisma.creator.update({ where: { id: made.a.creator.id }, data: { createdAt: ago(10) } });
    for (const tab of ["collected", "liked", "new"] as const) expect((await ranking(tab, "all")).ranked).toEqual([]);
    await complete((await members(1))[0], "a");
    expect((await ranking("collected", "all")).ranked.map((r) => r.value)).toEqual([3]);
  });

  it("lists only active creators with a collection on sale, like the Explorer", async () => {
    for (const h of ["a", "b", "c", "d"]) await creator(h, h.toUpperCase());
    const fans = await members(3);
    for (const h of ["a", "b", "c", "d"]) for (const f of fans) await complete(f, h);
    await prisma.creator.update({ where: { id: made.b.creator.id }, data: { active: false } });
    await prisma.series.update({ where: { id: made.c.series.id }, data: { status: "ARCHIVED" } });
    await prisma.case.update({ where: { id: made.d.case.id }, data: { active: false } });
    expect(handles((await ranking("collected", "all")).ranked)).toEqual(["a"]);
  });

  it("keeps the [Bot] demo creators listed (closed beta demo data), initials without the prefix", async () => {
    await createDemoSeries();
    const r = await ranking("collected", "all");
    expect(r.discover).toEqual([{ handle: "lunarivera", displayName: "[Bot] Luna Rivera", initials: "LR", seriesCount: 1, isNew: true }]);
  });

  it("breaks ties alphabetically, by display name then handle", async () => {
    await creator("zz", "Clara");
    await creator("bb", "Bruno");
    await creator("aa", "Clara");
    await creator("cc", "Élodie");
    const fans = await members(3);
    for (const h of ["zz", "bb", "aa", "cc"]) for (const f of fans) await star(f, h);
    expect((await ranking("liked", "all")).ranked.map((r) => [r.rank, r.handle])).toEqual([[1, "bb"], [2, "aa"], [3, "zz"], [4, "cc"]]);
  });

  it("low data: under 3 ranked, no podium and the others to discover in alphabetical order", async () => {
    await creator("maelle", "Maëlle Surf");
    await creator("noah", "Noah Vidal");
    await creator("hugo", "Hugo Lens");
    await creator("ines", "Inès K.");
    const fans = await members(4);
    for (const f of fans) await complete(f, "maelle", 2);
    for (const f of fans.slice(0, 3)) await complete(f, "ines", 3);
    for (const f of fans) for (const h of ["noah", "hugo"]) await complete(f, h, 20);
    const week = await ranking("collected", "7d");
    expect(week.lowData).toBe(true);
    expect(handles(week.ranked)).toEqual(["maelle", "ines"]);
    expect(handles(week.discover)).toEqual(["hugo", "noah"]);
    const month = await ranking("collected", "30d");
    expect(month.lowData).toBe(false);
    expect(month.discover).toEqual([]);
  });
});

describe("top creators: money never counts", () => {
  it("purchases, subscriptions and their amounts change nothing in the ranking", async () => {
    await creator("rich", "Riche");
    await creator("poor", "Pauvre");
    const fans = await members(4);
    for (const f of fans) await complete(f, "poor");
    for (const f of fans.slice(0, 3)) await complete(f, "rich");
    const before = await computeTopCreators();
    // Every member spends a fortune on « rich »'s case and subscribes to its plan.
    const plan = await prisma.subscriptionPlan.create({ data: { creatorId: made.rich.creator.id, caseId: made.rich.case.id, name: "VIP", priceCents: 99_900, intervalDays: 30, casesPerInterval: 1 } });
    for (const [i, f] of fans.entries()) {
      await prisma.purchase.create({ data: { userId: f, caseId: made.rich.case.id, quantity: 10, amountCents: 1_000_000, status: "FULFILLED", provider: "mock", idempotencyKey: `k${i}` } });
      await prisma.subscription.create({ data: { userId: f, planId: plan.id, status: "ACTIVE", priceCents: 99_900, intervalDays: 30, casesPerInterval: 1 } });
    }
    const after = await computeTopCreators(before.computedAt);
    expect(after).toEqual(before);
    for (const tab of TOP_TABS) for (const period of TOP_PERIODS) expect(rankingOf(after, tab, period)).toEqual(rankingOf(before, tab, period));
    expect(rankingOf(after, "collected", "all").ranked.map((r) => r.handle)).toEqual(["poor", "rich"]);
  });
});

describe("top creators: the in-memory cache", () => {
  it("is computed lazily on the first request, then served from memory until the next 6 h (Paris)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T10:00:00Z"));
    resetTopCreatorsCache();
    await creator("a", "Anouk");
    const fans = await members(3);
    const first = await topSnapshot();
    expect(first.computedAt.toISOString()).toBe("2026-11-27T10:00:00.000Z");
    for (const f of fans) await complete(f, "a");
    // Same day: the activity since waits for tomorrow's update.
    vi.setSystemTime(new Date("2026-11-28T04:59:00Z"));
    expect(await topSnapshot()).toBe(first);
    expect((await getTopCreators("collected", "all")).ranked).toEqual([]);
    // 6 h in Paris (5 h UTC in winter): computed again on the next request.
    vi.setSystemTime(new Date("2026-11-28T05:01:00Z"));
    const r = await getTopCreators("collected", "all");
    expect(r.computedAt.toISOString()).toBe("2026-11-28T05:01:00.000Z");
    expect(handles(r.ranked)).toEqual(["a"]);
  });

  it("serves only creators still listed: one banned, closed or off sale since the computation leaves at once", async () => {
    for (const [h, n] of [["a", "Anouk"], ["b", "Bruno"], ["c", "Clara"], ["d", "Dora"], ["e", "Emma"]]) await creator(h, n);
    const fans = await members(3);
    for (const h of ["a", "b", "c", "d", "e"]) for (const f of fans) await complete(f, h);
    const first = await getTopCreators("collected", "all");
    expect(first.ranked.map((r) => [r.rank, r.handle])).toEqual([[1, "a"], [2, "b"], [3, "c"], [4, "d"], [5, "e"]]);
    // A ban switches creator mode off; a closed creator; a collection taken off sale.
    await prisma.creator.update({ where: { id: made.a.creator.id }, data: { active: false } });
    await prisma.series.update({ where: { id: made.c.series.id }, data: { status: "SUSPENDED" } });
    const r = await getTopCreators("collected", "all");
    expect(r.computedAt).toEqual(first.computedAt);
    expect(r.ranked.map((x) => [x.rank, x.handle])).toEqual([[1, "b"], [2, "d"], [3, "e"]]);
    await prisma.case.update({ where: { id: made.d.case.id }, data: { active: false } });
    const low = await getTopCreators("collected", "all");
    expect(low.ranked.map((x) => [x.rank, x.handle])).toEqual([[1, "b"], [2, "e"]]);
    expect(low.lowData).toBe(true);
  });

  it("is shared by every copy of the module (Next bundles it in the route and in the background task)", async () => {
    await creator("a", "Anouk");
    const snap = await topSnapshot();
    vi.resetModules();
    const other = await import("./top-creators");
    expect(other.topSnapshot).not.toBe(topSnapshot);
    expect(await other.topSnapshot()).toBe(snap);
    other.resetTopCreatorsCache();
    expect(await topSnapshot()).not.toBe(snap);
  });

  it("concurrent first requests share one computation", async () => {
    await creator("a", "Anouk");
    const [x, y] = await Promise.all([topSnapshot(), topSnapshot()]);
    expect(x).toBe(y);
  });

  it("the background task computes once 6 h has passed, never right after a restart", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T10:00:00Z"));
    resetTopCreatorsCache(new Date());
    expect(await refreshTopCreatorsIfDue()).toBe(false);
    vi.setSystemTime(new Date("2026-11-28T04:50:00Z"));
    expect(await refreshTopCreatorsIfDue()).toBe(false);
    vi.setSystemTime(new Date("2026-11-28T05:10:00Z"));
    expect(await refreshTopCreatorsIfDue()).toBe(true);
    const snap = await topSnapshot();
    expect(snap.computedAt.toISOString()).toBe("2026-11-28T05:10:00.000Z");
    vi.setSystemTime(new Date("2026-11-28T05:20:00Z"));
    expect(await refreshTopCreatorsIfDue()).toBe(false);
    expect(await topSnapshot()).toBe(snap);
  });
});

describe("top creators: GET /api/top-creators", () => {
  const get = async (query = "") => GET(new Request(`http://app.test/api/top-creators${query}`), undefined);

  it("needs a signed-in member", async () => {
    const res = await get("?tab=collected&period=7d");
    expect(res.status).toBe(401);
  });

  it("checks tab and period, with collected and 30 days by default", async () => {
    const u = await createUser({ email: "lea@test.local", username: "lea", ageVerifiedAt: new Date() });
    await prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date() } });
    sessionToken = (await createSession(u.id)).token;
    for (const q of ["?tab=money", "?period=1y", "?tab=collected&period=365d"]) {
      const res = await get(q);
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("INVALID_BODY");
    }
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ tab: "collected", period: "30d", refreshHour: 6, minFans: 3, newCreatorDays: 90, lowData: true, ranked: [], discover: [] });
    expect(typeof body.computedAt).toBe("string");
    expect((await (await get("?tab=new&period=all")).json())).toMatchObject({ tab: "new", period: "all" });
  });
});
