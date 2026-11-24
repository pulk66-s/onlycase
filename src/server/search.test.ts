import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { craftCostOf } from "@/lib/draw/config";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { addFavourite } from "./favourites";
import { limitSearch, parseSearchParams, searchCatalog, SEARCH_LIMITS, SEARCHES_PER_MINUTE, type SearchFilters } from "./search";
import { createUser } from "./users";

let fan: string;
const DAY = 86_400_000;

/**
 * Three creators, one series and one case each:
 * - golden-hour « Golden Hour » by « [Bot] Luna Rivera », 2,99 €, put on sale 60 days ago;
 * - tokyo « Tokyo by Night » by « Inès K. » (handle ines), 3,49 €, 10 days ago;
 * - backstage « Backstage Été » by « Noah Vidal » (handle noah), 4,99 €, 2 days ago.
 */
async function catalogue() {
  const a = await createDemoSeries();
  const b = await createDemoSeries({ suffix: "-t" });
  const c = await createDemoSeries({ suffix: "-b" });
  const set = async (x: typeof a, slug: string, title: string, name: string, handle: string, displayName: string, priceCents: number, daysAgo: number) => {
    await prisma.creator.update({ where: { id: x.creator.id }, data: { handle, displayName } });
    await prisma.series.update({ where: { id: x.series.id }, data: { slug, title, createdAt: new Date(Date.now() - daysAgo * DAY) } });
    await prisma.case.update({ where: { id: x.case.id }, data: { slug, name, priceCents, createdAt: new Date(Date.now() - daysAgo * DAY) } });
  };
  await prisma.case.update({ where: { id: a.case.id }, data: { createdAt: new Date(Date.now() - 60 * DAY) } });
  await prisma.series.update({ where: { id: a.series.id }, data: { createdAt: new Date(Date.now() - 60 * DAY) } });
  await set(b, "tokyo", "Tokyo by Night", "Case Tokyo", "ines", "Inès K.", 349, 10);
  await set(c, "backstage", "Backstage Été", "Case Backstage", "noah", "Noah Vidal", 499, 2);
  return { golden: a, tokyo: b, backstage: c };
}

const slugs = async (f: Partial<SearchFilters>) => (await searchCatalog(fan, f)).cases.map((c) => c.slug);

beforeEach(async () => {
  await resetDb();
  fan = (await createUser({ email: "fan@test.local", username: "fan", ageVerifiedAt: new Date() })).id;
});

describe("explore search", () => {
  it("lists cases on sale only, newest first; only cases without a text or a type", async () => {
    const { tokyo } = await catalogue();
    const draft = await createDemoSeries({ suffix: "-d" });
    await prisma.series.update({ where: { id: draft.series.id }, data: { status: "IN_REVIEW" } });
    const r = await searchCatalog(fan, {});
    expect(r.cases.map((c) => c.slug)).toEqual(["backstage", "tokyo", "golden-hour"]);
    expect({ creators: r.creators, series: r.series, total: r.total }).toEqual({ creators: [], series: [], total: { creators: 0, series: 0, cases: 3 } });
    expect(r.cases[0]).toMatchObject({ onSale: true, favourite: false, isNew: true, tiers: expect.any(Array) });
    // Same visibility rules as the marketplace: an inactive case, a withdrawn series, a disabled creator are gone.
    await prisma.case.update({ where: { id: tokyo.case.id }, data: { active: false } });
    expect(await slugs({})).toEqual(["backstage", "golden-hour"]);
    await prisma.creator.update({ where: { id: (await catalogue2Creator("backstage")).id }, data: { active: false } });
    expect(await slugs({})).toEqual(["golden-hour"]);
  });

  it("searches titles of series and cases and creators, ignoring case and accents", async () => {
    await catalogue();
    const r = await searchCatalog(fan, { q: "ete" });
    expect(r.series.map((s) => s.slug)).toEqual(["backstage"]);
    expect(r.cases.map((c) => c.slug)).toEqual(["backstage"]);
    expect(r.creators).toEqual([]);
    expect(await slugs({ q: "case tok" })).toEqual(["tokyo"]);
    // A creator's name finds the creator, their series and their cases.
    const ines = await searchCatalog(fan, { q: "INES" });
    expect(ines.creators).toEqual([{ handle: "ines", displayName: "Inès K.", verified: true, seriesCount: 1 }]);
    expect(ines.series).toMatchObject([{ slug: "tokyo", caseSlug: "tokyo", fromPriceCents: 349, caseCount: 1 }]);
    expect(ines.cases.map((c) => c.slug)).toEqual(["tokyo"]);
    expect((await searchCatalog(fan, { q: "@noah" })).creators.map((c) => c.handle)).toEqual(["noah"]);
    expect(await searchCatalog(fan, { q: "polaroid" })).toMatchObject({ creators: [], series: [], cases: [], total: { creators: 0, series: 0, cases: 0 } });
  });

  it("filters by type", async () => {
    await catalogue();
    const creators = await searchCatalog(fan, { type: "creators" });
    // By name (« [Bot] Luna Rivera » sorts before letters).
    expect(creators.creators.map((c) => c.handle)).toEqual(["lunarivera", "ines", "noah"]);
    expect({ s: creators.series, c: creators.cases }).toEqual({ s: [], c: [] });
    const series = await searchCatalog(fan, { type: "series" });
    expect(series.series.map((s) => s.slug)).toEqual(["backstage", "tokyo", "golden-hour"]);
    expect(series.cases).toEqual([]);
    expect((await searchCatalog(fan, { type: "cases", q: "noah" })).creators).toEqual([]);
  });

  it("filters by case price, min and max included, and lists creators and series having such a case", async () => {
    await catalogue();
    expect(await slugs({ maxCents: 349 })).toEqual(["tokyo", "golden-hour"]);
    expect(await slugs({ minCents: 349 })).toEqual(["backstage", "tokyo"]);
    expect(await slugs({ minCents: 300, maxCents: 400 })).toEqual(["tokyo"]);
    expect((await searchCatalog(fan, { type: "creators", maxCents: 300 })).creators.map((c) => c.handle)).toEqual(["lunarivera"]);
  });

  it("« Nouveautés »: cases put on sale in the last 30 days", async () => {
    await catalogue();
    expect(await slugs({ new: true })).toEqual(["backstage", "tokyo"]);
    expect((await searchCatalog(fan, {})).cases.find((c) => c.slug === "golden-hour")?.isNew).toBe(false);
  });

  it("« Ma collection »: started, not started, complete", async () => {
    const { golden, tokyo } = await catalogue();
    const photos = await prisma.photo.findMany({ where: { seriesId: golden.series.id, isBonus: false } });
    await prisma.inventoryItem.create({ data: { userId: fan, photoId: photos[0].id, quantity: 2, source: "DRAW" } });
    // Tokyo: every photo owned (completion recorded).
    const all = await prisma.photo.findMany({ where: { seriesId: tokyo.series.id, isBonus: false } });
    await prisma.inventoryItem.createMany({ data: all.map((p) => ({ userId: fan, photoId: p.id, quantity: 1, source: "DRAW" as const })) });
    await prisma.seriesCompletion.create({ data: { userId: fan, seriesId: tokyo.series.id } });
    expect(await slugs({ collection: "started" })).toEqual(["golden-hour"]);
    expect(await slugs({ collection: "complete" })).toEqual(["tokyo"]);
    expect(await slugs({ collection: "not_started" })).toEqual(["backstage"]);
    const hit = (await searchCatalog(fan, {})).cases.find((c) => c.slug === "golden-hour")!;
    expect(hit.collection).toEqual({ owned: 1, total: 18, complete: false });
    // Another member's collection doesn't count.
    const other = (await createUser({ email: "o@test.local", username: "o" })).id;
    expect((await searchCatalog(other, { collection: "not_started" })).cases).toHaveLength(3);
  });

  it("« Mes abonnements »: cases of creators the member has an active subscription with", async () => {
    const { tokyo } = await catalogue();
    const plan = await prisma.subscriptionPlan.create({ data: { creatorId: tokyo.creator.id, caseId: tokyo.case.id, name: "Mensuel", priceCents: 500, intervalDays: 30, casesPerInterval: 2 } });
    const sub = await prisma.subscription.create({ data: { userId: fan, planId: plan.id, status: "INCOMPLETE", priceCents: 500, intervalDays: 30, casesPerInterval: 2 } });
    expect(await slugs({ subscribed: true })).toEqual([]);
    await prisma.subscription.update({ where: { id: sub.id }, data: { status: "ACTIVE" } });
    expect(await slugs({ subscribed: true })).toEqual(["tokyo"]);
    await prisma.subscription.update({ where: { id: sub.id }, data: { status: "ENDED" } });
    expect(await slugs({ subscribed: true })).toEqual([]);
  });

  it("« Fabricable avec tes éclats »: the series' shard balance covers the case's craft cost, never one's own case", async () => {
    const { golden, backstage } = await catalogue();
    const kase = await prisma.case.findUniqueOrThrow({ where: { id: golden.case.id }, include: { series: true } });
    const cost = craftCostOf(kase);
    await prisma.shardBalance.create({ data: { userId: fan, seriesId: golden.series.id, balance: cost - 1 } });
    await prisma.shardBalance.create({ data: { userId: fan, seriesId: backstage.series.id, balance: 10_000 } });
    expect(await slugs({ craftable: true })).toEqual(["backstage"]);
    await prisma.shardBalance.update({ where: { userId_seriesId: { userId: fan, seriesId: golden.series.id } }, data: { balance: cost } });
    expect(await slugs({ craftable: true })).toEqual(["backstage", "golden-hour"]);
    // The creator can't open their own case, whatever their balance.
    await prisma.shardBalance.create({ data: { userId: backstage.creator.userId, seriesId: backstage.series.id, balance: 10_000 } });
    expect((await searchCatalog(backstage.creator.userId, { craftable: true })).cases).toEqual([]);
  });

  it("sorts by relevance, newest, price and name; ties fall back to the newest", async () => {
    await catalogue();
    expect(await slugs({ sort: "newest" })).toEqual(["backstage", "tokyo", "golden-hour"]);
    expect(await slugs({ sort: "price_asc" })).toEqual(["golden-hour", "tokyo", "backstage"]);
    expect(await slugs({ sort: "price_desc" })).toEqual(["backstage", "tokyo", "golden-hour"]);
    expect(await slugs({ sort: "name" })).toEqual(["backstage", "golden-hour", "tokyo"]);
    // Relevance: the case's own name first, then its series' title, then its creator.
    await prisma.case.update({ where: { slug: "golden-hour" }, data: { name: "Night Owl" } });
    await prisma.creator.update({ where: { handle: "noah" }, data: { displayName: "Noah Night" } });
    expect(await slugs({ q: "night" })).toEqual(["golden-hour", "tokyo", "backstage"]);
    const series = await searchCatalog(fan, { type: "series", sort: "price_desc" });
    expect(series.series.map((s) => s.slug)).toEqual(["backstage", "tokyo", "golden-hour"]);
    expect((await searchCatalog(fan, { type: "series", sort: "name" })).series.map((s) => s.slug)).toEqual(["backstage", "golden-hour", "tokyo"]);
  });

  it("in the Favoris tab: only the member's favourites, off-sale ones included, filters applied, recently added first", async () => {
    const { tokyo } = await catalogue();
    await addFavourite(fan, "tokyo");
    await new Promise((r) => setTimeout(r, 5));
    await addFavourite(fan, "golden-hour");
    await prisma.case.update({ where: { id: tokyo.case.id }, data: { active: false } });
    const r = await searchCatalog(fan, { favourites: true });
    expect(r.sort).toBe("recent");
    expect(r.cases.map((c) => [c.slug, c.onSale, c.favourite])).toEqual([["golden-hour", true, true], ["tokyo", false, true]]);
    expect({ creators: r.creators, series: r.series }).toEqual({ creators: [], series: [] });
    expect(await slugs({ favourites: true, sort: "price_desc" })).toEqual(["tokyo", "golden-hour"]);
    expect(await slugs({ favourites: true, q: "tokyo" })).toEqual(["tokyo"]);
    expect(await slugs({ favourites: true, maxCents: 300 })).toEqual(["golden-hour"]);
    // The flag also shows in the normal search.
    expect((await searchCatalog(fan, {})).cases.find((c) => c.slug === "golden-hour")?.favourite).toBe(true);
  });

  it("never shows a series waiting for review, by its title or by type", async () => {
    const { tokyo } = await catalogue();
    await prisma.series.update({ where: { id: tokyo.series.id }, data: { status: "IN_REVIEW" } });
    const byTitle = await searchCatalog(fan, { q: "tokyo" });
    expect({ s: byTitle.series, c: byTitle.cases }).toEqual({ s: [], c: [] });
    expect((await searchCatalog(fan, { type: "series" })).series.map((s) => s.slug)).toEqual(["backstage", "golden-hour"]);
    expect((await searchCatalog(fan, { q: "ines", type: "creators" })).creators).toEqual([]);
  });

  it("treats a case whose draw settings can't be read as not craftable, without failing the search", async () => {
    const { golden } = await catalogue();
    await prisma.shardBalance.create({ data: { userId: fan, seriesId: golden.series.id, balance: 10_000 } });
    await prisma.case.update({ where: { id: golden.case.id }, data: { drawConfig: { broken: true } } });
    expect(await slugs({})).toEqual(["backstage", "tokyo", "golden-hour"]);
    expect(await slugs({ craftable: true })).toEqual([]);
  });

  it("is rate limited per member, generously", async () => {
    const other = (await createUser({ email: "o@test.local", username: "o" })).id;
    await prisma.rateLimitHit.createMany({ data: Array.from({ length: SEARCHES_PER_MINUTE - 1 }, () => ({ key: `search:${fan}` })) });
    await expect(limitSearch(fan)).resolves.toBeUndefined();
    await expect(limitSearch(fan)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(limitSearch(other)).resolves.toBeUndefined();
  });

  it("caps the results", async () => {
    for (let i = 0; i < SEARCH_LIMITS.creators + 2; i++) await createDemoSeries({ suffix: `-${i}` });
    const r = await searchCatalog(fan, { type: "creators" });
    expect(r.creators).toHaveLength(SEARCH_LIMITS.creators);
    expect(r.total.creators).toBe(SEARCH_LIMITS.creators + 2);
  });

  it("reads its query string, ignoring empty values and refusing unknown ones", () => {
    expect(parseSearchParams(new URLSearchParams("q=ete&type=series&minCents=100&maxCents=&new=1&collection=started&sort=name&craftable=true"))).toEqual({
      q: "ete", type: "series", minCents: 100, maxCents: undefined, new: true, collection: "started", subscribed: false, craftable: true, sort: "name", favourites: false,
    });
    expect(() => parseSearchParams(new URLSearchParams("type=photos"))).toThrow();
    expect(() => parseSearchParams(new URLSearchParams("minCents=-1"))).toThrow();
    expect(() => parseSearchParams(new URLSearchParams("sort=trending"))).toThrow();
  });
});

const catalogue2Creator = (slug: string) => prisma.creator.findFirstOrThrow({ where: { series: { some: { slug } } } });
