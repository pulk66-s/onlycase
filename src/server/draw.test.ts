import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { caseCraftCost, DEFAULT_DRAW_CONFIG, DEFAULT_SHARD_CONFIG } from "@/lib/draw/config";
import { getCollection } from "./collection";
import { craftCase } from "./craft";
import { prisma } from "./db";
import { decraft } from "./decraft";
import { createDemoSeries } from "./demo";
import { addsSpareCopy, fulfillPurchase } from "./draw";
import { resetFlagCache } from "./flags";
import { nextPity } from "@/lib/draw/engine";
import { drawFloats } from "@/lib/draw/fairness";
import { FOIL_CHANCE, isFoil } from "@/lib/draw/foil";
import { getProfile } from "./profile";
import { confirmPayment, createPurchase, weeklySpendCents } from "./purchases";
import { getFairnessState, rotateSeed, setClientSeed, verifySeed } from "./seeds";
import { getCaseStats } from "./stats";
import { createUser } from "./users";

let userId: string;
let caseId: string;
let seriesId: string;
const CASE = "golden-hour";

beforeEach(async () => {
  await resetDb();
  const demo = await createDemoSeries();
  caseId = demo.case.id;
  seriesId = demo.series.id;
  userId = (await createUser({ email: "fan@test.local", username: "fan", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() })).id;
  await setClientSeed(userId, "test-seed");
});

const key = () => randomUUID();

async function buyAndOpen(quantity: 1 | 10, uid = userId) {
  const p = await createPurchase({ userId: uid, caseSlug: CASE, quantity, idempotencyKey: key(), provider: "mock" });
  return confirmPayment(p.id, `ref_${p.id}`);
}

const setPity = (sinceLegendary: number, sinceRare = 0) =>
  prisma.pityState.upsert({
    where: { userId_caseId: { userId, caseId } },
    create: { userId, caseId, sinceLegendary, sinceRare },
    update: { sinceLegendary, sinceRare },
  });

describe("purchase", () => {
  it("rejects a user whose age is not verified", async () => {
    const minor = await createUser({ email: "x@test.local", username: "x" });
    await setClientSeed(minor.id, "minor-seed");
    await expect(
      createPurchase({ userId: minor.id, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" }),
    ).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
  });

  it("rejects a quantity other than 1 or 10", async () => {
    await expect(
      createPurchase({ userId, caseSlug: CASE, quantity: 3, idempotencyKey: key(), provider: "mock" }),
    ).rejects.toMatchObject({ code: "INVALID_QUANTITY" });
  });

  it("uses the unit price or the bundle price", async () => {
    const one = await createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" });
    const ten = await createPurchase({ userId, caseSlug: CASE, quantity: 10, idempotencyKey: key(), provider: "mock" });
    expect([one.amountCents, ten.amountCents]).toEqual([299, 2690]);
  });

  it("is idempotent: same key = same purchase, even in parallel", async () => {
    const k = key();
    const args = { userId, caseSlug: CASE, quantity: 1, idempotencyKey: k, provider: "mock" };
    const [a, b, c] = await Promise.all([createPurchase(args), createPurchase(args), createPurchase(args)]);
    expect(new Set([a.id, b.id, c.id]).size).toBe(1);
    expect(await prisma.purchase.count()).toBe(1);
    await expect(createPurchase({ ...args, quantity: 10 })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("applies the weekly spending limit, even in parallel", async () => {
    await prisma.user.update({ where: { id: userId }, data: { weeklySpendLimitCents: 1000 } });
    const attempts = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" }),
      ),
    );
    // 3 × €2.99 = €8.97 ≤ €10; the 4th would exceed it.
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(3);
    for (const a of attempts.filter((a) => a.status === "rejected")) {
      expect((a as PromiseRejectedResult).reason).toMatchObject({ code: "SPEND_LIMIT_REACHED" });
    }
  });
});

describe("dealing the draws", () => {
  it("refuses to draw an unpaid purchase", async () => {
    const p = await createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" });
    await expect(fulfillPurchase(p.id)).rejects.toMatchObject({ code: "PURCHASE_NOT_PAID" });
  });

  it("x10: consecutive nonces, consistent inventory, shards and pity", async () => {
    const res = await buyAndOpen(10);
    expect(res.openings.map((o) => o.nonce)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(res.openings.some((o) => ["RARE", "EPIC", "LEGENDARY"].includes(o.rarity))).toBe(true); // Rare+ guarantee

    const items = await prisma.inventoryItem.findMany({ where: { userId } });
    expect(items.reduce((s, i) => s + i.quantity, 0)).toBe(10);
    expect(items.length).toBe(res.openings.filter((o) => o.isNew).length);

    const shards = res.openings.reduce((s, o) => s + o.shardsGained, 0);
    expect(res.shardBalance).toBe(shards);
    const ledger = await prisma.shardTransaction.aggregate({ where: { userId }, _sum: { delta: true } });
    expect(ledger._sum.delta ?? 0).toBe(shards);

    const purchase = await prisma.purchase.findFirstOrThrow({ where: { userId } });
    expect(purchase.status).toBe("FULFILLED");
    expect((await prisma.serverSeed.findFirstOrThrow({ where: { userId, revealedAt: null } })).nextNonce).toBe(10);
  });

  it("is idempotent: a replayed webhook returns the same draws", async () => {
    const p = await createPurchase({ userId, caseSlug: CASE, quantity: 10, idempotencyKey: key(), provider: "mock" });
    const first = await confirmPayment(p.id, "ref");
    const again = await Promise.all([confirmPayment(p.id, "ref"), fulfillPurchase(p.id)]);
    for (const r of again) expect(r.openings).toEqual(first.openings);
    expect(await prisma.opening.count()).toBe(10);
  });

  it("simultaneous purchases: unique nonces, replayable pity", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => buyAndOpen(10)));
    const nonces = results.flatMap((r) => r.openings.map((o) => o.nonce)).sort((a, b) => a - b);
    expect(nonces).toEqual(Array.from({ length: 50 }, (_, i) => i));

    // The pity recorded before each draw must follow the sequence of draws exactly.
    const openings = await prisma.opening.findMany({ where: { userId }, orderBy: { nonce: "asc" } });
    let leg = 0, rare = 0;
    for (const o of openings) {
      expect([o.pityLegendaryBefore, o.pityRareBefore]).toEqual([leg, rare]);
      leg = o.rarity === "LEGENDARY" ? 0 : leg + 1;
      rare = ["RARE", "EPIC", "LEGENDARY"].includes(o.rarity) ? 0 : rare + 1;
    }
    const pity = await prisma.pityState.findUniqueOrThrow({ where: { userId_caseId: { userId, caseId } } });
    expect([pity.sinceLegendary, pity.sinceRare]).toEqual([leg, rare]);
  });

  it("hard pity: the 90th opening without a legendary gives one", async () => {
    await setPity(89);
    const res = await buyAndOpen(1);
    expect(res.openings[0].rarity).toBe("LEGENDARY");
    expect(res.pity.sinceLegendary).toBe(0);
  });

  it("Rare+ guarantee at the 10th opening", async () => {
    await setPity(0, 9);
    const res = await buyAndOpen(1);
    expect(["RARE", "EPIC", "LEGENDARY"]).toContain(res.openings[0].rarity);
  });

  it("the draw log can be neither modified nor deleted", async () => {
    await buyAndOpen(1);
    const o = await prisma.opening.findFirstOrThrow();
    await expect(prisma.opening.update({ where: { id: o.id }, data: { isNew: false } })).rejects.toThrow(/append-only/);
    await expect(prisma.opening.delete({ where: { id: o.id } })).rejects.toThrow(/append-only/);
  });
});

describe("crafting cases with shards", () => {
  const giveShards = (balance: number) =>
    prisma.shardBalance.upsert({
      where: { userId_seriesId: { userId, seriesId } },
      create: { userId, seriesId, balance },
      update: { balance },
    });
  const balance = async () => (await prisma.shardBalance.findUniqueOrThrow({ where: { userId_seriesId: { userId, seriesId } } })).balance;
  const craft = (idem = key()) => craftCase(userId, CASE, idem);
  // Default odds and shard values: 10 x (0.6*1 + 0.25*3 + 0.1*10 + 0.04*30 + 0.01*100) = 45.5, rounded up.
  const COST = 46;

  it("costs ten average duplicates of the case", () => {
    expect(caseCraftCost(DEFAULT_DRAW_CONFIG, DEFAULT_SHARD_CONFIG)).toBe(COST);
  });

  it("refuses without enough shards, and leaves no trace", async () => {
    await giveShards(COST - 1);
    await expect(craft()).rejects.toMatchObject({ code: "INSUFFICIENT_SHARDS" });
    expect(await balance()).toBe(COST - 1);
    expect(await prisma.purchase.count()).toBe(0);
    expect(await prisma.opening.count()).toBe(0);
  });

  it("debits the cost and deals one normal opening, recorded as a free 'shards' purchase", async () => {
    await giveShards(100);
    const res = await craft();
    expect(res.cost).toBe(COST);
    expect(res.openings).toHaveLength(1);
    expect(res.shardBalance).toBe(100 - COST + res.openings[0].shardsGained);

    const purchase = await prisma.purchase.findUniqueOrThrow({ where: { id: res.purchaseId } });
    expect(purchase).toMatchObject({ provider: "shards", amountCents: 0, quantity: 1, status: "FULFILLED" });
    expect(await prisma.shardTransaction.count({ where: { userId, reason: "CRAFT", delta: -COST } })).toBe(1);
    expect(await prisma.inventoryItem.count({ where: { userId } })).toBe(1);
  });

  it("is idempotent per key: a replay returns the same draw without spending again", async () => {
    await giveShards(200);
    const idem = key();
    const first = await craft(idem);
    const after = await balance();
    const again = await craft(idem);
    expect(again.purchaseId).toBe(first.purchaseId);
    expect(again.openings.map((o) => o.photo.id)).toEqual(first.openings.map((o) => o.photo.id));
    expect(await balance()).toBe(after);
    expect(await prisma.opening.count()).toBe(1);
  });

  it("simultaneous crafts with shards for only one: exactly one goes through", async () => {
    await giveShards(COST + 10);
    const attempts = await Promise.allSettled([craft(), craft()]);
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect(attempts.find((a) => a.status === "rejected")).toMatchObject({ reason: { code: "INSUFFICIENT_SHARDS" } });
    expect(await prisma.opening.count()).toBe(1);
  });

  it("does not count towards the weekly spending limit or the purchase count", async () => {
    await giveShards(500);
    await craft();
    expect(await weeklySpendCents(prisma, userId)).toBe(0);
    expect((await getProfile(userId)).stats).toMatchObject({ purchases: 0, openings: 1, totalSpentCents: 0 });
  });

  it("advances the pity counters like any other opening", async () => {
    await giveShards(500);
    // Counters away from zero, so the update shows whatever the draw lands on (a legendary resets both to 0).
    const before = { sinceLegendary: 5, sinceRare: 3 };
    await setPity(before.sinceLegendary, before.sinceRare);
    const res = await craft();
    const pity = await prisma.pityState.findUniqueOrThrow({ where: { userId_caseId: { userId, caseId } } });
    expect({ sinceLegendary: pity.sinceLegendary, sinceRare: pity.sinceRare }).toEqual(nextPity(before, res.openings[0].tier.index, DEFAULT_DRAW_CONFIG));
    expect(pity).not.toMatchObject(before);
    expect(res.pity).toEqual(nextPity(before, res.openings[0].tier.index, DEFAULT_DRAW_CONFIG));
  });

  it("refuses an unavailable case, and the creator's own case", async () => {
    await giveShards(500);
    await prisma.case.update({ where: { id: caseId }, data: { active: false } });
    await expect(craft()).rejects.toMatchObject({ code: "CASE_UNAVAILABLE" });
    await prisma.case.update({ where: { id: caseId }, data: { active: true } });
    const creatorUserId = (await prisma.creator.findFirstOrThrow()).userId;
    await setClientSeed(creatorUserId, "creator-seed");
    await expect(craftCase(creatorUserId, CASE, key())).rejects.toMatchObject({ code: "OWN_CASE" });
  });

  it("requires a verified age and a client seed", async () => {
    const minor = await createUser({ email: "m@test.local", username: "m" });
    await setClientSeed(minor.id, "minor-seed");
    await expect(craftCase(minor.id, CASE, key())).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
    const noSeed = await createUser({ email: "n@test.local", username: "n", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() });
    await expect(craftCase(noSeed.id, CASE, key())).rejects.toMatchObject({ code: "CLIENT_SEED_REQUIRED" });
  });

  it("completing the series by a crafted opening grants the bonus photo, only once", async () => {
    const photos = await prisma.photo.findMany({ where: { seriesId, isBonus: false }, orderBy: { number: "asc" } });
    await prisma.inventoryItem.createMany({
      data: photos.slice(0, -1).map((p) => ({ userId, photoId: p.id, quantity: 1, source: "DRAW" as const })),
    });
    await giveShards(500);
    await setPity(89); // the next opening is the guaranteed legendary: the one missing photo
    const res = await craft();
    expect(res.openings[0].photo.id).toBe(photos[photos.length - 1].id);
    expect(res.seriesCompleted).toBe(true);

    const bonus = await prisma.photo.findFirstOrThrow({ where: { seriesId, isBonus: true } });
    const item = await prisma.inventoryItem.findUniqueOrThrow({ where: { userId_photoId: { userId, photoId: bonus.id } } });
    expect(item.source).toBe("REWARD");
    expect(await prisma.seriesCompletion.count()).toBe(1);
    expect((await buyAndOpen(1)).seriesCompleted).toBe(false);
  });

  it("still crafts once the series is complete: the shards stay spendable, the opening is a duplicate", async () => {
    const photos = await prisma.photo.findMany({ where: { seriesId, isBonus: false } });
    await prisma.inventoryItem.createMany({ data: photos.map((p) => ({ userId, photoId: p.id, quantity: 1, source: "DRAW" as const })) });
    await prisma.seriesCompletion.create({ data: { userId, seriesId } });
    await giveShards(100);
    const { slug } = await prisma.series.findUniqueOrThrow({ where: { id: seriesId } });
    expect((await getCollection(userId, slug)).craftCases.map((c) => c.slug)).toEqual([CASE]);

    const res = await craft();
    expect(res.openings).toHaveLength(1);
    expect(res.openings[0].isNew).toBe(false);
    expect(res.seriesCompleted).toBe(false);
    expect(res.shardBalance).toBe(100 - COST + res.openings[0].shardsGained);
  });
});

describe("provably fair draw", () => {
  it("rotation reveals the seed and all draws verify", async () => {
    await buyAndOpen(10);
    await setClientSeed(userId, "my-seed");
    await buyAndOpen(10);
    const before = await prisma.serverSeed.findFirstOrThrow({ where: { userId, revealedAt: null } });

    const report = await rotateSeed(userId);
    expect(report.seed.hash).toBe(before.hash);
    expect(report.hashMatches).toBe(true);
    expect(report.checked).toBe(20);
    expect(report.mismatches).toEqual([]);
    expect(report.photoMismatches).toEqual([]);
    expect(report.photoUnverifiable).toEqual([]);

    const active = await prisma.serverSeed.findFirstOrThrow({ where: { userId, revealedAt: null } });
    expect(active.hash).not.toBe(before.hash);
    await setClientSeed(userId, "after-rotation");
    expect((await buyAndOpen(1)).openings[0].nonce).toBe(0);
  });

  it("the active seed is never in plain text in the database; it is after reveal", async () => {
    await buyAndOpen(1);
    const active = await prisma.serverSeed.findFirstOrThrow({ where: { userId, revealedAt: null } });
    expect(active.seed).toBe("");
    expect(active.salt).toHaveLength(64);
    const report = await rotateSeed(userId);
    expect(report.hashMatches).toBe(true);
    const revealed = await prisma.serverSeed.findUniqueOrThrow({ where: { id: active.id } });
    expect(revealed.seed).toHaveLength(64);
  });

  it("the client seed is chosen after the hash: rejected until it is set, cleared by rotation", async () => {
    expect((await getFairnessState(userId)).clientSeedBound).toBe(true);
    await rotateSeed(userId);
    expect((await getFairnessState(userId)).clientSeedBound).toBe(false);
    await expect(
      createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" }),
    ).rejects.toMatchObject({ code: "CLIENT_SEED_REQUIRED" });
    await setClientSeed(userId, "chosen-after");
    expect((await buyAndOpen(1)).openings).toHaveLength(1);
  });

  it("refuses rotation while a purchase is in progress", async () => {
    await createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" });
    await expect(rotateSeed(userId)).rejects.toMatchObject({ code: "ROTATION_BLOCKED" });
  });

  it("verification covers openings crafted with shards between purchases", async () => {
    await buyAndOpen(10);
    await prisma.shardBalance.upsert({
      where: { userId_seriesId: { userId, seriesId } },
      create: { userId, seriesId, balance: 500 },
      update: { balance: 500 },
    });
    await craftCase(userId, CASE, key());
    await craftCase(userId, CASE, key());
    await buyAndOpen(10);
    const seedId = (await prisma.serverSeed.findFirstOrThrow({ where: { userId, revealedAt: null } })).id;
    await rotateSeed(userId);
    const report = await verifySeed(userId, seedId);
    expect(report.checked).toBe(22);
    expect(report.mismatches).toEqual([]);
    expect(report.photoMismatches).toEqual([]);
  });

  it("detects a tampered photo in the draw log", async () => {
    await buyAndOpen(10);
    const seedId = (await prisma.serverSeed.findFirstOrThrow({ where: { userId, revealedAt: null } })).id;
    await rotateSeed(userId);
    // The first opening whose rarity has another photo to swap in (a rarity with a single photo, e.g. one legendary, has none).
    let swap: { o: { id: string }; other: { id: string } } | null = null;
    for (const o of await prisma.opening.findMany({ where: { serverSeedId: seedId }, orderBy: { nonce: "asc" } })) {
      const other = await prisma.photo.findFirst({ where: { rarity: o.rarity, isBonus: false, id: { not: o.photoId } } });
      if (other) { swap = { o, other }; break; }
    }
    if (!swap) throw new Error("no opening has another photo of its rarity");
    const { o, other } = swap;
    // The trigger forbids modification: we disable it for the duration of the test to simulate a tampered database.
    await prisma.$executeRawUnsafe('ALTER TABLE "Opening" DISABLE TRIGGER "Opening_append_only"');
    try {
      await prisma.opening.update({ where: { id: o.id }, data: { photoId: other.id } });
    } finally {
      await prisma.$executeRawUnsafe('ALTER TABLE "Opening" ENABLE TRIGGER "Opening_append_only"');
    }
    const report = await verifySeed(userId, seedId);
    expect(report.photoMismatches.map((m) => m.openingId)).toContain(o.id);
  });

  it("rejects an invalid client seed", async () => {
    await expect(setClientSeed(userId, "no spaces allowed")).rejects.toMatchObject({ code: "INVALID_CLIENT_SEED" });
  });
});

describe("public stats", () => {
  it("aggregate draws without personal data", async () => {
    await buyAndOpen(10);
    const stats = await getCaseStats(CASE);
    expect(stats.totalOpenings).toBe(10);
    expect(stats.rarities.reduce((s, r) => s + r.observedCount, 0)).toBe(10);
    expect(stats.rarities.find((r) => r.key === "LEGENDARY")!.consolidatedRate).toBeCloseTo(0.018, 2);
    expect(JSON.stringify(stats)).not.toContain(userId);
  });
});

describe("foil cards", () => {
  it("a draw is foil from the third fair number, counted in the inventory and verifiable", async () => {
    for (let i = 0; i < 6; i++) await buyAndOpen(10);
    const openings = await prisma.opening.findMany({ where: { userId }, orderBy: { nonce: "asc" } });
    expect(openings.every((o) => o.foilChance === FOIL_CHANCE)).toBe(true);
    const inv = await prisma.inventoryItem.findMany({ where: { userId } });
    for (const it of inv) expect(it.foils).toBe(openings.filter((o) => o.photoId === it.photoId && o.foil).length);

    const seedId = openings[0].serverSeedId;
    const report = await rotateSeed(userId);
    expect(report.foilMismatches).toEqual([]);
    const seed = await prisma.serverSeed.findUniqueOrThrow({ where: { id: seedId } });
    for (const o of openings) expect(o.foil).toBe(isFoil(drawFloats(seed.seed, o.clientSeed, o.nonce)[2], FOIL_CHANCE));
  });

  it("with the foils flag off, no draw is foil and none carries a foil roll", async () => {
    await prisma.featureFlag.create({ data: { key: "foils", enabled: false } });
    resetFlagCache();
    try {
      for (let i = 0; i < 6; i++) await buyAndOpen(10);
    } finally {
      await prisma.featureFlag.deleteMany({ where: { key: "foils" } });
      resetFlagCache();
    }
    const openings = await prisma.opening.findMany({ where: { userId } });
    expect(openings).toHaveLength(60);
    // No roll at all (foilChance null), not just an unlucky one: like the openings made before foils.
    expect(openings.every((o) => !o.foil && o.foilChance === null)).toBe(true);
    expect(await prisma.inventoryItem.count({ where: { userId, foils: { gt: 0 } } })).toBe(0);
    expect((await rotateSeed(userId)).foilMismatches).toEqual([]);
  });

  it("verification catches a foil that the draw didn't give, and skips openings made before foils", async () => {
    await buyAndOpen(10);
    const [a, b] = await prisma.opening.findMany({ where: { userId }, orderBy: { nonce: "asc" }, take: 2 });
    // The trigger forbids modification: disabled for the duration of the test to simulate a tampered database.
    await prisma.$executeRawUnsafe('ALTER TABLE "Opening" DISABLE TRIGGER "Opening_append_only"');
    try {
      await prisma.opening.update({ where: { id: a.id }, data: { foil: !a.foil } });
      // An opening from before foils: no roll recorded, never foil.
      await prisma.opening.update({ where: { id: b.id }, data: { foil: false, foilChance: null } });
    } finally {
      await prisma.$executeRawUnsafe('ALTER TABLE "Opening" ENABLE TRIGGER "Opening_append_only"');
    }
    const report = await rotateSeed(userId);
    expect(report.foilMismatches).toEqual([{ openingId: a.id, nonce: a.nonce, expected: a.foil, actual: !a.foil }]);
  });
});

describe("shardsOnDecraftOnly: a duplicate pays its shards once, on decraft", () => {
  const PER_DUPLICATE = DEFAULT_SHARD_CONFIG.perDuplicate;
  /** The member owns a copy of every photo: every draw is a duplicate. Returns the copies owned. */
  const ownEverything = async () => {
    const photos = await prisma.photo.findMany({ where: { seriesId, isBonus: false } });
    await prisma.inventoryItem.createMany({ data: photos.map((p) => ({ userId, photoId: p.id, quantity: 1, source: "DRAW" as const })), skipDuplicates: true });
    return copies();
  };
  async function withShardsOnDecraftOnly<T>(fn: () => Promise<T>): Promise<T> {
    await prisma.featureFlag.create({ data: { key: "shardsOnDecraftOnly", enabled: true } });
    resetFlagCache();
    try {
      return await fn();
    } finally {
      await prisma.featureFlag.deleteMany({ where: { key: "shardsOnDecraftOnly" } });
      resetFlagCache();
    }
  }
  const ledger = (reason?: "DUPLICATE" | "DECRAFT") => prisma.shardTransaction.findMany({ where: { userId, ...(reason && { reason }) } });
  /** Copies of drawable photos (the bonus photo, granted once the series is complete, is left out). */
  const copies = async () => (await prisma.inventoryItem.aggregate({ where: { userId, photo: { isBonus: false } }, _sum: { quantity: true } }))._sum.quantity ?? 0;

  it("off (the default): a duplicate credits its value at draw time, and the answer keeps exactly its former fields", async () => {
    const owned = await ownEverything();
    const res = await buyAndOpen(10);
    expect(res.openings.every((o) => !o.isNew)).toBe(true);
    for (const o of res.openings) {
      // The same answer as before the flag existed: no extra field, the value of the rarity credited.
      expect(Object.keys(o).sort()).toEqual(["foil", "index", "isNew", "nonce", "photo", "rarity", "shardsGained", "tier"]);
      expect(o.shardsGained).toBe(PER_DUPLICATE[o.tier.index]);
    }
    const total = res.openings.reduce((a, o) => a + o.shardsGained, 0);
    expect(res.shardBalance).toBe(total);
    const dups = await ledger("DUPLICATE");
    expect(dups).toHaveLength(10);
    expect(dups.reduce((a, t) => a + t.delta, 0)).toBe(total);
    const rows = await prisma.opening.findMany({ where: { userId }, orderBy: { index: "asc" } });
    expect(rows.map((r) => r.shardsGained)).toEqual(res.openings.map((o) => o.shardsGained));
    expect(await copies()).toBe(owned + 10);
    // Nothing counted as credited while the flag is off: decraft keeps paying every copy, as today.
    expect(await prisma.inventoryItem.count({ where: { userId, creditedCopies: { gt: 0 } } })).toBe(0);
    // A replay returns the very same answer.
    expect((await fulfillPurchase(res.purchaseId)).openings).toEqual(res.openings);
  });

  /** What the draw should do for each opening, replaying the rule from what was held before (addsSpareCopy). */
  const expectedPaidOnDecraft = (openings: { photo: { id: string }; foil: boolean }[], held: Map<string, { quantity: number; foils: number }>) =>
    openings.map((o) => addsSpareCopy(held, o.photo.id, o.foil));
  const heldEverything = async (foils: number) =>
    new Map((await prisma.photo.findMany({ where: { seriesId, isBonus: false } })).map((p) => [p.id, { quantity: 1, foils }]));

  it("on: a ×10 of duplicates credits nothing, writes no DUPLICATE line, adds the copies and gives their decraft value", async () => {
    const owned = await ownEverything();
    const held = await heldEverything(0);
    const res = await withShardsOnDecraftOnly(() => buyAndOpen(10));
    expect(res.openings.every((o) => !o.isNew)).toBe(true);
    // One rule for every draw of the ×10 (the flags are read once per purchase). Holding no foil, every copy is one
    // decraft can take, but a second foil of the same photo in the ×10 (it can't be).
    const paid = expectedPaidOnDecraft(res.openings, held);
    res.openings.forEach((o, i) => {
      const value = PER_DUPLICATE[o.tier.index];
      if (paid[i]) expect(o).toMatchObject({ shardsGained: 0, decraftValue: value });
      else expect(o).toMatchObject({ foil: true, shardsGained: value });
      if (!paid[i]) expect(o).not.toHaveProperty("decraftValue");
    });
    const credited = res.openings.filter((o) => o.shardsGained > 0);
    expect(res.shardBalance).toBe(credited.reduce((a, o) => a + o.shardsGained, 0));
    expect((await ledger()).map((t) => t.delta).sort()).toEqual(credited.map((o) => o.shardsGained).sort());
    const rows = await prisma.opening.findMany({ where: { userId }, orderBy: { index: "asc" } });
    expect(rows.map((r) => r.shardsGained)).toEqual(res.openings.map((o) => o.shardsGained));
    expect(await copies()).toBe(owned + 10);
    // A replay (the flag since switched off) gives back the same answer, decraft values included.
    expect((await fulfillPurchase(res.purchaseId)).openings).toEqual(res.openings);
  });

  it("on: decrafting the copies paid on decraft pays what the opening announced, once", async () => {
    await ownEverything();
    const { gained, credited } = await withShardsOnDecraftOnly(async () => {
      const r = await buyAndOpen(10);
      const paid = r.openings.filter((o) => o.decraftValue !== undefined);
      // Foils included: decraft takes a regular copy, which the foil made spare.
      const out = await decraft(userId, paid.map((o) => ({ photoId: o.photo.id, count: 1 })));
      expect(out.gained).toBe(paid.reduce((a, o) => a + o.decraftValue!, 0));
      return { gained: out.gained, credited: r.openings.reduce((a, o) => a + o.shardsGained, 0) };
    });
    expect((await prisma.shardBalance.findUniqueOrThrow({ where: { userId_seriesId: { userId, seriesId } } })).balance).toBe(gained + credited);
    expect((await ledger("DECRAFT")).reduce((a, t) => a + t.delta, 0)).toBe(gained);
    expect((await ledger("DUPLICATE")).reduce((a, t) => a + t.delta, 0)).toBe(credited);
  });

  it("on, but decrafting off: duplicates credit at draw time as before (nothing would ever pay them)", async () => {
    await ownEverything();
    await prisma.featureFlag.create({ data: { key: "decraft", enabled: false } });
    try {
      const res = await withShardsOnDecraftOnly(() => buyAndOpen(10));
      for (const o of res.openings) {
        expect(o.shardsGained).toBe(PER_DUPLICATE[o.tier.index]);
        expect(o).not.toHaveProperty("decraftValue");
      }
      expect(await ledger("DUPLICATE")).toHaveLength(10);
      expect(res.shardBalance).toBe(res.openings.reduce((a, o) => a + o.shardsGained, 0));
    } finally {
      await prisma.featureFlag.deleteMany({ where: { key: "decraft" } });
      resetFlagCache();
    }
  });

  it("on, a foil already held: a foil duplicate (never decraftable) credits at draw time, a regular one on decraft; decraft agrees", async () => {
    // One copy of every photo, and it is a foil: a new foil never becomes spare, a regular copy always does.
    const photos = await prisma.photo.findMany({ where: { seriesId, isBonus: false } });
    await prisma.inventoryItem.createMany({ data: photos.map((p) => ({ userId, photoId: p.id, quantity: 1, foils: 1, source: "DRAW" as const })) });
    const openings = await withShardsOnDecraftOnly(async () => [...(await buyAndOpen(10)).openings, ...(await buyAndOpen(10)).openings, ...(await buyAndOpen(10)).openings]);
    for (const o of openings) {
      const value = PER_DUPLICATE[o.tier.index];
      if (o.foil) {
        expect(o).toMatchObject({ shardsGained: value });
        expect(o).not.toHaveProperty("decraftValue");
      } else {
        expect(o).toMatchObject({ shardsGained: 0, decraftValue: value });
      }
    }
    // Decraft can take exactly the copies paid on decraft, photo by photo, and not one more.
    const paidPerPhoto = new Map<string, number>();
    for (const o of openings) if (o.decraftValue !== undefined) paidPerPhoto.set(o.photo.id, (paidPerPhoto.get(o.photo.id) ?? 0) + 1);
    const [first] = paidPerPhoto.keys();
    await expect(decraft(userId, [{ photoId: first, count: paidPerPhoto.get(first)! + 1 }])).rejects.toMatchObject({ code: "NOT_DECRAFTABLE" });
    // Each foil credited at once is counted on its photo, so that decraft never pays it again (even once traded).
    const creditedOf = async () => new Map((await prisma.inventoryItem.findMany({ where: { userId } })).map((i) => [i.photoId, i.creditedCopies]));
    const foilsPerPhoto = (photoId: string) => openings.filter((o) => o.foil && o.photo.id === photoId).length;
    for (const [photoId, credited] of await creditedOf()) expect(credited).toBe(foilsPerPhoto(photoId));
    const out = await decraft(userId, [...paidPerPhoto].map(([photoId, count]) => ({ photoId, count })));
    expect(out.gained).toBe(openings.reduce((a, o) => a + (o.decraftValue ?? 0), 0));
    expect(await ledger("DUPLICATE")).toHaveLength(openings.filter((o) => o.foil).length);
    // Decrafting the copies paid on decraft leaves the credited ones counted.
    for (const [photoId, credited] of await creditedOf()) expect(credited).toBe(foilsPerPhoto(photoId));
  });

  it("which drawn copy decraft can take: a regular duplicate always, a foil only while no foil is held, a new photo never", () => {
    const held = new Map<string, { quantity: number; foils: number }>([["a", { quantity: 1, foils: 0 }], ["b", { quantity: 2, foils: 1 }]]);
    expect(addsSpareCopy(held, "new", false)).toBe(false);
    expect(addsSpareCopy(held, "new", false)).toBe(true);
    expect(addsSpareCopy(held, "a", true)).toBe(true); // the foil is kept, the regular copy turns spare
    expect(addsSpareCopy(held, "a", true)).toBe(false); // a second foil: every foil is kept
    expect(addsSpareCopy(held, "a", false)).toBe(true);
    expect(addsSpareCopy(held, "b", true)).toBe(false);
    expect(addsSpareCopy(held, "b", false)).toBe(true);
    expect(held.get("a")).toEqual({ quantity: 4, foils: 2 });
  });

  it("off: decrafting pays as today", async () => {
    await ownEverything();
    const [o] = (await buyAndOpen(1)).openings;
    const value = PER_DUPLICATE[o.tier.index];
    expect(o.shardsGained).toBe(value);
    expect((await decraft(userId, [{ photoId: o.photo.id, count: 1 }])).gained).toBe(value);
  });

  it("on: a new photo has no decraft value; a ×1 duplicate has one", async () => {
    const first = await withShardsOnDecraftOnly(() => buyAndOpen(1));
    expect(first.openings[0]).toMatchObject({ isNew: true, shardsGained: 0 });
    expect(first.openings[0]).not.toHaveProperty("decraftValue");
    await ownEverything();
    const [dup] = (await withShardsOnDecraftOnly(() => buyAndOpen(1))).openings;
    expect(dup).toMatchObject({ isNew: false, shardsGained: 0, decraftValue: PER_DUPLICATE[dup.tier.index] });
  });

  it("on: a case crafted with shards debits its cost and credits nothing for its duplicate", async () => {
    await ownEverything();
    await prisma.shardBalance.create({ data: { userId, seriesId, balance: 500 } });
    const cost = caseCraftCost(DEFAULT_DRAW_CONFIG, DEFAULT_SHARD_CONFIG);
    const res = await withShardsOnDecraftOnly(() => craftCase(userId, CASE, key()));
    expect(res.openings[0].shardsGained).toBe(0);
    expect(res.shardBalance).toBe(500 - cost);
    expect((await ledger()).map((t) => [t.reason, t.delta])).toEqual([["CRAFT", -cost]]);
  });

  it("on: the draws still verify once the seed is revealed (shards are not part of the proof)", async () => {
    // Only drawn copies here: the proof replays the "owned" set from the draws themselves.
    const on = await withShardsOnDecraftOnly(() => buyAndOpen(10));
    const off = await buyAndOpen(10);
    expect([...on.openings, ...off.openings].some((o) => !o.isNew)).toBe(true);
    const report = await rotateSeed(userId);
    expect(report.checked).toBe(20);
    expect(report.mismatches).toEqual([]);
    expect(report.photoMismatches).toEqual([]);
    expect(report.foilMismatches).toEqual([]);
  });
});
