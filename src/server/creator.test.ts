import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { parseDrawConfig, PITY_DISABLED } from "@/lib/draw/config";
import {
  addPhoto, createCase, createSeries, deleteCase, disableCreator, enableCreator, getStudio, listMarketplace, publishSeries,
  updateCase, updatePhoto,
} from "./creator";
import { prisma } from "./db";
import { confirmPayment, createPurchase } from "./purchases";
import { rotateSeed, setClientSeed, verifySeed } from "./seeds";
import { createUser } from "./users";

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-test-")); });

const png = (n: number) => sharp({ create: { width: 60 + n, height: 80, channels: 3, background: { r: n * 20 % 255, g: 80, b: 160 } } }).png().toBuffer();
let creatorId: string, buyerId: string;

async function newUser(email: string, username: string) {
  const u = await createUser({ email, username, ageVerifiedAt: new Date() });
  await setClientSeed(u.id, `seed-${username}`);
  return u.id;
}
async function makeSeries(userId: string, rarities: ("COMMON" | "UNCOMMON" | "RARE" | "EPIC" | "LEGENDARY")[], bonus = false) {
  const s = await createSeries(userId, { title: "My series", description: "desc" });
  for (const [i, r] of rarities.entries()) await addPhoto(userId, s.id, await png(i), { title: `P${i}`, rarity: r });
  if (bonus) await addPhoto(userId, s.id, await png(99), { title: "Bonus", isBonus: true });
  return s;
}
async function open(quantity: 1 | 10, slug: string, uid = buyerId) {
  const p = await createPurchase({ userId: uid, caseSlug: slug, quantity, idempotencyKey: randomUUID(), provider: "mock" });
  return confirmPayment(p.id, `ref_${p.id}`);
}

beforeEach(async () => {
  await resetDb();
  creatorId = await newUser("c@test.local", "lea");
  await enableCreator(creatorId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
  buyerId = await newUser("b@test.local", "buyer");
});

describe("creator mode", () => {
  it("enables with the terms and a verified identity (mock), and disables without touching collections", async () => {
    await expect(enableCreator(buyerId, { handle: "x", displayName: "X", acceptTerms: false })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await expect(enableCreator(buyerId, { handle: "Not Valid", displayName: "Xx", acceptTerms: true })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(enableCreator(buyerId, { handle: "lea_x", displayName: "Another", acceptTerms: true })).rejects.toMatchObject({ code: "HANDLE_TAKEN" });
    const minor = await createUser({ email: "m@test.local", username: "m" });
    await expect(enableCreator(minor.id, { handle: "mm", displayName: "Mm", acceptTerms: true })).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });

    const studio = await getStudio(creatorId);
    expect(studio.creator).toMatchObject({ handle: "lea_x", active: true, kycVerified: true });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: creatorId } })).role).toBe("CREATOR");

    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "RARE", "EPIC"]);
    const c = await createCase(creatorId, s.id, { name: "Standard", priceCents: 300, bundlePriceCents: 2500 });
    await publishSeries(creatorId, s.id, true);
    expect(await listMarketplace()).toHaveLength(1);

    await open(1, c.slug);
    await disableCreator(creatorId);
    expect(await listMarketplace()).toHaveLength(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: creatorId } })).role).toBe("USER");
    await expect(open(1, c.slug)).rejects.toMatchObject({ code: "CASE_UNAVAILABLE" });
    expect(await prisma.inventoryItem.count({ where: { userId: buyerId } })).toBe(1); // the buyer's collection remains

    await enableCreator(creatorId, { handle: "ignored", displayName: "Lea 2", acceptTerms: true });
    expect((await getStudio(creatorId)).creator?.handle).toBe("lea_x"); // same profile found again
    expect((await listMarketplace())).toHaveLength(0); // cases stay disabled until manually re-enabled
  });
});

describe("collection, prices and publication", () => {
  it("validates prices", async () => {
    const s = await makeSeries(creatorId, ["COMMON"]);
    const bad = (priceCents: number, bundlePriceCents: number) => createCase(creatorId, s.id, { name: "Test", priceCents, bundlePriceCents });
    await expect(bad(50, 400)).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(bad(20000, 100000)).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(bad(300, 3500)).rejects.toMatchObject({ code: "INVALID_PRICE" }); // more expensive than 10 single openings
    await expect(bad(300, 1000)).rejects.toMatchObject({ code: "INVALID_PRICE" }); // less than 5 single openings
    await bad(300, 2700);
  });

  it("requires enough photos, a draw, the attestation, and then freezes the collection", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "RARE"]);
    await expect(publishSeries(creatorId, s.id, true)).rejects.toMatchObject({ code: "SERIES_NOT_READY" });
    await addPhoto(creatorId, s.id, await png(7), { rarity: "COMMON" });
    await addPhoto(creatorId, s.id, await png(8), { rarity: "UNCOMMON" });
    await expect(publishSeries(creatorId, s.id, true)).rejects.toMatchObject({ code: "SERIES_NOT_READY" }); // no draw
    await createCase(creatorId, s.id, { name: "Draw", priceCents: 200, bundlePriceCents: 1800 });
    await expect(publishSeries(creatorId, s.id, false)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await publishSeries(creatorId, s.id, true);

    const photo = await prisma.photo.findFirstOrThrow({ where: { seriesId: s.id } });
    await expect(updatePhoto(creatorId, photo.id, { rarity: "LEGENDARY" })).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    await expect(addPhoto(creatorId, s.id, await png(9), {})).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    await updatePhoto(creatorId, photo.id, { title: "New title" }); // the title stays editable
  });

  it("refuses files that are not images", async () => {
    const s = await createSeries(creatorId, { title: "Test" });
    await expect(addPhoto(creatorId, s.id, Buffer.from("<?php echo 1; ?>"), {})).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    await expect(addPhoto(creatorId, s.id, Buffer.alloc(0), {})).rejects.toMatchObject({ code: "INVALID_IMAGE" });
  });

  it("a creator only touches their own items", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "RARE"]);
    const other = await newUser("o@test.local", "otherc");
    await enableCreator(other, { handle: "other_c", displayName: "Other", acceptTerms: true });
    const photo = await prisma.photo.findFirstOrThrow({ where: { seriesId: s.id } });
    await expect(updatePhoto(other, photo.id, { title: "stolen" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createCase(other, s.id, { name: "Intruder", priceCents: 300, bundlePriceCents: 2500 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(publishSeries(buyerId, s.id, true)).rejects.toMatchObject({ code: "CREATOR_REQUIRED" });
  });
});

describe("a creator's draws", () => {
  it("rates computed from the rarities present: no legendary = no legendary pity, nor guaranteed Rare+ without Rare/Epic", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "UNCOMMON", "UNCOMMON", "COMMON"]);
    const c = await createCase(creatorId, s.id, { name: "Simple", priceCents: 200, bundlePriceCents: 1800 });
    await publishSeries(creatorId, s.id, true);
    const cfg = parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).drawConfig);
    expect(cfg.rates[0] + cfg.rates[1]).toBeCloseTo(1, 9);
    expect(cfg.pity.hard).toBe(PITY_DISABLED);
    expect(cfg.pity.rareEvery).toBe(PITY_DISABLED);

    for (let i = 0; i < 6; i++) await open(10, c.slug);
    const rarities = new Set((await prisma.opening.findMany({ where: { caseId: c.id } })).map((o) => o.rarity));
    expect([...rarities].every((r) => r === "COMMON" || r === "UNCOMMON")).toBe(true);
  });

  it("lone legendary at the top: legendary pity stays active and the legendary eventually drops", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "LEGENDARY"]);
    const c = await createCase(creatorId, s.id, { name: "Luck", priceCents: 200, bundlePriceCents: 1800 });
    await publishSeries(creatorId, s.id, true);
    const cfg = parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).drawConfig);
    expect(cfg.pity.hard).toBe(90);
    expect(cfg.pity.rareEvery).toBe(PITY_DISABLED);
    for (let i = 0; i < 9; i++) await open(10, c.slug);
    expect(await prisma.opening.count({ where: { caseId: c.id, rarity: "LEGENDARY" } })).toBeGreaterThan(0);
  });

  it("several draws for one collection, buyable at will; you can't buy your own", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "UNCOMMON", "RARE", "EPIC"], true);
    const a = await createCase(creatorId, s.id, { name: "Small draw", priceCents: 100, bundlePriceCents: 900 });
    const b = await createCase(creatorId, s.id, { name: "Big draw", priceCents: 1000, bundlePriceCents: 9000 });
    await publishSeries(creatorId, s.id, true);
    expect((await listMarketplace()).map((m) => m.name).sort()).toEqual(["Big draw", "Small draw"]);

    expect((await open(1, a.slug)).openings).toHaveLength(1);
    expect((await open(10, b.slug)).openings).toHaveLength(10);
    const amounts = (await prisma.purchase.findMany({ orderBy: { createdAt: "asc" } })).map((p) => p.amountCents);
    expect(amounts).toEqual([100, 9000]);

    await setClientSeed(creatorId, "my-seed");
    await expect(open(1, a.slug, creatorId)).rejects.toMatchObject({ code: "OWN_CASE" });

    await updateCase(creatorId, a.id, { priceCents: 150, bundlePriceCents: 1200 });
    expect((await prisma.case.findUniqueOrThrow({ where: { id: a.id } })).priceCents).toBe(150);
    await updateCase(creatorId, a.id, { active: false });
    await expect(open(1, a.slug)).rejects.toMatchObject({ code: "CASE_UNAVAILABLE" });
    await expect(deleteCase(creatorId, b.id)).rejects.toMatchObject({ code: "SERIES_LOCKED" }); // already has purchases

    const studio = await getStudio(creatorId);
    const stats = studio.series[0].cases.find((x) => x.id === b.id)!;
    expect(stats).toMatchObject({ purchases: 1, openings: 10, grossCents: 9000, creatorShareCents: 7200 });
  });

  it("draw verification works on a creator's collection", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "UNCOMMON", "RARE", "EPIC"]);
    const c = await createCase(creatorId, s.id, { name: "Verifiable", priceCents: 200, bundlePriceCents: 1800 });
    await publishSeries(creatorId, s.id, true);
    await open(10, c.slug); await open(10, c.slug);
    const report = await rotateSeed(buyerId);
    expect(report.checked).toBe(20);
    expect(report.mismatches).toEqual([]);
    expect(report.photoMismatches).toEqual([]);
    void verifySeed;
  });
});
