import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { createDemoSeries } from "./demo";
import { prisma } from "./db";
import { confirmPayment, createPurchase } from "./purchases";
import { openWithReferralCredits } from "./referrals";
import { setClientSeed } from "./seeds";
import { createUser } from "./users";
import { pickRecommendations, recommendCases, scoreCandidate, type RecoCandidate } from "./recommendations";

const market = (handle: string, slug: string) => ({
  slug, name: slug, priceCents: 100, bundlePriceCents: 900,
  series: { slug: `s-${slug}`, title: slug, photoCount: 10, coverUrl: null },
  creator: { handle, displayName: handle }, tiers: [],
});
const cand = (o: Partial<RecoCandidate> & { handle?: string; slug?: string }): RecoCandidate => ({
  market: market(o.handle ?? "a", o.slug ?? "x"), ageDays: 100, creatorOpenings: 0, recentOpenings: 0, owned: 0, total: 10, ...o,
});

describe("recommendation scoring", () => {
  it("puts an unfinished collection first, and drops finished ones", () => {
    const started = cand({ slug: "started", owned: 3, handle: "a" });
    const popular = cand({ slug: "popular", recentOpenings: 50, handle: "b" });
    const done = cand({ slug: "done", owned: 10, handle: "c" });
    const picked = pickRecommendations([popular, done, started], 5);
    expect(picked.map((p) => p.market.slug)).toEqual(["started", "popular"]);
    expect(picked[0].reason).toEqual({ kind: "continue", owned: 3, total: 10 });
    expect(scoreCandidate(done)).toBeNull();
  });

  it("gives the reason that weighs most, and a creator you open from beats raw trend", () => {
    expect(scoreCandidate(cand({ creatorOpenings: 8, recentOpenings: 2 }))!.reason.kind).toBe("creator");
    expect(scoreCandidate(cand({ ageDays: 1 }))!.reason.kind).toBe("new");
    expect(scoreCandidate(cand({ recentOpenings: 30 }))!.reason.kind).toBe("trending");
  });

  it("limits how many drops of one creator are suggested", () => {
    const many = ["1", "2", "3", "4"].map((n) => cand({ slug: n, handle: "same", recentOpenings: 10 }));
    expect(pickRecommendations([...many, cand({ slug: "other", handle: "other" })], 10).filter((p) => p.market.creator.handle === "same")).toHaveLength(2);
  });
});

describe("recommendCases", () => {
  beforeEach(async () => { await resetDb(); await createDemoSeries(); });

  it("works for a brand-new user and suggests the collection after a first opening", async () => {
    const userId = (await createUser({ email: "r@test.local", username: "r", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date(), weeklySpendLimitCents: 5000 })).id;
    await setClientSeed(userId, "reco-seed");
    const before = await recommendCases(userId);
    expect(before.length).toBeGreaterThan(0);
    const p = await createPurchase({ userId, caseSlug: "golden-hour", quantity: 1, idempotencyKey: randomUUID(), provider: "mock" });
    await confirmPayment(p.id, `ref_${p.id}`);
    const after = await recommendCases(userId);
    expect(after[0].slug).toBe("golden-hour");
    expect(after[0].reason.kind).toBe("continue");
  });

  it("trends on the members who paid, not on free openings or on one member opening a lot", async () => {
    const buyer = async (name: string) => {
      const id = (await createUser({ email: `${name}@test.local`, username: name, ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date(), weeklySpendLimitCents: 50_000 })).id;
      await setClientSeed(id, `${name}-seed`);
      return id;
    };
    const buy = async (userId: string, caseSlug: string) => {
      const p = await createPurchase({ userId, caseSlug, quantity: 1, idempotencyKey: randomUUID(), provider: "mock" });
      await confirmPayment(p.id, `ref_${p.id}`);
    };
    for (const s of ["-one", "-two", "-free"]) await createDemoSeries({ suffix: s });
    await prisma.case.updateMany({ data: { createdAt: new Date(Date.now() - 100 * 86_400_000) } }); // nothing is "new"

    const whale = await buyer("whale");
    for (let i = 0; i < 3; i++) await buy(whale, "golden-hour-one");
    await buy(await buyer("b1"), "golden-hour-two");
    await buy(await buyer("b2"), "golden-hour-two");
    for (const name of ["f1", "f2", "f3"]) {
      const id = await buyer(name);
      await prisma.user.update({ where: { id }, data: { referralCredits: 1 } });
      await openWithReferralCredits(id, "golden-hour-free", 1, randomUUID());
    }

    const recos = (await recommendCases(await buyer("viewer"), 10)).filter((r) => r.slug.startsWith("golden-hour-"));
    expect(recos.map((r) => [r.slug, r.reason.kind])).toEqual([
      ["golden-hour-two", "trending"],
      ["golden-hour-one", "trending"],
      ["golden-hour-free", "new"], // no score at all: free openings don't count
    ]);
  });
});
