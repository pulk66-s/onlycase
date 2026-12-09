import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET as getCase } from "@/app/api/cases/[slug]/route";
import { DEFAULT_DRAW_CONFIG, PITY_DISABLED, type DrawConfig } from "@/lib/draw/config";
import { rollRarity } from "@/lib/draw/engine";
import { drawFloats } from "@/lib/draw/fairness";
import { getCollection } from "./collection";
import { craftCase } from "./craft";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { emptyRarities, reachable } from "./draw-pool";
import { resetFlagCache } from "./flags";
import { emergencyTakedown } from "./legal";
import { decideOnPhoto, restorePhoto } from "./moderation";
import { confirmPayment, createPurchase } from "./purchases";
import { openWithReferralCredits } from "./referrals";
import { rotateSeed, setClientSeed } from "./seeds";
import { openFromStreakReward } from "./streaks";
import { openFromSubscription } from "./subscriptions";
import { createUser } from "./users";
import { parseTiers } from "@/lib/rarity";

/**
 * Flag `excludeHiddenFromDraws` (src/server/draw-pool.ts): a photo hidden by moderation or taken down in an emergency is
 * never dealt by a new draw, whatever the path (paid, crafted, referral, subscription, streak); the odds per rarity stay
 * the published ones and the draws still verify; a rarity left without photos closes the drop. Off: exactly as before.
 */

vi.mock("./mail", async (orig) => ({ ...(await orig<typeof import("./mail")>()), sendMail: vi.fn(async () => {}) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-draw-hidden-")); });

const CASE = "golden-hour";
/** Every draw is a Common (photos #1 to #7): no rate on the other rarities, no pity. */
const ALL_COMMON: DrawConfig = { rates: [1, 0, 0, 0, 0], pity: { softStart: PITY_DISABLED - 2, softStep: 0.06, hard: PITY_DISABLED, rareEvery: PITY_DISABLED } };

let userId: string, adminId: string, caseId: string, seriesId: string, creatorId: string;
let photoIds: Map<number, string>;
/** #1 hidden by a moderator, #2 taken down in an emergency. */
let hidden: string, takenDown: string;

const key = () => randomUUID();
const setFlag = async (enabled: boolean) => {
  await prisma.featureFlag.upsert({ where: { key: "excludeHiddenFromDraws" }, create: { key: "excludeHiddenFromDraws", enabled }, update: { enabled } });
  resetFlagCache();
};
/** A member's report, then a moderator's decision to remove the photo (it is hidden). */
const hideByModerator = async (photoId: string) => {
  await prisma.report.create({ data: { reporterId: adminId, photoId, reason: "COPYRIGHT" } });
  await decideOnPhoto(adminId, photoId, "remove", "Reported");
};
const casePage = async () => (await getCase(new Request(`http://app.test/api/cases/${CASE}`), { params: Promise.resolve({ slug: CASE }) } as never)).json();

beforeEach(async () => {
  await resetDb();
  const demo = await createDemoSeries();
  caseId = demo.case.id;
  seriesId = demo.series.id;
  creatorId = (await prisma.creator.findFirstOrThrow()).id;
  photoIds = new Map((await prisma.photo.findMany({ where: { seriesId } })).map((p) => [p.number, p.id]));
  userId = (await createUser({ email: "fan@test.local", username: "fan", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() })).id;
  await setClientSeed(userId, "test-seed");
  adminId = (await createUser({ email: "admin@test.local", username: "admin", ageVerifiedAt: new Date() })).id;
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  hidden = photoIds.get(1)!;
  takenDown = photoIds.get(2)!;
  await hideByModerator(hidden);
  await emergencyTakedown(adminId, { targetType: "PHOTO", ref: takenDown, ground: "CSAM", facts: "Reported to PHAROS." });
});
afterEach(() => resetFlagCache());

/** The member owns every other Common: without the flag, the anti-duplicate rule picks a hidden photo on every draw. */
const ownOtherCommons = async () => {
  await prisma.case.update({ where: { id: caseId }, data: { drawConfig: ALL_COMMON } });
  await prisma.inventoryItem.createMany({ data: [3, 4, 5, 6, 7].map((n) => ({ userId, photoId: photoIds.get(n)!, quantity: 1, source: "DRAW" as const })) });
};

/** Every way a member gets a draw; each returns the photo ids dealt. */
const paths: Record<string, () => Promise<string[]>> = {
  paid: async () => {
    const p = await createPurchase({ userId, caseSlug: CASE, quantity: 10, idempotencyKey: key(), provider: "mock" });
    return (await confirmPayment(p.id, `ref_${p.id}`)).openings.map((o) => o.photo.id);
  },
  crafted: async () => {
    await prisma.shardBalance.create({ data: { userId, seriesId, balance: 500 } });
    return (await craftCase(userId, CASE, key())).openings.map((o) => o.photo.id);
  },
  referral: async () => {
    await prisma.user.update({ where: { id: userId }, data: { referralCredits: 10 } });
    return (await openWithReferralCredits(userId, CASE, 10, key())).openings.map((o) => o.photo.id);
  },
  subscription: async () => {
    const plan = await prisma.subscriptionPlan.create({ data: { creatorId, caseId, name: "Monthly", priceCents: 999, intervalDays: 30, casesPerInterval: 10 } });
    const sub = await prisma.subscription.create({ data: { userId, planId: plan.id, status: "ACTIVE", priceCents: 999, intervalDays: 30, casesPerInterval: 10, credits: 10 } });
    return (await openFromSubscription(userId, sub.id, 10, key())).openings.map((o) => o.photo.id);
  },
  streak: async () => {
    const goal = await prisma.streakGoal.create({ data: { creatorId, caseId, days: 3, rewardCases: 10 } });
    const reward = await prisma.streakReward.create({ data: { userId, goalId: goal.id, caseId, runStartDay: 1, milestone: 3, cases: 10, credits: 10 } });
    return (await openFromStreakReward(userId, reward.id, 10, key())).openings.map((o) => o.photo.id);
  },
};

describe("flag off (the default): draws are exactly as before", () => {
  it("a hidden or taken-down photo can still be drawn, and openings record nothing left out", async () => {
    await ownOtherCommons();
    const dealt = await paths.paid();
    // The two photos the member doesn't own yet come first (anti-duplicate rule), hidden or not.
    expect(dealt.slice(0, 2).sort()).toEqual([hidden, takenDown].sort());
    expect((await prisma.opening.findMany()).every((o) => o.excludedPhotoIds.length === 0)).toBe(true);
  });

  it("a rarity whose only photo is hidden doesn't close the drop: the purchase is created as before", async () => {
    await hideByModerator(photoIds.get(18)!);
    await expect(createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" })).resolves.toMatchObject({ status: "PENDING" });
    expect((await casePage()).case.active).toBe(true);
  });
});

describe("flag on: a hidden or taken-down photo is never dealt", () => {
  beforeEach(() => setFlag(true));

  for (const [name, open] of Object.entries(paths)) {
    it(`${name}: draws only the other photos of the rarity, and records the photos left out`, async () => {
      await ownOtherCommons();
      const dealt = await open();
      expect(dealt.length).toBeGreaterThan(0);
      expect(dealt).not.toContain(hidden);
      expect(dealt).not.toContain(takenDown);
      const openings = await prisma.opening.findMany();
      expect(openings.every((o) => [...o.excludedPhotoIds].sort().join() === [hidden, takenDown].sort().join())).toBe(true);
    });
  }

  // Owned copies come from earlier draws only here, so the verification can rebuild the collection draw by draw.
  it("the draws still verify once the seed is revealed: rarity rolled with the published odds, photo from the recorded pool", async () => {
    await prisma.case.update({ where: { id: caseId }, data: { drawConfig: ALL_COMMON } });
    await paths.paid();
    await paths.paid();
    const report = await rotateSeed(userId);
    expect(report.checked).toBe(20);
    expect([report.mismatches, report.photoMismatches, report.photoUnverifiable]).toEqual([[], [], []]);
  });

  it("verification uses the recorded pool: an opening claiming its own photo was left out no longer verifies", async () => {
    await prisma.case.update({ where: { id: caseId }, data: { drawConfig: ALL_COMMON } });
    await paths.paid();
    const o = await prisma.opening.findFirstOrThrow({ orderBy: { nonce: "asc" } });
    await prisma.$executeRawUnsafe(`ALTER TABLE "Opening" DISABLE TRIGGER "Opening_append_only"`);
    await prisma.$executeRaw`UPDATE "Opening" SET "excludedPhotoIds" = ARRAY[${o.photoId}]::TEXT[] WHERE "id" = ${o.id}`;
    await prisma.$executeRawUnsafe(`ALTER TABLE "Opening" ENABLE TRIGGER "Opening_append_only"`);
    const report = await rotateSeed(userId);
    expect(report.photoMismatches.map((m) => m.openingId)).toEqual([o.id]);
  });

  it("odds shown = odds used: the published rates are unchanged and every rarity is the one the fair numbers give", async () => {
    // Default odds; #1 and #2 (Common) are out of the draw.
    const page = await casePage();
    expect(page.rarities.map((r: { baseRate: number }) => r.baseRate)).toEqual(DEFAULT_DRAW_CONFIG.rates);
    expect(page.rarities.map((r: { photoCount: number }) => r.photoCount)).toEqual([5, 5, 3, 2, 1]);
    expect(page.series.photoCount).toBe(16);
    expect(page.case.active).toBe(true);
    const ids = (await paths.paid()).concat(await paths.paid());
    expect(ids).not.toContain(hidden);
    expect(ids).not.toContain(takenDown);
    const seed = await prisma.serverSeed.findFirstOrThrow({ where: { userId, revealedAt: null } });
    await rotateSeed(userId);
    const revealed = await prisma.serverSeed.findUniqueOrThrow({ where: { id: seed.id } });
    const tiers = parseTiers((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).rarities);
    for (const o of await prisma.opening.findMany({ orderBy: { nonce: "asc" } })) {
      const [u1] = drawFloats(revealed.seed, o.clientSeed, o.nonce);
      expect(o.rarity).toBe(tiers[rollRarity(u1, { sinceLegendary: o.pityLegendaryBefore, sinceRare: o.pityRareBefore }, DEFAULT_DRAW_CONFIG)].key);
    }
  });

  it("a completed collection no longer needs the hidden photos, and a hidden bonus photo is not granted", async () => {
    const bonus = photoIds.get(99)!;
    await hideByModerator(bonus);
    await ownOtherCommons();
    const others = [...photoIds].filter(([n]) => n > 7 && n !== 99).map(([, id]) => id);
    await prisma.inventoryItem.createMany({ data: others.map((photoId) => ({ userId, photoId, quantity: 1, source: "DRAW" as const })) });
    const res = await createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" }).then((p) => confirmPayment(p.id, `ref_${p.id}`));
    expect(res.seriesCompleted).toBe(true);
    expect(await prisma.inventoryItem.count({ where: { userId, photoId: { in: [hidden, takenDown, bonus] } } })).toBe(0);
    const collection = await getCollection(userId, CASE);
    expect([collection.owned, collection.total]).toEqual([16, 16]);
  });
});

describe("flag on: a rarity left without photos closes the drop", () => {
  beforeEach(() => setFlag(true));
  const legendary = () => photoIds.get(18)!;

  it("finds the empty rarities the draw can reach (the top one through its pity even without a rate)", () => {
    const tiers = parseTiers([{ key: "A", label: "A", color: "#000000", shards: 1 }, { key: "B", label: "B", color: "#000000", shards: 1 }]);
    const cfg: DrawConfig = { rates: [1, 0], pity: { softStart: 5, softStep: 0.1, hard: 10, rareEvery: PITY_DISABLED, rareFrom: 1 } };
    expect([reachable(cfg, 0), reachable(cfg, 1)]).toEqual([true, true]);
    expect(reachable({ ...cfg, pity: { ...cfg.pity, softStart: PITY_DISABLED - 2, hard: PITY_DISABLED } }, 1)).toBe(false);
    expect(emptyRarities(cfg, tiers, [{ id: "a", rarity: "A" }, { id: "b", rarity: "B" }], new Set(["b"]))).toEqual(["B"]);
    expect(emptyRarities(cfg, tiers, [{ id: "a", rarity: "A" }, { id: "b", rarity: "B" }], new Set())).toEqual([]);
  });

  it("no opening by any path, nothing charged or spent; the case page shows it unavailable with the same odds; restoring reopens it", async () => {
    await hideByModerator(legendary());
    await expect(createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" })).rejects.toMatchObject({ code: "CASE_UNAVAILABLE" });
    for (const open of Object.values(paths)) await expect(open()).rejects.toMatchObject({ code: "CASE_UNAVAILABLE" });
    expect(await prisma.purchase.count()).toBe(0);
    expect(await prisma.opening.count()).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).referralCredits).toBe(10);
    expect((await prisma.shardBalance.findFirstOrThrow({ where: { userId } })).balance).toBe(500);

    const page = await casePage();
    expect(page.case.active).toBe(false);
    expect(page.rarities.map((r: { baseRate: number }) => r.baseRate)).toEqual(DEFAULT_DRAW_CONFIG.rates);
    expect(page.rarities.at(-1).photoCount).toBe(0);
    const collection = await getCollection(userId, CASE);
    expect([collection.buyCases, collection.craftCases]).toEqual([[], []]);

    await restorePhoto(adminId, legendary());
    expect((await casePage()).case.active).toBe(true);
    await expect(paths.paid()).resolves.toHaveLength(10);
  });

  it("a payment confirmed after the rarity emptied deals nothing and rolls back (the webhook can retry once a photo is restored)", async () => {
    const p = await createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" });
    await hideByModerator(legendary());
    await expect(confirmPayment(p.id, "ref")).rejects.toMatchObject({ code: "CASE_UNAVAILABLE" });
    expect(await prisma.purchase.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: "PENDING" });
    expect(await prisma.opening.count()).toBe(0);
  });
});

describe("holders of a hidden photo: unchanged", () => {
  it.each([false, true])("flag %s: the copy stays in the collection, shown as removed, without its image", async (on) => {
    await setFlag(on);
    await prisma.inventoryItem.create({ data: { userId, photoId: hidden, quantity: 2, source: "DRAW" } });
    const photo = (await getCollection(userId, CASE)).photos.find((p) => p.id === hidden)!;
    expect(photo).toMatchObject({ quantity: 2, removed: true, imageUrl: null, thumbUrl: null });
  });
});
