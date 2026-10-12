import { randomUUID } from "node:crypto";
import { parseDrawConfig } from "@/lib/draw/config";
import { parseTiers } from "@/lib/rarity";
import { pickPhoto, rollRarity } from "@/lib/draw/engine";
import { deriveServerSeed, drawFloats, hashSeed, newSalt } from "@/lib/draw/fairness";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";

/**
 * Clé maître des graines serveur (64 caractères hexadécimaux, `openssl rand -hex 32`).
 * Elle ne doit JAMAIS être en base ni changer : sans elle, les graines actives et leur révélation sont perdues.
 * En développement, une clé fixe de repli est utilisée (sans aucune sécurité).
 */
const DEV_FALLBACK_KEY = "0000000000000000000000000000000000000000000000000000000000000000";
function masterKey(): string {
  const key = process.env.SEED_MASTER_KEY;
  if (key) {
    if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error("SEED_MASTER_KEY doit faire 64 caractères hexadécimaux");
    return key;
  }
  if (process.env.NODE_ENV === "production") throw new Error("SEED_MASTER_KEY manquante");
  return DEV_FALLBACK_KEY;
}

/** Ligne ServerSeed d'une nouvelle graine : seuls le sel et le hash sont stockés, la graine reste calculable à la demande. */
export function newSeedRecord() {
  const salt = newSalt();
  return { seed: "", salt, hash: hashSeed(deriveServerSeed(masterKey(), salt)) };
}

type SeedRow = { id: string; seed: string; hash: string; nextNonce: number; clientSeed: string | null };
type RawSeedRow = SeedRow & { salt: string | null };

/** Valeur de la graine : recalculée depuis le sel, ou lue en base pour les graines historiques. */
const resolveSeed = (row: { seed: string; salt: string | null }) => (row.salt ? deriveServerSeed(masterKey(), row.salt) : row.seed);

/**
 * Verrouille (FOR UPDATE) la graine active de l'utilisateur, en la créant si besoin.
 * Toute ouverture passe par ce verrou : les nonces restent uniques et consécutifs
 * même si plusieurs achats sont traités en parallèle.
 */
export async function lockActiveSeed(tx: Tx, userId: string): Promise<SeedRow> {
  const fresh = newSeedRecord();
  await tx.$executeRaw`
    INSERT INTO "ServerSeed" ("id", "userId", "seed", "salt", "hash", "nextNonce", "createdAt")
    VALUES (${randomUUID()}, ${userId}, ${fresh.seed}, ${fresh.salt}, ${fresh.hash}, 0, now())
    ON CONFLICT ("userId") WHERE "revealedAt" IS NULL DO NOTHING`;
  const [row] = await tx.$queryRaw<RawSeedRow[]>`
    SELECT "id", "seed", "salt", "hash", "nextNonce", "clientSeed" FROM "ServerSeed"
    WHERE "userId" = ${userId} AND "revealedAt" IS NULL
    FOR UPDATE`;
  return { id: row.id, hash: row.hash, nextNonce: row.nextNonce, clientSeed: row.clientSeed, seed: resolveSeed(row) };
}

/** Ce que l'utilisateur peut voir de son tirage vérifiable (jamais la graine active). */
export async function getFairnessState(userId: string) {
  const active = await prisma.$transaction((tx) => lockActiveSeed(tx, userId));
  const revealed = await prisma.serverSeed.findMany({
    where: { userId, revealedAt: { not: null } },
    orderBy: { revealedAt: "desc" },
    take: 10,
    select: { id: true, seed: true, hash: true, nextNonce: true, revealedAt: true },
  });
  return {
    activeSeedHash: active.hash,
    nextNonce: active.nextNonce,
    clientSeed: active.clientSeed,
    /** false = la graine client reste à choisir (le navigateur le fait automatiquement avant la prochaine ouverture). */
    clientSeedBound: active.clientSeed !== null,
    revealedSeeds: revealed,
  };
}

const CLIENT_SEED_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Fixe la graine client de la graine serveur active. Elle est choisie après la publication du hash : le serveur ne peut pas la connaître à l'avance. */
export async function setClientSeed(userId: string, clientSeed: string) {
  if (!CLIENT_SEED_RE.test(clientSeed)) {
    throw new AppError("INVALID_CLIENT_SEED", "1 à 64 caractères parmi A-Z, a-z, 0-9, _ et -");
  }
  await prisma.$transaction(async (tx) => {
    const seed = await lockActiveSeed(tx, userId);
    await tx.serverSeed.update({ where: { id: seed.id }, data: { clientSeed } });
  });
}

/**
 * Révèle la graine active, en crée une nouvelle (sans graine client : elle sera choisie après la publication du nouveau hash),
 * et renvoie la vérification des tirages révélés. Impossible tant qu'un achat est en cours.
 */
export async function rotateSeed(userId: string) {
  const revealedId = await prisma.$transaction(async (tx) => {
    const [{ count }] = await tx.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM "Purchase" WHERE "userId" = ${userId} AND "status" IN ('PENDING', 'PAID')`;
    if (Number(count) > 0) throw new AppError("ROTATION_BLOCKED", "Un achat est en cours : réessaie quand il sera terminé.");
    const current = await lockActiveSeed(tx, userId);
    await tx.serverSeed.update({ where: { id: current.id }, data: { revealedAt: new Date(), seed: current.seed } });
    await lockActiveSeed(tx, userId);
    return current.id;
  });
  return verifySeed(userId, revealedId);
}

/**
 * Recalcule chaque ouverture faite avec une graine révélée : la rareté (graine + pitié) ET la photo
 * (nombre u2 + photos de la rareté + collection de l'utilisateur à cet instant).
 * Hypothèse : le drawConfig d'une case et les photos d'une série ne changent plus une fois les ouvertures commencées
 * (une photo ajoutée plus tard n'entre pas dans le calcul des tirages précédents).
 */
export async function verifySeed(userId: string, seedId: string) {
  const seed = await prisma.serverSeed.findFirst({ where: { id: seedId, userId } });
  if (!seed) throw new AppError("NOT_FOUND");
  if (!seed.revealedAt) throw new AppError("SEED_NOT_REVEALED");

  const openings = await prisma.opening.findMany({
    where: { serverSeedId: seed.id },
    orderBy: { nonce: "asc" },
    include: { case: { select: { drawConfig: true, seriesId: true, series: { select: { rarities: true } } } } },
  });

  const mismatches: { openingId: string; nonce: number; expected: string; actual: string }[] = [];
  const photoMismatches: { openingId: string; nonce: number; reason: string }[] = [];
  const photoUnverifiable: { openingId: string; nonce: number }[] = [];

  // Historique de la collection par série, pour reconstituer ce que l'utilisateur possédait à chaque tirage.
  const history = new Map<string, Awaited<ReturnType<typeof loadSeriesHistory>>>();
  for (const o of openings) {
    const [u1, u2] = drawFloats(seed.seed, o.clientSeed, o.nonce);
    const pity = { sinceLegendary: o.pityLegendaryBefore, sinceRare: o.pityRareBefore };
    const tiers = parseTiers(o.case.series.rarities);
    const expected = rollRarity(u1, pity, parseDrawConfig(o.case.drawConfig));
    if (tiers[expected]?.key !== o.rarity) {
      mismatches.push({ openingId: o.id, nonce: o.nonce, expected: tiers[expected]?.key ?? "?", actual: o.rarity });
      continue; // la photo dépend de la rareté : inutile de la comparer
    }

    const sid = o.case.seriesId;
    if (!history.has(sid)) history.set(sid, await loadSeriesHistory(userId, sid));
    const h = history.get(sid)!;

    const poolAt = h.photos.filter((p) => p.rarity === o.rarity && p.createdAt <= o.createdAt);
    const before = h.openings.filter((x) => x.createdAt < o.createdAt || (x.createdAt.getTime() === o.createdAt.getTime() && x.purchaseId === o.purchaseId && x.index < o.index));
    const ownedBase = new Set(before.map((x) => x.photoId));
    for (const c of h.crafts) if (c.createdAt < o.createdAt) ownedBase.add(c.photoId);

    // Fabrication ou autre achat à la même milliseconde : l'ordre exact est invérifiable, on teste les deux hypothèses.
    const tied = [
      ...h.crafts.filter((c) => c.createdAt.getTime() === o.createdAt.getTime()).map((c) => c.photoId),
      ...h.openings.filter((x) => x.createdAt.getTime() === o.createdAt.getTime() && x.purchaseId !== o.purchaseId).map((x) => x.photoId),
    ];
    const variants = tied.length > 0 ? [ownedBase, new Set([...ownedBase, ...tied])] : [ownedBase];

    if (poolAt.length === 0) { photoMismatches.push({ openingId: o.id, nonce: o.nonce, reason: "aucune photo dans cette rareté" }); continue; }
    const ok = variants.some((owned) => {
      const photo = pickPhoto(u2, poolAt, owned);
      return photo.id === o.photoId && !owned.has(photo.id) === o.isNew;
    });
    if (ok) continue;
    if (tied.length > 0) photoUnverifiable.push({ openingId: o.id, nonce: o.nonce });
    else photoMismatches.push({ openingId: o.id, nonce: o.nonce, reason: "photo ou statut « nouvelle » différents du calcul" });
  }

  return {
    seed: { id: seed.id, seed: seed.seed, hash: seed.hash, revealedAt: seed.revealedAt },
    hashMatches: hashSeed(seed.seed) === seed.hash,
    checked: openings.length,
    mismatches,
    photoMismatches,
    photoUnverifiable,
  };
}

async function loadSeriesHistory(userId: string, seriesId: string) {
  const [photos, openings, crafts] = await Promise.all([
    prisma.photo.findMany({ where: { seriesId, isBonus: false }, orderBy: { number: "asc" }, select: { id: true, rarity: true, createdAt: true } }),
    prisma.opening.findMany({ where: { userId, case: { seriesId } }, select: { photoId: true, purchaseId: true, index: true, createdAt: true } }),
    prisma.shardTransaction.findMany({ where: { userId, seriesId, reason: "CRAFT", photoId: { not: null } }, select: { photoId: true, createdAt: true } }),
  ]);
  return { photos, openings, crafts: crafts.map((c) => ({ photoId: c.photoId!, createdAt: c.createdAt })) };
}
