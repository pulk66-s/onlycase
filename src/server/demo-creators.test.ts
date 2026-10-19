import { beforeEach, describe, expect, it } from "vitest";
import { isFreePlan, MAX_PHOTOS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH, planIssue, priceError } from "@/lib/creator-rules";
import { DEFAULT_DRAW_CONFIG, DEFAULT_SHARD_CONFIG } from "@/lib/draw/config";
import { DEFAULT_TIERS } from "@/lib/rarity";
import { goalIssue } from "@/lib/streak";
import { resetDb } from "../../test/db";
import { prisma } from "./db";
import { caseIssues } from "./creator";
import { caseSlug, DEMO_CREATORS, DEMO_PERKS, drawConfigFor, seedPerks, tiersOf } from "./demo-creators";
import { createUser } from "./users";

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
    }
  });

  it("only have cases that a creator could publish", () => {
    for (const s of all) {
      const tiers = tiersOf(s);
      const counts = Object.fromEntries(s.photos.map((p, i) => [tiers[i].key, p.length]));
      for (const c of s.cases) {
        expect([s.slug, c.name, priceError(c.price, c.bundle ?? c.price * 9)]).toEqual([s.slug, c.name, null]);
        expect([s.slug, c.name, caseIssues(tiers, counts, drawConfigFor(tiers.length, c, s.steep))]).toEqual([s.slug, c.name, []]);
      }
    }
  });

  it("make the top rarity of the steep collections a 0.2% draw or less", () => {
    for (const s of all.filter((x) => x.steep && x.tiers.length >= 6)) {
      expect(drawConfigFor(s.tiers.length, { name: "x", price: 199 }, s.steep).rates.at(-1), s.slug).toBeLessThanOrEqual(0.002);
    }
  });
});
