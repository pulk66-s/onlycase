import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { parseDrawConfig } from "@/lib/draw/config";
import { parseTiers } from "@/lib/rarity";
import {
  addPhoto, createCase, createSeries, deleteCase, disableCreator, enableCreator, getStudio, listMarketplace, publishSeries,
  setRarities, updateCase, updatePhoto,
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
  await setClientSeed(u.id, `graine-${username}`);
  return u.id;
}
async function makeSeries(userId: string, rarities: ("COMMON" | "UNCOMMON" | "RARE" | "EPIC" | "LEGENDARY")[], bonus = false) {
  const s = await createSeries(userId, { title: "Ma série", description: "desc" });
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
  await enableCreator(creatorId, { handle: "lea_x", displayName: "Léa", acceptTerms: true });
  buyerId = await newUser("b@test.local", "buyer");
});

describe("mode créateur", () => {
  it("s'active avec les conditions et une identité vérifiée (mock), et se désactive sans toucher aux collections", async () => {
    await expect(enableCreator(buyerId, { handle: "x", displayName: "X", acceptTerms: false })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await expect(enableCreator(buyerId, { handle: "Pas Valide", displayName: "Xx", acceptTerms: true })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(enableCreator(buyerId, { handle: "lea_x", displayName: "Autre", acceptTerms: true })).rejects.toMatchObject({ code: "HANDLE_TAKEN" });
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
    expect(await prisma.inventoryItem.count({ where: { userId: buyerId } })).toBe(1); // la collection de l'acheteur reste

    await enableCreator(creatorId, { handle: "ignoré", displayName: "Léa 2", acceptTerms: true });
    expect((await getStudio(creatorId)).creator?.handle).toBe("lea_x"); // même profil retrouvé
    expect((await listMarketplace())).toHaveLength(0); // les cases restent désactivées jusqu'à réactivation manuelle
  });
});

describe("collection, prix et publication", () => {
  it("valide les prix", async () => {
    const s = await makeSeries(creatorId, ["COMMON"]);
    const bad = (priceCents: number, bundlePriceCents: number) => createCase(creatorId, s.id, { name: "Test", priceCents, bundlePriceCents });
    await expect(bad(50, 400)).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(bad(20000, 100000)).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(bad(300, 3500)).rejects.toMatchObject({ code: "INVALID_PRICE" }); // plus cher que 10 unités
    await expect(bad(300, 1000)).rejects.toMatchObject({ code: "INVALID_PRICE" }); // moins de 5 unités
    await bad(300, 2700);
  });

  it("exige assez de photos, un tirage, l'attestation et fige ensuite la collection", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "RARE"]);
    await expect(publishSeries(creatorId, s.id, true)).rejects.toMatchObject({ code: "SERIES_NOT_READY" });
    await addPhoto(creatorId, s.id, await png(7), { rarity: "COMMON" });
    await addPhoto(creatorId, s.id, await png(8), { rarity: "UNCOMMON" });
    await expect(publishSeries(creatorId, s.id, true)).rejects.toMatchObject({ code: "SERIES_NOT_READY" }); // pas de tirage
    await createCase(creatorId, s.id, { name: "Tirage", priceCents: 200, bundlePriceCents: 1800 });
    await expect(publishSeries(creatorId, s.id, false)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await publishSeries(creatorId, s.id, true);

    const photo = await prisma.photo.findFirstOrThrow({ where: { seriesId: s.id } });
    await expect(updatePhoto(creatorId, photo.id, { rarity: "LEGENDARY" })).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    await expect(addPhoto(creatorId, s.id, await png(9), {})).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    await updatePhoto(creatorId, photo.id, { title: "Nouveau titre" }); // le titre reste modifiable
  });

  it("refuse les fichiers qui ne sont pas des images", async () => {
    const s = await createSeries(creatorId, { title: "Test" });
    await expect(addPhoto(creatorId, s.id, Buffer.from("<?php echo 1; ?>"), {})).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    await expect(addPhoto(creatorId, s.id, Buffer.alloc(0), {})).rejects.toMatchObject({ code: "INVALID_IMAGE" });
  });

  it("un créateur ne touche qu'à ses propres éléments", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "RARE"]);
    const other = await newUser("o@test.local", "otherc");
    await enableCreator(other, { handle: "other_c", displayName: "Other", acceptTerms: true });
    const photo = await prisma.photo.findFirstOrThrow({ where: { seriesId: s.id } });
    await expect(updatePhoto(other, photo.id, { title: "volé" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createCase(other, s.id, { name: "Intrus", priceCents: 300, bundlePriceCents: 2500 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(publishSeries(buyerId, s.id, true)).rejects.toMatchObject({ code: "CREATOR_REQUIRED" });
  });
});

const PITY_OFF = { topHard: null, guaranteeEvery: null, guaranteeFrom: 1 };

describe("raretés et probabilités personnalisées", () => {
  it("le créateur définit ses raretés (nom, couleur, éclats) et en change le nombre ; les photos suivent", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "RARE", "LEGENDARY"]);
    const tiers = [
      { key: "COMMON", label: "Basique", color: "#aaaaaa", shards: 1 },
      { label: "Argent", color: "#c0c0c0", shards: 4 },
      { key: "LEGENDARY", label: "Or massif", color: "#ffd700", shards: 50 },
    ];
    await expect(setRarities(creatorId, s.id, tiers)).rejects.toMatchObject({ code: "INVALID_INPUT" }); // photos « RARE » orphelines
    const r = await setRarities(creatorId, s.id, tiers, { RARE: "ARGENT" });
    expect(r.ratesReset).toBe(true); // 5 → 3 paliers : les taux des tirages sont remis à jour
    const stored = parseTiers((await prisma.series.findUniqueOrThrow({ where: { id: s.id } })).rarities);
    expect(stored.map((t) => t.key)).toEqual(["COMMON", "ARGENT", "LEGENDARY"]);
    expect((await prisma.photo.findMany({ where: { seriesId: s.id }, orderBy: { number: "asc" } })).map((p) => p.rarity)).toEqual(["COMMON", "COMMON", "COMMON", "ARGENT", "LEGENDARY"]);
    const cfg = (await prisma.series.findUniqueOrThrow({ where: { id: s.id } })).shardConfig as { craftCost: number[] };
    expect(cfg.craftCost).toEqual([5, 20, 250]);
    await expect(setRarities(creatorId, s.id, [tiers[0], { label: "Basique", color: "#123456", shards: 2 }])).rejects.toMatchObject({ code: "INVALID_INPUT" }); // même nom
    await expect(updatePhoto(creatorId, (await prisma.photo.findFirstOrThrow({ where: { seriesId: s.id } })).id, { rarity: "INCONNUE" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("changer le nombre de raretés remet les taux des tirages à zéro de réglage (valeurs par défaut)", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "RARE"]);
    const c = await createCase(creatorId, s.id, { name: "Tirage", priceCents: 200, bundlePriceCents: 1800 });
    expect(parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).drawConfig).rates).toHaveLength(5);
    const r = await setRarities(creatorId, s.id, [{ key: "COMMON", label: "A", color: "#111111", shards: 1 }, { key: "B", label: "B", color: "#222222", shards: 5 }], { RARE: "B" });
    expect(r.ratesReset).toBe(true);
    expect(parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).drawConfig).rates).toHaveLength(2);
  });

  it("taux libres par tirage : somme 100 %, pas de photo sans taux ni de taux sans photo", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "UNCOMMON", "UNCOMMON"]);
    await setRarities(creatorId, s.id, [
      { key: "COMMON", label: "Commune", color: "#9aa5b1", shards: 1 },
      { key: "UNCOMMON", label: "Spéciale", color: "#22c55e", shards: 3 },
    ]);
    const base = { name: "Libre", priceCents: 200, bundlePriceCents: 1800, pity: PITY_OFF };
    await expect(createCase(creatorId, s.id, { ...base, rates: [70, 20] })).rejects.toMatchObject({ code: "INVALID_INPUT" }); // 90 %
    const c = await createCase(creatorId, s.id, { ...base, rates: [30, 70] });
    const cfg = parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).drawConfig);
    expect(cfg.rates[0]).toBeCloseTo(0.3, 9);
    expect(cfg.rates[1]).toBeCloseTo(0.7, 9);
    await createCase(creatorId, s.id, { name: "Premium", priceCents: 900, bundlePriceCents: 8000, pity: PITY_OFF, rates: [10, 90] });
    await updateCase(creatorId, c.id, { rates: [50, 50], pity: PITY_OFF });
    await publishSeries(creatorId, s.id, true);
    const studio = (await getStudio(creatorId)).series[0];
    expect(studio.cases.map((x) => x.ratesPercent)).toEqual([[50, 50], [10, 90]]);
    await expect(updateCase(creatorId, c.id, { rates: [0.05, 99.95], pity: PITY_OFF })).rejects.toMatchObject({ code: "SERIES_NOT_READY" }); // < 0,1 %

    for (let i = 0; i < 4; i++) await open(10, c.slug);
    const counts = await prisma.opening.groupBy({ by: ["rarity"], where: { caseId: c.id }, _count: { _all: true } });
    expect(counts.map((x) => x.rarity).sort()).toEqual(["COMMON", "UNCOMMON"]);
    // Après un achat, les taux sont figés ; le prix reste modifiable.
    await expect(updateCase(creatorId, c.id, { rates: [20, 80], pity: PITY_OFF })).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    await updateCase(creatorId, c.id, { priceCents: 250, bundlePriceCents: 2000 });
  });

  it("refuse de publier si les taux d'un tirage ne collent plus aux photos, et accepte après correction", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "COMMON"]);
    const c = await createCase(creatorId, s.id, { name: "Défaut", priceCents: 200, bundlePriceCents: 1800 }); // suggéré : 100 % commune
    await addPhoto(creatorId, s.id, await png(50), { rarity: "RARE" }); // une photo rare ajoutée après coup : taux 0 %
    await expect(publishSeries(creatorId, s.id, true)).rejects.toMatchObject({ code: "SERIES_NOT_READY" });
    const studio = (await getStudio(creatorId)).series[0];
    expect(studio.cases[0].issues.length).toBeGreaterThan(0);
    await updateCase(creatorId, c.id, { rates: studio.suggested.ratesPercent, pity: studio.suggested.pity });
    await publishSeries(creatorId, s.id, true);
  });

  it("pitié configurable : rareté la plus haute garantie à N ouvertures", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "COMMON", "COMMON", "LEGENDARY"]);
    await setRarities(creatorId, s.id, [
      { key: "COMMON", label: "Commune", color: "#9aa5b1", shards: 1 },
      { key: "LEGENDARY", label: "Jackpot", color: "#f5b301", shards: 100 },
    ]);
    const c = await createCase(creatorId, s.id, { name: "Pitié courte", priceCents: 200, bundlePriceCents: 1800, rates: [99.9, 0.1], pity: { topHard: 12, guaranteeEvery: null, guaranteeFrom: 1 } });
    await publishSeries(creatorId, s.id, true);
    const cfg = parseDrawConfig((await prisma.case.findUniqueOrThrow({ where: { id: c.id } })).drawConfig);
    expect(cfg.pity.hard).toBe(12);
    await open(10, c.slug); await open(10, c.slug);
    const jackpots = await prisma.opening.findMany({ where: { caseId: c.id, rarity: "LEGENDARY" }, orderBy: { nonce: "asc" } });
    expect(jackpots.length).toBeGreaterThanOrEqual(1);
    expect(jackpots[0].nonce).toBeLessThanOrEqual(11); // garanti à la 12ᵉ ouverture au plus tard
  });
});

describe("tirages d'un créateur", () => {
  it("plusieurs tirages pour une même collection, achetables au choix ; on ne peut pas acheter les siens", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "UNCOMMON", "RARE", "EPIC"], true);
    const a = await createCase(creatorId, s.id, { name: "Petit tirage", priceCents: 100, bundlePriceCents: 900 });
    const b = await createCase(creatorId, s.id, { name: "Gros tirage", priceCents: 1000, bundlePriceCents: 9000 });
    await publishSeries(creatorId, s.id, true);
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
    await expect(deleteCase(creatorId, b.id)).rejects.toMatchObject({ code: "SERIES_LOCKED" }); // a déjà des achats

    const studio = await getStudio(creatorId);
    const stats = studio.series[0].cases.find((x) => x.id === b.id)!;
    expect(stats).toMatchObject({ purchases: 1, openings: 10, grossCents: 9000, creatorShareCents: 7200 });
  });

  it("la vérification du tirage fonctionne sur une collection de créateur", async () => {
    const s = await makeSeries(creatorId, ["COMMON", "COMMON", "UNCOMMON", "RARE", "EPIC"]);
    const c = await createCase(creatorId, s.id, { name: "Vérifiable", priceCents: 200, bundlePriceCents: 1800 });
    await publishSeries(creatorId, s.id, true);
    await open(10, c.slug); await open(10, c.slug);
    const report = await rotateSeed(buyerId);
    expect(report.checked).toBe(20);
    expect(report.mismatches).toEqual([]);
    expect(report.photoMismatches).toEqual([]);
    void verifySeed;
  });
});
