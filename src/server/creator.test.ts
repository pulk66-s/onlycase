import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { parseDrawConfig } from "@/lib/draw/config";
import { parseTiers } from "@/lib/rarity";
import {
  addPhoto, createCase, createSeries, deleteCase, disableCreator, enableCreator, getStudio, listMarketplace, publishSeries,
  deletePhoto, setRarities, updateCase, updatePhoto, withdrawSeries,
} from "./creator";
import { mediaKindOf } from "@/lib/media";
import { emptyOpeningFx, FX_THEMES } from "@/lib/opening-fx";
import { getCollection } from "./collection";
import { consolidated, rarityRates } from "./stats";
import { prisma } from "./db";
import { setFlag } from "./flags";
import { approvePhoto, approveSeries, listPendingPhotos, rejectPhoto, rejectSeries } from "./moderation";
import { readImage, saveImage } from "./storage";
import { confirmPayment, createPurchase } from "./purchases";
import { rotateSeed, setClientSeed, verifySeed } from "./seeds";
import { createUser } from "./users";

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-test-")); });

const png = (n: number) => sharp({ create: { width: 60 + n, height: 80, channels: 3, background: { r: n * 20 % 255, g: 80, b: 160 } } }).png().toBuffer();
let creatorId: string, buyerId: string;

async function newUser(email: string, username: string) {
  const u = await createUser({ email, username, ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() });
  await setClientSeed(u.id, `graine-${username}`);
  return u.id;
}
async function makeSeries(userId: string, rarities: ("COMMON" | "UNCOMMON" | "RARE" | "EPIC" | "LEGENDARY")[], bonus = false) {
  const s = await createSeries(userId, { title: "My series", description: "desc" });
  for (const [i, r] of rarities.entries()) await addPhoto(userId, s.id, await png(i), { title: `P${i}`, rarity: r });
  if (bonus) await addPhoto(userId, s.id, await png(99), { title: "Bonus", isBonus: true });
  return s;
}
/** Submits the collection and has a moderator approve it. */
async function publishLive(seriesId: string) {
  await publishSeries(creatorId, seriesId, true);
  const admin = await createUser({ email: `admin-${seriesId}@test.local`, username: `admin_${seriesId.slice(-8)}` });
  await approveSeries(admin.id, seriesId);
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
  it("is enabled with the terms and a verified identity (mock), and disables without touching collections", async () => {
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
    await publishLive(s.id);
    expect(await listMarketplace()).toHaveLength(1);

    await open(1, c.slug);
    await disableCreator(creatorId);
    expect(await listMarketplace()).toHaveLength(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: creatorId } })).role).toBe("USER");
    await expect(open(1, c.slug)).rejects.toMatchObject({ code: "CASE_UNAVAILABLE" });
    expect(await prisma.inventoryItem.count({ where: { userId: buyerId } })).toBe(1); // the buyer's collection remains

    await enableCreator(creatorId, { handle: "ignored", displayName: "Lea 2", acceptTerms: true });
    expect((await getStudio(creatorId)).creator?.handle).toBe("lea_x"); // same profile found again
    expect((await listMarketplace())).toHaveLength(0); // cases stay disabled until manually reactivated
  });
});

describe("collection, prices and publication", () => {
  it("validates prices", async () => {
    const s = await makeSeries(creatorId, ["COMMON"]);
    const bad = (priceCents: number, bundlePriceCents: number) => createCase(creatorId, s.id, { name: "Test", priceCents, bundlePriceCents });
    await expect(bad(50, 400)).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(bad(20000, 100000)).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(bad(300, 3500)).rejects.toMatchObject({ code: "INVALID_PRICE" }); // more expensive than 10 units
    await expect(bad(300, 1000)).rejects.toMatchObject({ code: "INVALID_PRICE" }); // less than 5 units
    await bad(300, 2700);
  });

  it("requires enough photos, a draw, the attestation, then freezes the collection", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "RARE"]);
    await expect(publishSeries(creatorId, s.id, true)).rejects.toMatchObject({ code: "SERIES_NOT_READY" });
    await addPhoto(creatorId, s.id, await png(7), { rarity: "COMMON" });
    await addPhoto(creatorId, s.id, await png(8), { rarity: "UNCOMMON" });
    await expect(publishSeries(creatorId, s.id, true)).rejects.toMatchObject({ code: "SERIES_NOT_READY" }); // no draw
    await createCase(creatorId, s.id, { name: "Tirage", priceCents: 200, bundlePriceCents: 1800 });
    await expect(publishSeries(creatorId, s.id, false)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await publishLive(s.id);

    const photo = await prisma.photo.findFirstOrThrow({ where: { seriesId: s.id } });
    await expect(updatePhoto(creatorId, photo.id, { rarity: "LEGENDARY" })).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    // A photo added after publication waits for a moderator (see "photos added after publication").
    expect((await addPhoto(creatorId, s.id, await png(9), {})).pendingAt).not.toBeNull();
    await updatePhoto(creatorId, photo.id, { title: "New title" }); // the title stays editable
  });

  it("rejects files that are not images", async () => {
    const s = await createSeries(creatorId, { title: "Test" });
    await expect(addPhoto(creatorId, s.id, Buffer.from("<?php echo 1; ?>"), {})).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    await expect(addPhoto(creatorId, s.id, Buffer.alloc(0), {})).rejects.toMatchObject({ code: "INVALID_IMAGE" });
  });

  it("accepts animated GIFs (kept animated) and MP4/WebM videos for photos, but not for covers", async () => {
    const s = await createSeries(creatorId, { title: "Media" });
    const w = 40, h = 50;
    const frames = Buffer.concat([Buffer.alloc(w * h * 3, 30), Buffer.alloc(w * h * 3, 200)]);
    const gif = await sharp(frames, { raw: { width: w, height: h * 2, channels: 3, pageHeight: h } }).gif({ loop: 0, delay: [100, 100] }).toBuffer();
    const g = await addPhoto(creatorId, s.id, gif, {});
    const gKey = (await prisma.photo.findUniqueOrThrow({ where: { id: g.id } })).storageKey;
    expect(gKey).toMatch(/\.webp$/);
    expect((await sharp(await readImage(gKey), { animated: true }).metadata()).pages).toBe(2);

    const mp4 = readFileSync(path.join(__dirname, "../../test/fixtures/video/faststart.mov"));
    const v = await addPhoto(creatorId, s.id, mp4, {});
    expect(mediaKindOf((await prisma.photo.findUniqueOrThrow({ where: { id: v.id } })).storageKey)).toBe("video");
    const webm = readFileSync(path.join(__dirname, "../../test/fixtures/video/meta.webm"));
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: (await addPhoto(creatorId, s.id, webm, {})).id } })).storageKey).toMatch(/\.webm$/);

    await expect(saveImage(mp4, "cover")).rejects.toMatchObject({ code: "INVALID_IMAGE" });
  });

  it("a creator only touches their own items", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "RARE"]);
    const other = await newUser("o@test.local", "otherc");
    await enableCreator(other, { handle: "other_c", displayName: "Other", acceptTerms: true });
    const photo = await prisma.photo.findFirstOrThrow({ where: { seriesId: s.id } });
    await expect(updatePhoto(other, photo.id, { title: "stolen" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createCase(other, s.id, { name: "Intrus", priceCents: 300, bundlePriceCents: 2500 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(publishSeries(buyerId, s.id, true)).rejects.toMatchObject({ code: "CREATOR_REQUIRED" });
  });
});

const PITY_OFF = { topHard: null, guaranteeEvery: null, guaranteeFrom: 1 };

describe("custom rarities and probabilities", () => {
  it("the creator defines their rarities (name, color, shards) and changes their number; photos follow", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "RARE", "LEGENDARY"]);
    const tiers = [
      { key: "COMMON", label: "Basic", color: "#aaaaaa", shards: 1 },
      { label: "Silver", color: "#c0c0c0", shards: 4 },
      { key: "LEGENDARY", label: "Solid gold", color: "#ffd700", shards: 50 },
    ];
    await expect(setRarities(creatorId, s.id, tiers)).rejects.toMatchObject({ code: "INVALID_INPUT" }); // orphaned "RARE" photos
    const r = await setRarities(creatorId, s.id, tiers, { RARE: "SILVER" });
    expect(r.ratesReset).toBe(true); // 5 -> 3 tiers: the draws' rates are reset
    const stored = parseTiers((await prisma.series.findUniqueOrThrow({ where: { id: s.id } })).rarities);
    expect(stored.map((t) => t.key)).toEqual(["COMMON", "SILVER", "LEGENDARY"]);
    expect((await prisma.photo.findMany({ where: { seriesId: s.id }, orderBy: { number: "asc" } })).map((p) => p.rarity)).toEqual(["COMMON", "COMMON", "COMMON", "SILVER", "LEGENDARY"]);
    const cfg = (await prisma.series.findUniqueOrThrow({ where: { id: s.id } })).shardConfig as { perDuplicate: number[] };
    expect(cfg.perDuplicate).toEqual([1, 4, 50]);
    await expect(setRarities(creatorId, s.id, [tiers[0], { label: "Basic", color: "#123456", shards: 2 }])).rejects.toMatchObject({ code: "INVALID_INPUT" }); // same name
    await expect(updatePhoto(creatorId, (await prisma.photo.findFirstOrThrow({ where: { seriesId: s.id } })).id, { rarity: "UNKNOWN" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("changing the number of rarities resets the draws' rates to their defaults", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "RARE"]);
    const c = await createCase(creatorId, s.id, { name: "Tirage", priceCents: 200, bundlePriceCents: 1800 });
    expect(parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).drawConfig).rates).toHaveLength(5);
    const r = await setRarities(creatorId, s.id, [{ key: "COMMON", label: "A", color: "#111111", shards: 1 }, { key: "B", label: "B", color: "#222222", shards: 5 }], { RARE: "B" });
    expect(r.ratesReset).toBe(true);
    expect(parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).drawConfig).rates).toHaveLength(2);
  });

  it("free rates per draw: sum 100%, no photo without a rate and no rate without a photo", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "UNCOMMON", "UNCOMMON"]);
    await setRarities(creatorId, s.id, [
      { key: "COMMON", label: "Common", color: "#9aa5b1", shards: 1 },
      { key: "UNCOMMON", label: "Special", color: "#22c55e", shards: 3 },
    ]);
    const base = { name: "Libre", priceCents: 200, bundlePriceCents: 1800, pity: PITY_OFF };
    await expect(createCase(creatorId, s.id, { ...base, rates: [70, 20] })).rejects.toMatchObject({ code: "INVALID_INPUT" }); // 90 %
    const c = await createCase(creatorId, s.id, { ...base, rates: [30, 70] });
    const cfg = parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).drawConfig);
    expect(cfg.rates[0]).toBeCloseTo(0.3, 9);
    expect(cfg.rates[1]).toBeCloseTo(0.7, 9);
    await createCase(creatorId, s.id, { name: "Premium", priceCents: 900, bundlePriceCents: 8000, pity: PITY_OFF, rates: [10, 90] });
    await updateCase(creatorId, c.id, { rates: [50, 50], pity: PITY_OFF });
    await publishLive(s.id);
    const studio = (await getStudio(creatorId)).series[0];
    expect(studio.cases.map((x) => x.ratesPercent)).toEqual([[50, 50], [10, 90]]);
    await expect(updateCase(creatorId, c.id, { rates: [0.05, 99.95], pity: PITY_OFF })).rejects.toMatchObject({ code: "SERIES_NOT_READY" }); // < 0,1 %

    for (let i = 0; i < 4; i++) await open(10, c.slug);
    const counts = await prisma.opening.groupBy({ by: ["rarity"], where: { caseId: c.id }, _count: { _all: true } });
    expect(counts.map((x) => x.rarity).sort()).toEqual(["COMMON", "UNCOMMON"]);
    // After a purchase, rates are frozen; the price stays editable.
    await expect(updateCase(creatorId, c.id, { rates: [20, 80], pity: PITY_OFF })).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    await updateCase(creatorId, c.id, { priceCents: 250, bundlePriceCents: 2000 });
  });

  it("refuses to publish if a draw's rates no longer match the photos, and accepts after correction", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "COMMON"]);
    const c = await createCase(creatorId, s.id, { name: "Default", priceCents: 200, bundlePriceCents: 1800 }); // suggested: 100% common
    await addPhoto(creatorId, s.id, await png(50), { rarity: "RARE" }); // a rare photo added afterwards: 0% rate
    await expect(publishSeries(creatorId, s.id, true)).rejects.toMatchObject({ code: "SERIES_NOT_READY" });
    const studio = (await getStudio(creatorId)).series[0];
    expect(studio.cases[0].issues.length).toBeGreaterThan(0);
    await updateCase(creatorId, c.id, { rates: studio.suggested.ratesPercent, pity: studio.suggested.pity });
    await publishLive(s.id);
  });

  it("configurable pity: highest rarity guaranteed at N openings", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "LEGENDARY"]);
    await setRarities(creatorId, s.id, [
      { key: "COMMON", label: "Common", color: "#9aa5b1", shards: 1 },
      { key: "LEGENDARY", label: "Jackpot", color: "#f5b301", shards: 100 },
    ]);
    const c = await createCase(creatorId, s.id, { name: "Short pity", priceCents: 200, bundlePriceCents: 1800, rates: [99.9, 0.1], pity: { topHard: 12, guaranteeEvery: null, guaranteeFrom: 1 } });
    await publishLive(s.id);
    const cfg = parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).drawConfig);
    expect(cfg.pity.hard).toBe(12);
    await open(10, c.slug); await open(10, c.slug);
    const jackpots = await prisma.opening.findMany({ where: { caseId: c.id, rarity: "LEGENDARY" }, orderBy: { nonce: "asc" } });
    expect(jackpots.length).toBeGreaterThanOrEqual(1);
    expect(jackpots[0].nonce).toBeLessThanOrEqual(11); // guaranteed by the 12th opening at the latest
  });
});

describe("creator draws", () => {
  it("several draws for the same collection, purchasable at will; you cannot buy your own", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "UNCOMMON", "RARE", "EPIC"], true);
    const a = await createCase(creatorId, s.id, { name: "Petit tirage", priceCents: 100, bundlePriceCents: 900 });
    const b = await createCase(creatorId, s.id, { name: "Gros tirage", priceCents: 1000, bundlePriceCents: 9000 });
    await publishLive(s.id);
    expect((await listMarketplace()).map((m) => m.name).sort()).toEqual(["Gros tirage", "Petit tirage"]);

    expect((await open(1, a.slug)).openings).toHaveLength(1);
    expect((await open(10, b.slug)).openings).toHaveLength(10);
    const amounts = (await prisma.purchase.findMany({ orderBy: { createdAt: "asc" } })).map((p) => p.amountCents);
    expect(amounts).toEqual([100, 9000]);

    await setClientSeed(creatorId, "ma-graine");
    await expect(open(1, a.slug, creatorId)).rejects.toMatchObject({ code: "OWN_CASE" });

    await updateCase(creatorId, a.id, { priceCents: 150, bundlePriceCents: 1200 });
    expect((await prisma.case.findUniqueOrThrow({ where: { id: a.id } })).priceCents).toBe(150);
    await updateCase(creatorId, a.id, { active: false });
    await expect(open(1, a.slug)).rejects.toMatchObject({ code: "CASE_UNAVAILABLE" });
    await expect(deleteCase(creatorId, b.id)).rejects.toMatchObject({ code: "SERIES_LOCKED" }); // already has purchases

    const studio = await getStudio(creatorId);
    const stats = studio.series[0].cases.find((x) => x.id === b.id)!;
    // 80 % of 90 € excluding VAT (75 €): 60 € (on the price incl. VAT it was 72 €).
    expect(stats).toMatchObject({ purchases: 1, openings: 10, grossCents: 9000, creatorShareCents: 6000 });
  });

  it("draw verification works on a creator collection", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "UNCOMMON", "RARE", "EPIC"]);
    const c = await createCase(creatorId, s.id, { name: "Verifiable", priceCents: 200, bundlePriceCents: 1800 });
    await publishLive(s.id);
    await open(10, c.slug); await open(10, c.slug);
    const report = await rotateSeed(buyerId);
    expect(report.checked).toBe(20);
    expect(report.mismatches).toEqual([]);
    expect(report.photoMismatches).toEqual([]);
    void verifySeed;
  });
});

describe("simple creation flow", () => {
  it("publishes with only photos in the first rarity and a price, re-syncing the suggested odds", async () => {
    const s = await createSeries(creatorId, { title: "Quick set" });
    // The price is saved before the photos are added: the drop starts with generic odds...
    const c = await createCase(creatorId, s.id, { name: "Quick set", priceCents: 299, bundlePriceCents: 2691 });
    for (let i = 0; i < 5; i++) await addPhoto(creatorId, s.id, await png(i), { title: `P${i}`, rarity: "COMMON" });
    await expect(publishSeries(creatorId, s.id, true)).rejects.toMatchObject({ code: "SERIES_NOT_READY" });

    // ...and saving the price again sends the odds suggested for the current photos, as the simple editor does.
    const { suggested } = (await getStudio(creatorId)).series[0];
    expect(suggested.ratesPercent).toEqual([100, 0, 0, 0, 0]);
    await updateCase(creatorId, c.id, { priceCents: 299, bundlePriceCents: 2691, rates: suggested.ratesPercent, pity: suggested.pity });
    await publishLive(s.id);

    expect((await getStudio(creatorId)).series[0]).toMatchObject({ status: "LIVE", cases: [{ issues: [] }] });
    const r = await open(10, c.slug);
    expect(r.openings.every((o) => o.rarity === "COMMON")).toBe(true);
  });
});


describe("sneak peek (blurred teasers)", () => {
  it("lets the creator pick a limited number of teasers, even after publication", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "RARE", "EPIC", "EPIC", "EPIC", "EPIC"]);
    const photos = await prisma.photo.findMany({ where: { seriesId: s.id }, orderBy: { number: "asc" } });
    for (const p of photos.slice(0, 6)) await updatePhoto(creatorId, p.id, { isPreview: true });
    await expect(updatePhoto(creatorId, photos[6].id, { isPreview: true })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await updatePhoto(creatorId, photos[0].id, { isPreview: false });
    await updatePhoto(creatorId, photos[6].id, { isPreview: true });
    await expect(updatePhoto(buyerId, photos[7].id, { isPreview: true })).rejects.toMatchObject({ code: "CREATOR_REQUIRED" });

    await createCase(creatorId, s.id, { name: "Standard", priceCents: 300, bundlePriceCents: 2500 });
    await publishLive(s.id);
    await updatePhoto(creatorId, photos[6].id, { isPreview: false });
    await updatePhoto(creatorId, photos[0].id, { isPreview: true }); // frozen collection, but the teaser does not affect the draw
    expect((await getStudio(creatorId)).series[0].photos.filter((p) => p.isPreview)).toHaveLength(6);
  });

  it("builds a small preview whose bottom half is blurred, distinct from the original", async () => {
    // Fine vertical stripes: crisp where the image is sharp, smeared to grey where it is blurred.
    const w = 400, h = 600;
    const raw = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.fill(Math.floor(x / 4) % 2 ? 255 : 0, (y * w + x) * 3, (y * w + x) * 3 + 3);
    const s = await createSeries(creatorId, { title: "Blur" });
    const photo = await addPhoto(creatorId, s.id, await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer(), {});
    const preview = await readImage(photo.storageKey, "preview");
    const full = await readImage(photo.storageKey);
    expect(preview.equals(full)).toBe(false);
    const meta = await sharp(preview).metadata();
    const width = meta.width!, height = meta.height!;
    expect(width).toBeLessThanOrEqual(360);
    expect(height).toBeLessThanOrEqual(480);
    const contrast = async (top: number) =>
      (await sharp(await sharp(preview).extract({ left: 0, top, width, height: Math.floor(height / 4) }).greyscale().png().toBuffer()).stats()).channels[0].stdev;
    const sharpPart = await contrast(0);
    expect(sharpPart).toBeGreaterThan(80);
    expect(await contrast(height - Math.floor(height / 4))).toBeLessThan(sharpPart / 4);
  });
});

describe("identity verification", () => {
  it("blocks submission without KYC, unless the kycVerification flag is off", async () => {
    await prisma.creator.update({ where: { userId: creatorId }, data: { kycVerifiedAt: null } });
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "RARE", "EPIC"]);
    await createCase(creatorId, s.id, { name: "Tirage", priceCents: 200, bundlePriceCents: 1800 });
    await expect(publishSeries(creatorId, s.id, true)).rejects.toMatchObject({ code: "KYC_REQUIRED" });
    const admin = await prisma.user.create({ data: { email: "admin@test.local", username: "admin", role: "ADMIN" } });
    await setFlag(admin.id, "kycVerification", false);
    await publishSeries(creatorId, s.id, true);
    expect((await getStudio(creatorId)).series[0].status).toBe("IN_REVIEW");
  });
});

describe("review before publication", () => {
  it("keeps a submitted collection off sale and locked until a moderator approves it", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "RARE", "LEGENDARY"]);
    await createCase(creatorId, s.id, { name: "Standard", priceCents: 500, bundlePriceCents: 4500 });
    await publishSeries(creatorId, s.id, true);
    expect((await getStudio(creatorId)).series[0].status).toBe("IN_REVIEW");
    await expect(addPhoto(creatorId, s.id, await png(50), { title: "late", rarity: "COMMON" })).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    const slug = (await prisma.case.findFirstOrThrow({ where: { seriesId: s.id } })).slug;
    await expect(open(1, slug)).rejects.toMatchObject({ code: "CASE_UNAVAILABLE" });
    const admin = await createUser({ email: "rev@test.local", username: "rev" });
    await approveSeries(admin.id, s.id, "looks fine");
    await expect(open(1, slug)).resolves.toBeTruthy();
    expect(await prisma.moderationLog.count({ where: { action: "APPROVE_SERIES", targetId: s.id } })).toBe(1);
  });

  it("sends a rejected collection back to draft with the reason", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "RARE", "LEGENDARY"]);
    await createCase(creatorId, s.id, { name: "Standard", priceCents: 500, bundlePriceCents: 4500 });
    await publishSeries(creatorId, s.id, true);
    const admin = await createUser({ email: "rev@test.local", username: "rev" });
    await expect(rejectSeries(admin.id, s.id, "  ")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await rejectSeries(admin.id, s.id, "Photo 3 shows no consent");
    expect((await getStudio(creatorId)).series[0]).toMatchObject({ status: "DRAFT", reviewNote: "Photo 3 shows no consent" });
    await publishSeries(creatorId, s.id, true);
    expect((await getStudio(creatorId)).series[0]).toMatchObject({ status: "IN_REVIEW", reviewNote: null });
  });
});

describe("opening effects", () => {
  it("are saved, validated and reset per drop, even after purchases, and reach buyers", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "RARE", "LEGENDARY"]);
    const c = await createCase(creatorId, s.id, { name: "Standard", priceCents: 500, bundlePriceCents: 4500 });
    expect((await getStudio(creatorId)).series[0].cases[0].openingFx).toBeNull();

    const fx = FX_THEMES[0].build();
    await updateCase(creatorId, c.id, { openingFx: fx });
    expect((await getStudio(creatorId)).series[0].cases[0].openingFx).toEqual(fx);
    await expect(updateCase(creatorId, c.id, { openingFx: { tempo: 9 } })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(updateCase(creatorId, c.id, { openingFx: { steps: { open: { visual: { layers: [{ kind: "burst", shape: "emoji", emoji: "visit my site" }] } } } } }))
      .rejects.toMatchObject({ code: "INVALID_INPUT" });

    // cosmetic: still editable once the drop has sold (its odds are frozen)
    await publishLive(s.id);
    await open(1, c.slug);
    const royal = FX_THEMES[1].build();
    await updateCase(creatorId, c.id, { openingFx: royal });
    expect((await getStudio(creatorId)).series[0].cases[0].openingFx).toEqual(royal);
    // buyers crafting from their collection get the drop's effects too
    expect((await getCollection(buyerId, s.slug)).craftCases[0]?.openingFx).toEqual(royal);

    // an all-default config is stored as "no custom effects"
    await updateCase(creatorId, c.id, { openingFx: emptyOpeningFx() });
    expect((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).openingFx).toBeNull();
    await updateCase(creatorId, c.id, { openingFx: fx });
    await updateCase(creatorId, c.id, { openingFx: null });
    expect((await getStudio(creatorId)).series[0].cases[0].openingFx).toBeNull();
  });

  it("cannot be changed on another creator's drop", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "LEGENDARY"]);
    const c = await createCase(creatorId, s.id, { name: "Standard", priceCents: 500, bundlePriceCents: 4500 });
    const other = await newUser("o@test.local", "other");
    await enableCreator(other, { handle: "other_x", displayName: "Other", acceptTerms: true });
    await expect(updateCase(other, c.id, { openingFx: FX_THEMES[0].build() })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("photos added after publication", () => {
  async function liveSeries() {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "RARE", "EPIC"]);
    const c = await createCase(creatorId, s.id, { name: "Standard", priceCents: 300, bundlePriceCents: 2500 });
    await publishLive(s.id);
    const admin = await createUser({ email: "mod@test.local", username: "mod" });
    return { s, c, adminId: admin.id };
  }

  it("only joins a rarity that already has photos, never as a bonus, and can be changed or deleted while pending", async () => {
    const { s } = await liveSeries();
    await expect(addPhoto(creatorId, s.id, await png(20), { rarity: "LEGENDARY" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(addPhoto(creatorId, s.id, await png(21), { isBonus: true })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const p = await addPhoto(creatorId, s.id, await png(22), { title: "New", rarity: "COMMON" });
    expect(p.pendingAt).not.toBeNull();
    await expect(updatePhoto(creatorId, p.id, { rarity: "UNCOMMON" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(updatePhoto(creatorId, p.id, { isPreview: true })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await updatePhoto(creatorId, p.id, { rarity: "RARE" });
    expect((await getStudio(creatorId)).series[0].photos.find((x) => x.id === p.id)).toMatchObject({ rarity: "RARE", pending: true });
    await deletePhoto(creatorId, p.id);
    // Released photos stay locked.
    const old = await prisma.photo.findFirstOrThrow({ where: { seriesId: s.id } });
    await expect(deletePhoto(creatorId, old.id)).rejects.toMatchObject({ code: "SERIES_LOCKED" });
  });

  it("stays out of the draw and the collection until approved, then the draws stay verifiable", async () => {
    const { s, c, adminId } = await liveSeries();
    const p = await addPhoto(creatorId, s.id, await png(30), { title: "Fresh", rarity: "COMMON" });
    expect(await listPendingPhotos(adminId)).toMatchObject([{ id: s.id, photos: [{ id: p.id, title: "Fresh" }] }]);

    const before = await getCollection(buyerId, s.slug);
    expect(before.photos.some((x) => x.id === p.id)).toBe(false);
    for (let i = 0; i < 3; i++) await open(10, c.slug);
    expect(await prisma.opening.count({ where: { photoId: p.id } })).toBe(0);

    await approvePhoto(adminId, p.id);
    expect(await listPendingPhotos(adminId)).toEqual([]);
    expect((await getCollection(buyerId, s.slug)).photos.some((x) => x.id === p.id)).toBe(true);
    // The buyer already owns every common photo: the first new common draw is the added one.
    for (let i = 0; i < 3; i++) await open(10, c.slug);
    expect(await prisma.opening.count({ where: { photoId: p.id } })).toBeGreaterThan(0);

    const report = await rotateSeed(buyerId);
    expect(report.checked).toBe(60);
    expect(report.mismatches).toEqual([]);
    expect(report.photoMismatches).toEqual([]);
    expect(await prisma.moderationLog.count({ where: { action: "APPROVE_PHOTO", targetId: p.id } })).toBe(1);
  });

  it("a refused photo is deleted and the reason reaches the creator", async () => {
    const { s, adminId } = await liveSeries();
    const p = await addPhoto(creatorId, s.id, await png(40), { title: "Nope", rarity: "RARE" });
    await expect(rejectPhoto(adminId, p.id, " ")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await rejectPhoto(adminId, p.id, "Blurry");
    expect(await prisma.photo.findUnique({ where: { id: p.id } })).toBeNull();
    expect((await getStudio(creatorId)).series[0].reviewNote).toBe(`#${p.number} Nope: Blurry`);
    await addPhoto(creatorId, s.id, await png(41), { rarity: "RARE" });
    expect((await getStudio(creatorId)).series[0].reviewNote).toBeNull();
  });

  it("a collection in review can be withdrawn back to draft and changed", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "RARE"]);
    await createCase(creatorId, s.id, { name: "Standard", priceCents: 300, bundlePriceCents: 2500 });
    await publishSeries(creatorId, s.id, true);
    await expect(addPhoto(creatorId, s.id, await png(50), {})).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    await withdrawSeries(creatorId, s.id);
    expect((await getStudio(creatorId)).series[0].status).toBe("DRAFT");
    expect((await addPhoto(creatorId, s.id, await png(51), { rarity: "LEGENDARY" })).pendingAt).toBeNull();
    await expect(withdrawSeries(creatorId, s.id)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});

describe("buying cases from the collection", () => {
  async function liveWithCases() {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "COMMON", "RARE", "LEGENDARY"]);
    const premium = await createCase(creatorId, s.id, { name: "Premium", priceCents: 900, bundlePriceCents: 8000 });
    const standard = await createCase(creatorId, s.id, { name: "Standard", priceCents: 300, bundlePriceCents: 2500 });
    const retired = await createCase(creatorId, s.id, { name: "Retired", priceCents: 100, bundlePriceCents: 900 });
    await publishLive(s.id);
    await open(1, standard.slug);
    await updateCase(creatorId, retired.id, { active: false });
    return { s, premium, standard, retired };
  }

  it("lists the series' active cases with their prices, cheapest first", async () => {
    const { s, premium, standard } = await liveWithCases();
    await updateCase(creatorId, premium.id, { openingFx: FX_THEMES[0].build() });
    const coll = await getCollection(buyerId, s.slug);
    expect(coll.buyCases).toEqual([
      { slug: standard.slug, name: "Standard", priceCents: 300, bundlePriceCents: 2500, rates: expect.any(Array) },
      { slug: premium.slug, name: "Premium", priceCents: 900, bundlePriceCents: 8000, rates: expect.any(Array) },
    ]);
    // same cases as the craft list; nothing about the draw config or the effects
    expect(coll.buyCases.map((c) => c.slug)).toEqual(coll.craftCases.map((c) => c.slug));
  });

  it("gives each case's odds per rarity, pity included, exactly as the case page computes them", async () => {
    const { s, premium, standard } = await liveWithCases();
    // a second case with its own draw config (later pity), so its odds differ from the first one's
    const cfg = parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: premium.id } })).drawConfig);
    await prisma.case.update({ where: { id: premium.id }, data: { drawConfig: { ...cfg, pity: { ...cfg.pity, softStart: cfg.pity.softStart + 40, hard: cfg.pity.hard + 40 } } } });
    const coll = await getCollection(buyerId, s.slug);
    const series = await prisma.series.findUniqueOrThrow({ where: { id: s.id } });
    const tiers = parseTiers(series.rarities);
    for (const k of [standard, premium]) {
      const row = await prisma.case.findUniqueOrThrow({ where: { id: k.id } });
      const c = parseDrawConfig(row.drawConfig);
      const rates = coll.buyCases.find((b) => b.slug === k.slug)!.rates;
      // same numbers as the case page (GET /api/cases/[slug] → rarities), both built by rarityRates
      expect(rates).toEqual(rarityRates(row.drawConfig, series.rarities));
      expect(rates.map((r) => r.key)).toEqual(tiers.map((t) => t.key));
      expect(rates.map((r) => r.baseRate)).toEqual(c.rates);
      expect(rates.map((r) => r.consolidatedRate)).toEqual(consolidated(c).consolidatedRates);
      expect(rates.reduce((a, r) => a + r.consolidatedRate, 0)).toBeCloseTo(1, 6);
    }
    const top = (slug: string) => coll.buyCases.find((b) => b.slug === slug)!.rates.at(-1)!.consolidatedRate;
    // pity lifts the top tier above its advertised rate, and an earlier one lifts it more
    expect(top(standard.slug)).toBeGreaterThan(coll.buyCases[0].rates.at(-1)!.baseRate);
    expect(top(standard.slug)).toBeGreaterThan(top(premium.slug));
  });

  it("orders cases at the same price by slug, for crafting and buying alike", async () => {
    const { s, premium } = await liveWithCases();
    const twin = await createCase(creatorId, s.id, { name: "Premium", priceCents: 900, bundlePriceCents: 7000 });
    // fixed slugs, the larger one on the case created first: creation order alone would give the wrong answer
    await prisma.case.update({ where: { id: premium.id }, data: { slug: "tied-b" } });
    await prisma.case.update({ where: { id: twin.id }, data: { slug: "tied-a" } });
    const coll = await getCollection(buyerId, s.slug);
    expect(coll.buyCases.slice(1).map((c) => c.slug)).toEqual(["tied-a", "tied-b"]);
    expect(coll.craftCases.slice(1).map((c) => c.slug)).toEqual(["tied-a", "tied-b"]);
  });

  it("follows the case's current price", async () => {
    const { s, standard } = await liveWithCases();
    await updateCase(creatorId, standard.id, { priceCents: 400, bundlePriceCents: 3500 });
    expect((await getCollection(buyerId, s.slug)).buyCases[0]).toMatchObject({ slug: standard.slug, priceCents: 400, bundlePriceCents: 3500 });
  });

  it("is empty on the creator's own series", async () => {
    const { s } = await liveWithCases();
    expect((await getCollection(creatorId, s.slug)).buyCases).toEqual([]);
  });

  it("is empty once the series is no longer live", async () => {
    const { s } = await liveWithCases();
    // In review: the collection itself is a 404 for another member (see authz.test.ts).
    for (const status of ["ARCHIVED", "SUSPENDED"] as const) {
      await prisma.series.update({ where: { id: s.id }, data: { status } });
      const coll = await getCollection(buyerId, s.slug);
      expect(coll.buyCases).toEqual([]);
      expect(coll.owned).toBe(1);
    }
  });

  it("is empty when the creator is disabled", async () => {
    const { s } = await liveWithCases();
    await disableCreator(creatorId);
    expect((await getCollection(buyerId, s.slug)).buyCases).toEqual([]);
  });

  it("is empty when every case is off sale", async () => {
    const { s, premium, standard } = await liveWithCases();
    await updateCase(creatorId, premium.id, { active: false });
    await updateCase(creatorId, standard.id, { active: false });
    expect((await getCollection(buyerId, s.slug)).buyCases).toEqual([]);
  });
});
