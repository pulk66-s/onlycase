import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { DEFAULT_SHARD_CONFIG } from "@/lib/draw/config";
import { getCollection } from "./collection";
import { prisma } from "./db";
import { decraft, MAX_DECRAFT_ITEMS } from "./decraft";
import { DECRAFT_BATCH_SIZE, runDecraftBatches } from "@/lib/decraft-batches";
import { createDemoSeries } from "./demo";
import { createUser } from "./users";

let userId: string;
let seriesId: string;
let seriesSlug: string;
let common: string;
let legendary: string;
let bonus: string;

const give = (photoId: string, quantity: number) =>
  prisma.inventoryItem.upsert({
    where: { userId_photoId: { userId, photoId } },
    create: { userId, photoId, quantity, source: "DRAW" },
    update: { quantity },
  });
const qty = async (photoId: string) => (await prisma.inventoryItem.findUnique({ where: { userId_photoId: { userId, photoId } } }))?.quantity ?? 0;
const balance = async () => (await prisma.shardBalance.findUnique({ where: { userId_seriesId: { userId, seriesId } } }))?.balance ?? 0;
const [COMMON, , , , LEGENDARY] = DEFAULT_SHARD_CONFIG.perDuplicate;

beforeEach(async () => {
  await resetDb();
  const demo = await createDemoSeries();
  seriesId = demo.series.id;
  seriesSlug = demo.series.slug;
  const photos = await prisma.photo.findMany({ where: { seriesId }, orderBy: { number: "asc" } });
  common = photos.find((p) => p.rarity === "COMMON" && !p.isBonus)!.id;
  legendary = photos.find((p) => p.rarity === "LEGENDARY" && !p.isBonus)!.id;
  bonus = photos.find((p) => p.isBonus)!.id;
  userId = (await createUser({ email: "fan@test.local", username: "fan" })).id;
});

describe("decraft", () => {
  it("turns spare copies into shards of their rarity, logged per photo", async () => {
    await give(common, 4);
    await give(legendary, 2);
    const r = await decraft(userId, [{ photoId: common, count: 2 }, { photoId: legendary, count: 1 }]);
    expect(r.gained).toBe(2 * COMMON + LEGENDARY);
    expect(r.balances[seriesId]).toBe(2 * COMMON + LEGENDARY);
    expect(r.quantities).toEqual({ [common]: 2, [legendary]: 1 });
    expect(await balance()).toBe(2 * COMMON + LEGENDARY);
    const log = await prisma.shardTransaction.findMany({ where: { userId, reason: "DECRAFT" }, orderBy: { delta: "asc" } });
    expect(log.map((l) => [l.photoId, l.delta])).toEqual([[common, 2 * COMMON], [legendary, LEGENDARY]]);
  });

  it("adds repeated entries of the same photo together", async () => {
    await give(common, 3);
    await decraft(userId, [{ photoId: common, count: 1 }, { photoId: common, count: 1 }]);
    expect(await qty(common)).toBe(1);
  });

  it("always leaves the last copy, and decrafts nothing when one item can't go", async () => {
    await give(common, 2);
    await give(legendary, 1);
    await expect(decraft(userId, [{ photoId: common, count: 2 }])).rejects.toMatchObject({ code: "NOT_DECRAFTABLE" });
    await expect(decraft(userId, [{ photoId: common, count: 1 }, { photoId: legendary, count: 1 }])).rejects.toMatchObject({ code: "NOT_DECRAFTABLE" });
    expect(await qty(common)).toBe(2);
    expect(await balance()).toBe(0);
  });

  it("refuses photos the member doesn't own, bonus photos and bad counts", async () => {
    await expect(decraft(userId, [{ photoId: common, count: 1 }])).rejects.toMatchObject({ code: "NOT_DECRAFTABLE" });
    await prisma.inventoryItem.create({ data: { userId, photoId: bonus, quantity: 2, source: "REWARD" } });
    await expect(decraft(userId, [{ photoId: bonus, count: 1 }])).rejects.toMatchObject({ code: "NOT_DECRAFTABLE" });
    await expect(decraft(userId, [{ photoId: "nope", count: 1 }])).rejects.toMatchObject({ code: "NOT_DECRAFTABLE" });
    await expect(decraft(userId, [])).rejects.toMatchObject({ code: "INVALID_QUANTITY" });
    await expect(decraft(userId, [{ photoId: common, count: 0 }])).rejects.toMatchObject({ code: "INVALID_QUANTITY" });
  });

  it("decrafts more than 200 copies in batches, the way the collection's \"decraft everything\" sends them", async () => {
    expect(DECRAFT_BATCH_SIZE).toBe(MAX_DECRAFT_ITEMS);
    await give(common, 260);
    await give(legendary, 3);
    const ids = [...Array<string>(259).fill(common), legendary, legendary];
    // One request with all 261 copies is refused.
    await expect(decraft(userId, [{ photoId: common, count: 259 }, { photoId: legendary, count: 2 }])).rejects.toMatchObject({ code: "INVALID_QUANTITY" });
    let requests = 0;
    const r = await runDecraftBatches(ids, (items) => { requests++; return decraft(userId, items); });
    expect(requests).toBe(2);
    expect(r.gained).toBe(259 * COMMON + 2 * LEGENDARY);
    expect(r.balances[seriesId]).toBe(259 * COMMON + 2 * LEGENDARY);
    expect(r.quantities).toEqual({ [common]: 1, [legendary]: 1 });
    expect(await qty(common)).toBe(1);
    expect(await balance()).toBe(259 * COMMON + 2 * LEGENDARY);
  });

  it("never decrafts more than the spares when two requests race", async () => {
    await give(common, 3);
    const results = await Promise.allSettled([1, 2, 3].map(() => decraft(userId, [{ photoId: common, count: 1 }])));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(await qty(common)).toBe(1);
    expect(await balance()).toBe(2 * COMMON);
  });

  it("the collection gives each rarity's decraft value", async () => {
    const coll = await getCollection(userId, seriesSlug);
    expect(coll.tiers.map((t) => t.shards)).toEqual(DEFAULT_SHARD_CONFIG.perDuplicate);
  });
});

describe("decraft and foils", () => {
  it("never decrafts a foil copy, nor the last copy", async () => {
    await give(common, 4);
    await prisma.inventoryItem.update({ where: { userId_photoId: { userId, photoId: common } }, data: { foils: 2 } });
    // 4 copies, 2 of them foil: 2 regular copies can go, not 3.
    await expect(decraft(userId, [{ photoId: common, count: 3 }])).rejects.toMatchObject({ code: "NOT_DECRAFTABLE" });
    await decraft(userId, [{ photoId: common, count: 2 }]);
    expect(await prisma.inventoryItem.findUniqueOrThrow({ where: { userId_photoId: { userId, photoId: common } } })).toMatchObject({ quantity: 2, foils: 2 });
    await expect(decraft(userId, [{ photoId: common, count: 1 }])).rejects.toMatchObject({ code: "NOT_DECRAFTABLE" });
    expect((await getCollection(userId, seriesSlug)).photos.find((x) => x.id === common)).toMatchObject({ quantity: 2, foils: 2 });
  });
});
