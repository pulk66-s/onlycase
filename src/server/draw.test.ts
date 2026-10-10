import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { craftPhoto } from "./craft";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { fulfillPurchase } from "./draw";
import { confirmPayment, createPurchase } from "./purchases";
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
  userId = (await createUser({ email: "fan@test.local", username: "fan", ageVerifiedAt: new Date() })).id;
  await setClientSeed(userId, "graine-de-test");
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

describe("achat", () => {
  it("refuse un utilisateur dont l'âge n'est pas vérifié", async () => {
    const minor = await createUser({ email: "x@test.local", username: "x" });
    await setClientSeed(minor.id, "graine-mineur");
    await expect(
      createPurchase({ userId: minor.id, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" }),
    ).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
  });

  it("refuse une quantité autre que 1 ou 10", async () => {
    await expect(
      createPurchase({ userId, caseSlug: CASE, quantity: 3, idempotencyKey: key(), provider: "mock" }),
    ).rejects.toMatchObject({ code: "INVALID_QUANTITY" });
  });

  it("utilise le prix unitaire ou le prix du lot", async () => {
    const one = await createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" });
    const ten = await createPurchase({ userId, caseSlug: CASE, quantity: 10, idempotencyKey: key(), provider: "mock" });
    expect([one.amountCents, ten.amountCents]).toEqual([299, 2690]);
  });

  it("est idempotent : même clé = même achat, y compris en parallèle", async () => {
    const k = key();
    const args = { userId, caseSlug: CASE, quantity: 1, idempotencyKey: k, provider: "mock" };
    const [a, b, c] = await Promise.all([createPurchase(args), createPurchase(args), createPurchase(args)]);
    expect(new Set([a.id, b.id, c.id]).size).toBe(1);
    expect(await prisma.purchase.count()).toBe(1);
    await expect(createPurchase({ ...args, quantity: 10 })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("applique la limite de dépense hebdomadaire, même en parallèle", async () => {
    await prisma.user.update({ where: { id: userId }, data: { weeklySpendLimitCents: 1000 } });
    const attempts = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" }),
      ),
    );
    // 3 × 2,99 € = 8,97 € ≤ 10 € ; la 4ᵉ dépasserait.
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(3);
    for (const a of attempts.filter((a) => a.status === "rejected")) {
      expect((a as PromiseRejectedResult).reason).toMatchObject({ code: "SPEND_LIMIT_REACHED" });
    }
  });
});

describe("distribution des tirages", () => {
  it("refuse de tirer un achat non payé", async () => {
    const p = await createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" });
    await expect(fulfillPurchase(p.id)).rejects.toMatchObject({ code: "PURCHASE_NOT_PAID" });
  });

  it("x10 : nonces consécutifs, inventaire, éclats et pitié cohérents", async () => {
    const res = await buyAndOpen(10);
    expect(res.openings.map((o) => o.nonce)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(res.openings.some((o) => ["RARE", "EPIC", "LEGENDARY"].includes(o.rarity))).toBe(true); // garantie Rare+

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

  it("est idempotent : un webhook rejoué renvoie les mêmes tirages", async () => {
    const p = await createPurchase({ userId, caseSlug: CASE, quantity: 10, idempotencyKey: key(), provider: "mock" });
    const first = await confirmPayment(p.id, "ref");
    const again = await Promise.all([confirmPayment(p.id, "ref"), fulfillPurchase(p.id)]);
    for (const r of again) expect(r.openings).toEqual(first.openings);
    expect(await prisma.opening.count()).toBe(10);
  });

  it("achats simultanés : nonces uniques, pitié rejouable", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => buyAndOpen(10)));
    const nonces = results.flatMap((r) => r.openings.map((o) => o.nonce)).sort((a, b) => a - b);
    expect(nonces).toEqual(Array.from({ length: 50 }, (_, i) => i));

    // La pitié enregistrée avant chaque tirage doit suivre exactement la séquence des tirages.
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

  it("pitié dure : la 90ᵉ ouverture sans légendaire en donne un", async () => {
    await setPity(89);
    const res = await buyAndOpen(1);
    expect(res.openings[0].rarity).toBe("LEGENDARY");
    expect(res.pity.sinceLegendary).toBe(0);
  });

  it("garantie Rare+ à la 10ᵉ ouverture", async () => {
    await setPity(0, 9);
    const res = await buyAndOpen(1);
    expect(["RARE", "EPIC", "LEGENDARY"]).toContain(res.openings[0].rarity);
  });

  it("le journal des tirages ne peut être ni modifié ni supprimé", async () => {
    await buyAndOpen(1);
    const o = await prisma.opening.findFirstOrThrow();
    await expect(prisma.opening.update({ where: { id: o.id }, data: { isNew: false } })).rejects.toThrow(/append-only/);
    await expect(prisma.opening.delete({ where: { id: o.id } })).rejects.toThrow(/append-only/);
  });
});

describe("fabrication et complétion", () => {
  const photoByNumber = (n: number) => prisma.photo.findFirstOrThrow({ where: { seriesId, number: n } });
  const giveShards = (balance: number) =>
    prisma.shardBalance.upsert({
      where: { userId_seriesId: { userId, seriesId } },
      create: { userId, seriesId, balance },
      update: { balance },
    });

  it("refuse sans assez d'éclats", async () => {
    const legendary = await photoByNumber(18);
    await giveShards(499);
    await expect(craftPhoto(userId, legendary.id)).rejects.toMatchObject({ code: "INSUFFICIENT_SHARDS" });
  });

  it("débite le coût, ajoute la photo, refuse une seconde fabrication", async () => {
    const legendary = await photoByNumber(18);
    await giveShards(600);
    const res = await craftPhoto(userId, legendary.id);
    expect(res).toMatchObject({ cost: 500, shardBalance: 100, seriesCompleted: false });
    await expect(craftPhoto(userId, legendary.id)).rejects.toMatchObject({ code: "ALREADY_OWNED" });
  });

  it("fabrications simultanées : une seule passe", async () => {
    const legendary = await photoByNumber(18);
    await giveShards(1000);
    const attempts = await Promise.allSettled([craftPhoto(userId, legendary.id), craftPhoto(userId, legendary.id)]);
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect((await prisma.shardBalance.findUniqueOrThrow({ where: { userId_seriesId: { userId, seriesId } } })).balance).toBe(500);
  });

  it("refuse la photo bonus", async () => {
    const bonus = await photoByNumber(99);
    await giveShards(10_000);
    await expect(craftPhoto(userId, bonus.id)).rejects.toMatchObject({ code: "NOT_CRAFTABLE" });
  });

  it("compléter la série donne la photo bonus, une seule fois", async () => {
    const photos = await prisma.photo.findMany({ where: { seriesId, isBonus: false }, orderBy: { number: "asc" } });
    await prisma.inventoryItem.createMany({
      data: photos.slice(0, -1).map((p) => ({ userId, photoId: p.id, quantity: 1, source: "DRAW" as const })),
    });
    await giveShards(500);
    const res = await craftPhoto(userId, photos[photos.length - 1].id);
    expect(res.seriesCompleted).toBe(true);

    const bonus = await photoByNumber(99);
    const item = await prisma.inventoryItem.findUniqueOrThrow({ where: { userId_photoId: { userId, photoId: bonus.id } } });
    expect(item.source).toBe("REWARD");
    expect(await prisma.seriesCompletion.count()).toBe(1);

    const next = await buyAndOpen(1);
    expect(next.seriesCompleted).toBe(false);
  });
});

describe("tirage vérifiable", () => {
  it("la rotation révèle la graine et tous les tirages se vérifient", async () => {
    await buyAndOpen(10);
    await setClientSeed(userId, "ma-graine");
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
    await setClientSeed(userId, "apres-rotation");
    expect((await buyAndOpen(1)).openings[0].nonce).toBe(0);
  });

  it("la graine active n'est jamais en clair en base ; elle l'est après révélation", async () => {
    await buyAndOpen(1);
    const active = await prisma.serverSeed.findFirstOrThrow({ where: { userId, revealedAt: null } });
    expect(active.seed).toBe("");
    expect(active.salt).toHaveLength(64);
    const report = await rotateSeed(userId);
    expect(report.hashMatches).toBe(true);
    const revealed = await prisma.serverSeed.findUniqueOrThrow({ where: { id: active.id } });
    expect(revealed.seed).toHaveLength(64);
  });

  it("la graine client se choisit après le hash : refusée tant qu'elle n'est pas fixée, effacée par la rotation", async () => {
    expect((await getFairnessState(userId)).clientSeedBound).toBe(true);
    await rotateSeed(userId);
    expect((await getFairnessState(userId)).clientSeedBound).toBe(false);
    await expect(
      createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" }),
    ).rejects.toMatchObject({ code: "CLIENT_SEED_REQUIRED" });
    await setClientSeed(userId, "choisie-apres");
    expect((await buyAndOpen(1)).openings).toHaveLength(1);
  });

  it("refuse la rotation tant qu'un achat est en cours", async () => {
    await createPurchase({ userId, caseSlug: CASE, quantity: 1, idempotencyKey: key(), provider: "mock" });
    await expect(rotateSeed(userId)).rejects.toMatchObject({ code: "ROTATION_BLOCKED" });
  });

  it("la vérification tient compte des photos fabriquées entre deux ouvertures", async () => {
    await buyAndOpen(10);
    const owned = new Set((await prisma.inventoryItem.findMany({ where: { userId } })).map((i) => i.photoId));
    const missing = await prisma.photo.findFirstOrThrow({ where: { seriesId, isBonus: false, id: { notIn: [...owned] } } });
    await prisma.shardBalance.upsert({
      where: { userId_seriesId: { userId, seriesId } },
      create: { userId, seriesId, balance: 500 },
      update: { balance: 500 },
    });
    await craftPhoto(userId, missing.id);
    await buyAndOpen(10);
    const seedId = (await prisma.serverSeed.findFirstOrThrow({ where: { userId, revealedAt: null } })).id;
    await rotateSeed(userId);
    const report = await verifySeed(userId, seedId);
    expect(report.checked).toBe(20);
    expect(report.mismatches).toEqual([]);
    expect(report.photoMismatches).toEqual([]);
  });

  it("détecte une photo falsifiée dans le journal des tirages", async () => {
    await buyAndOpen(10);
    const seedId = (await prisma.serverSeed.findFirstOrThrow({ where: { userId, revealedAt: null } })).id;
    await rotateSeed(userId);
    const o = await prisma.opening.findFirstOrThrow({ where: { serverSeedId: seedId }, orderBy: { nonce: "asc" } });
    const other = await prisma.photo.findFirstOrThrow({ where: { rarity: o.rarity, isBonus: false, id: { not: o.photoId } } });
    // Le trigger interdit la modification : on le coupe le temps du test pour simuler une base falsifiée.
    await prisma.$executeRawUnsafe('ALTER TABLE "Opening" DISABLE TRIGGER "Opening_append_only"');
    try {
      await prisma.opening.update({ where: { id: o.id }, data: { photoId: other.id } });
    } finally {
      await prisma.$executeRawUnsafe('ALTER TABLE "Opening" ENABLE TRIGGER "Opening_append_only"');
    }
    const report = await verifySeed(userId, seedId);
    expect(report.photoMismatches.map((m) => m.openingId)).toContain(o.id);
  });

  it("refuse une graine client invalide", async () => {
    await expect(setClientSeed(userId, "pas d'espaces")).rejects.toMatchObject({ code: "INVALID_CLIENT_SEED" });
  });
});

describe("stats publiques", () => {
  it("agrègent les tirages sans données personnelles", async () => {
    await buyAndOpen(10);
    const stats = await getCaseStats(CASE);
    expect(stats.totalOpenings).toBe(10);
    expect(stats.rarities.reduce((s, r) => s + r.observedCount, 0)).toBe(10);
    expect(stats.rarities.find((r) => r.rarity === "LEGENDARY")!.consolidatedRate).toBeCloseTo(0.018, 2);
    expect(JSON.stringify(stats)).not.toContain(userId);
  });
});
