import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isFreePlan, MAX_PHOTOS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH, planIssue, priceError } from "@/lib/creator-rules";
import { DEFAULT_DRAW_CONFIG, DEFAULT_SHARD_CONFIG } from "@/lib/draw/config";
import { DEFAULT_TIERS, tiersSchema } from "@/lib/rarity";
import { goalIssue } from "@/lib/streak";
import { resetDb } from "../../test/db";
import { prisma } from "./db";
import { caseIssues } from "./creator";
import { caseSlug, DEMO_ADDITION_SLUGS, DEMO_CREATORS, DEMO_PERKS, drawConfigFor, numberedPhotos, photoCounts, seedPerks, syncSeries, tiersOf } from "./demo-creators";
import { createUser } from "./users";

// No network in the tests: every Commons search and download fails, so the pictures fall back to a gradient.
vi.mock("./demo-media", () => ({ download: () => Promise.reject(new Error("offline")) }));

describe("seedPerks", () => {
  beforeEach(() => resetDb());

  it("creates a demo creator's plans and goals once, and only adds what is missing on a rerun", async () => {
    const spec = DEMO_CREATORS.find((c) => c.handle === "pigeon_corp")!;
    const user = await createUser({ email: "pigeon@test.local", username: "pigeon_corp", ageVerifiedAt: new Date() });
    const creator = await prisma.creator.create({ data: { userId: user.id, handle: spec.handle, displayName: "[Bot] Pigeon" } });
    for (const s of spec.series) {
      await prisma.series.create({
        data: {
          creatorId: creator.id, slug: s.slug, title: s.title, status: "LIVE", rarities: DEFAULT_TIERS, shardConfig: DEFAULT_SHARD_CONFIG,
          cases: { create: s.cases.map((c) => ({ slug: caseSlug(s.slug, c.name), name: c.name, priceCents: c.price, bundlePriceCents: c.price * 9, drawConfig: DEFAULT_DRAW_CONFIG })) },
        },
      });
    }
    const perks = DEMO_PERKS.pigeon_corp;
    expect(await seedPerks(creator.id, spec.handle)).toBe(perks.plans.length + perks.goals.length);
    expect(await prisma.subscriptionPlan.findMany({ select: { priceCents: true } })).toContainEqual({ priceCents: 0 });

    await prisma.streakGoal.deleteMany({ where: { days: perks.goals[0].days } });
    expect(await seedPerks(creator.id, spec.handle)).toBe(1);
    expect(await prisma.subscriptionPlan.count()).toBe(perks.plans.length);
    expect(await prisma.streakGoal.count()).toBe(perks.goals.length);
  });
});

describe("demo perks", () => {
  const liveCase = (handle: string, series: string, caseName: string) => {
    const s = DEMO_CREATORS.find((c) => c.handle === handle)?.series.find((x) => x.slug === series);
    return !!s && (s.status ?? "LIVE") === "LIVE" && s.cases.some((c) => c.name === caseName);
  };

  it("point to drops on sale of their own creator, with valid terms", () => {
    for (const [handle, perks] of Object.entries(DEMO_PERKS)) {
      for (const p of perks.plans) {
        expect({ handle, plan: p.name, live: liveCase(handle, p.series, p.caseName) }).toEqual({ handle, plan: p.name, live: true });
        expect(planIssue({ priceCents: p.price, intervalDays: p.every, casesPerInterval: p.cases })).toBeNull();
      }
      for (const g of perks.goals) {
        expect({ handle, goal: g.days, live: liveCase(handle, g.series, g.caseName) }).toEqual({ handle, goal: g.days, live: true });
        expect(goalIssue({ days: g.days, rewardCases: g.cases, repeat: g.repeat ?? false })).toBeNull();
      }
      expect(new Set(perks.goals.map((g) => g.days)).size).toBe(perks.goals.length);
      expect(perks.goals.length).toBeLessThanOrEqual(5);
    }
  });

  it("give every demo creator a free subscription and a streak goal", () => {
    for (const c of DEMO_CREATORS) {
      const perks = DEMO_PERKS[c.handle];
      expect(perks?.plans.some((p) => isFreePlan({ priceCents: p.price })), c.handle).toBe(true);
      expect(perks?.goals.length, c.handle).toBeGreaterThan(0);
    }
  });
});

describe("demo collections", () => {
  const all = DEMO_CREATORS.flatMap((c) => c.series);

  it("have unique slugs and publishable photo counts", () => {
    expect(new Set(all.map((s) => s.slug)).size).toBe(all.length);
    expect(new Set(DEMO_CREATORS.map((c) => c.handle)).size).toBe(DEMO_CREATORS.length);
    for (const s of all) {
      const n = s.photos.flat().length;
      expect(n >= MIN_PHOTOS_TO_PUBLISH && n <= MAX_PHOTOS_PER_SERIES, s.slug).toBe(true);
      expect(numberedPhotos(s).length, s.slug).toBeLessThanOrEqual(MAX_PHOTOS_PER_SERIES);
    }
  });

  it("have unique photo titles and unique case names in each collection", () => {
    for (const s of all) {
      const titles = numberedPhotos(s).map((p) => p.title);
      expect(new Set(titles).size, s.slug).toBe(titles.length);
      expect(new Set(s.cases.map((c) => caseSlug(s.slug, c.name))).size, s.slug).toBe(s.cases.length);
    }
  });

  it("add content only to collections that exist, never to a draft or an archived one", () => {
    const bySlug = new Map(all.map((s) => [s.slug, s]));
    for (const slug of DEMO_ADDITION_SLUGS) {
      expect(bySlug.has(slug), slug).toBe(true);
      expect(["DRAFT", "ARCHIVED"], slug).not.toContain(bySlug.get(slug)!.status);
    }
  });

  it("number the extra photos after the first ones, so a collection already seeded keeps its numbers", () => {
    const s = all.find((x) => x.slug === "chaises-de-caractere")!;
    const first = s.photos.flat().length;
    const photos = numberedPhotos(s);
    expect(photos.slice(0, first).map((p) => p.title)).toEqual(s.photos.flat().map(([t]) => t));
    expect(photos.slice(first).map((p) => p.number)).toEqual(s.extra!.flat().map((_, i) => first + 1 + i));
    expect(photos.map((p) => p.number)).toEqual(photos.map((_, i) => i + 1));
  });

  it("only have cases that a creator could publish", () => {
    for (const s of all) {
      const tiers = tiersOf(s);
      const counts = photoCounts(s, tiers);
      for (const c of s.cases) {
        expect([s.slug, c.name, priceError(c.price, c.bundle ?? c.price * 9)]).toEqual([s.slug, c.name, null]);
        expect([s.slug, c.name, caseIssues(tiers, counts, drawConfigFor(tiers.length, c, s.steep))]).toEqual([s.slug, c.name, []]);
      }
    }
  });

  it("have rarities that pass the same checks as a creator's", () => {
    for (const s of all) expect([s.slug, tiersSchema.safeParse(tiersOf(s)).success]).toEqual([s.slug, true]);
  });

  it("make the top rarity of the steep collections a 0.2% draw or less", () => {
    for (const s of all.filter((x) => x.steep && x.tiers.length >= 6)) {
      expect(drawConfigFor(s.tiers.length, { name: "x", price: 199 }, s.steep).rates.at(-1), s.slug).toBeLessThanOrEqual(0.002);
    }
  });
});

describe("syncSeries", () => {
  beforeEach(async () => {
    await resetDb();
    process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-demo-sync-"));
  });

  it("adds the missing photos and cases of a seeded collection, keeps the rest, and does nothing on a rerun", async () => {
    const spec = DEMO_CREATORS.find((c) => c.handle === "gerard_mobilier")!;
    const s = spec.series.find((x) => x.slug === "chaises-de-caractere")!;
    const tiers = tiersOf(s);
    const first = s.photos.flat().length;
    const user = await createUser({ email: "gerard@test.local", username: "gerard_mobilier", ageVerifiedAt: new Date() });
    const creator = await prisma.creator.create({ data: { userId: user.id, handle: spec.handle, displayName: "[Bot] Gérard" } });
    // The collection as the first release seeded it: base photos only, first cases only.
    const seeded = await prisma.series.create({
      data: {
        creatorId: creator.id, slug: s.slug, title: s.title, status: "LIVE", rarities: tiers, shardConfig: DEFAULT_SHARD_CONFIG,
        photos: { create: numberedPhotos(s).slice(0, first).map((p) => ({ number: p.number, title: p.title, rarity: tiers[p.tier].key, storageKey: `old-${p.number}` })) },
        cases: { create: s.cases.slice(0, 3).map((c) => ({ slug: caseSlug(s.slug, c.name), name: c.name, priceCents: c.price, bundlePriceCents: c.price * 9, drawConfig: DEFAULT_DRAW_CONFIG })) },
      },
    });
    const before = new Date();

    const extra = s.extra!.flat().length;
    expect(await syncSeries(creator.id, spec.handle, s)).toBe(extra + s.cases.length - 3);

    const photos = await prisma.photo.findMany({ where: { seriesId: seeded.id }, orderBy: { number: "asc" } });
    expect(photos.map((p) => p.number)).toEqual(numberedPhotos(s).map((p) => p.number));
    expect(photos.slice(0, first).every((p) => p.storageKey === `old-${p.number}`)).toBe(true);
    const added = photos.slice(first);
    expect(added.map((p) => [p.title, p.rarity])).toEqual(numberedPhotos(s).slice(first).map((p) => [p.title, tiers[p.tier].key]));
    expect(added.every((p) => p.pendingAt === null && p.releasedAt >= before && !p.isBonus)).toBe(true);
    expect((await prisma.case.findMany({ where: { seriesId: seeded.id } })).map((c) => c.slug).sort()).toEqual(s.cases.map((c) => caseSlug(s.slug, c.name)).sort());

    expect(await syncSeries(creator.id, spec.handle, s)).toBe(0);
  });

  it("gives the added photos the rarity keys stored in the database, even after a rarity was renamed in the spec", async () => {
    const spec = DEMO_CREATORS.find((c) => c.handle === "gerard_mobilier")!;
    const s = spec.series.find((x) => x.slug === "chaises-de-caractere")!;
    const first = s.photos.flat().length;
    const stored = tiersOf(s).map((t, i) => ({ ...t, key: `OLD_${i}` }));
    const user = await createUser({ email: "gerard@test.local", username: "gerard_mobilier", ageVerifiedAt: new Date() });
    const creator = await prisma.creator.create({ data: { userId: user.id, handle: spec.handle, displayName: "[Bot] Gérard" } });
    const seeded = await prisma.series.create({
      data: {
        creatorId: creator.id, slug: s.slug, title: s.title, status: "LIVE", rarities: stored, shardConfig: DEFAULT_SHARD_CONFIG,
        photos: { create: numberedPhotos(s).slice(0, first).map((p) => ({ number: p.number, title: p.title, rarity: stored[p.tier].key, storageKey: `old-${p.number}` })) },
      },
    });

    await syncSeries(creator.id, spec.handle, s);

    const added = await prisma.photo.findMany({ where: { seriesId: seeded.id, number: { gt: first } }, orderBy: { number: "asc" } });
    expect(added.map((p) => p.rarity)).toEqual(numberedPhotos(s).slice(first).map((p) => stored[p.tier].key));
  });

  it("leaves alone a collection with the same slug that belongs to someone else", async () => {
    const s = DEMO_CREATORS.flatMap((c) => c.series).find((x) => x.slug === "chaises-de-caractere")!;
    const owner = await createUser({ email: "owner@test.local", username: "owner", ageVerifiedAt: new Date() });
    const ownerCreator = await prisma.creator.create({ data: { userId: owner.id, handle: "owner", displayName: "Owner" } });
    await prisma.series.create({ data: { creatorId: ownerCreator.id, slug: s.slug, title: "Mine", status: "LIVE", rarities: DEFAULT_TIERS, shardConfig: DEFAULT_SHARD_CONFIG } });
    const bot = await createUser({ email: "bot@test.local", username: "gerard_mobilier", ageVerifiedAt: new Date() });
    const botCreator = await prisma.creator.create({ data: { userId: bot.id, handle: "gerard_mobilier", displayName: "[Bot] Gérard" } });
    expect(await syncSeries(botCreator.id, "gerard_mobilier", s)).toBe(0);
    expect(await prisma.photo.count()).toBe(0);
  });
});
