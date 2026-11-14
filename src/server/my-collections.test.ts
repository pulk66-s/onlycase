import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { listMyCollections } from "./creator";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { createUser } from "./users";

let userId: string;

const give = (photoId: string, quantity: number, firstObtainedAt = new Date()) =>
  prisma.inventoryItem.create({ data: { userId, photoId, quantity, source: "DRAW", firstObtainedAt } });

beforeEach(async () => {
  await resetDb();
  userId = (await createUser({ email: "fan@test.local", username: "fan" })).id;
});

describe("my collections (the Collection tab's series cards)", () => {
  it("lists, per collection, the photos owned per rarity, the shard balance and the completion, most recent first", async () => {
    const a = await createDemoSeries();
    const b = await createDemoSeries({ suffix: "-b" });
    const photosOf = (seriesId: string) => prisma.photo.findMany({ where: { seriesId }, orderBy: { number: "asc" } });
    const [pa, pb] = [await photosOf(a.series.id), await photosOf(b.series.id)];
    const common = pa.filter((p) => p.rarity === "COMMON");
    const rare = pa.find((p) => p.rarity === "RARE")!;
    await give(common[0].id, 3, new Date(Date.now() - 86_400_000));
    await give(common[1].id, 1, new Date(Date.now() - 86_400_000));
    await give(rare.id, 1, new Date(Date.now() - 86_400_000));
    await give(pa.find((p) => p.isBonus)!.id, 1); // the bonus: never counted
    await give(pb[0].id, 1);
    await prisma.shardBalance.create({ data: { userId, seriesId: a.series.id, balance: 23 } });
    await prisma.seriesCompletion.create({ data: { userId, seriesId: b.series.id, completedAt: new Date("2026-11-01T10:00:00Z") } });

    const mine = await listMyCollections(userId);
    expect(mine.map((c) => c.slug)).toEqual(["golden-hour-b", "golden-hour"]);
    const [cb, ca] = mine;
    expect({ owned: ca.owned, total: ca.total, shardBalance: ca.shardBalance, completedAt: ca.completedAt }).toEqual({ owned: 3, total: 18, shardBalance: 23, completedAt: null });
    expect(ca.tiers.map((t) => [t.key, t.owned, t.total])).toEqual([["COMMON", 2, 7], ["UNCOMMON", 0, 5], ["RARE", 1, 3], ["EPIC", 0, 2], ["LEGENDARY", 0, 1]]);
    expect(ca.tiers[4]).toEqual({ key: "LEGENDARY", label: "Legendary", color: "#f5b301", owned: 0, total: 1 });
    // Spare copies and the thumbnails of the photos obtained last (never the bonus).
    expect(ca.duplicates).toBe(2);
    expect([...ca.thumbUrls].sort()).toEqual([common[0].id, common[1].id, rare.id].map((id) => `/api/photos/${id}/image?size=thumb`).sort());
    expect({ duplicates: cb.duplicates, thumbUrls: cb.thumbUrls }).toEqual({ duplicates: 0, thumbUrls: [`/api/photos/${pb[0].id}/image?size=thumb`] });
    expect({ shardBalance: cb.shardBalance, completedAt: cb.completedAt }).toEqual({ shardBalance: 0, completedAt: new Date("2026-11-01T10:00:00Z") });
  });

  it("shows at most the 4 photos obtained last on the cover, never one taken down by a moderator", async () => {
    const a = await createDemoSeries();
    const photos = await prisma.photo.findMany({ where: { seriesId: a.series.id, isBonus: false }, orderBy: { number: "asc" } });
    for (let i = 0; i < 6; i++) await give(photos[i].id, 1, new Date(Date.UTC(2026, 0, 1 + i)));
    await prisma.photo.update({ where: { id: photos[5].id }, data: { hiddenAt: new Date() } });
    const [c] = await listMyCollections(userId);
    expect(c.thumbUrls).toEqual([4, 3, 2, 1].map((i) => `/api/photos/${photos[i].id}/image?size=thumb`));
  });

  it("leaves out photos still waiting for a moderator from the totals", async () => {
    const a = await createDemoSeries();
    const photos = await prisma.photo.findMany({ where: { seriesId: a.series.id, isBonus: false }, orderBy: { number: "asc" } });
    await give(photos[0].id, 1);
    await prisma.photo.update({ where: { id: photos[17].id }, data: { pendingAt: new Date() } });
    const [c] = await listMyCollections(userId);
    expect(c.total).toBe(17);
    expect(c.tiers.find((t) => t.key === photos[17].rarity)!.total).toBe(0);
  });
});
