import { randomUUID } from "node:crypto";
import { parseDrawConfig } from "@/lib/draw/config";
import { parseTiers } from "@/lib/rarity";
import { pickPhoto, rollRarity } from "@/lib/draw/engine";
import { deriveServerSeed, drawFloats, hashSeed, newSalt } from "@/lib/draw/fairness";
import { isFoil } from "@/lib/draw/foil";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";

/**
 * Master key of the server seeds (64 hexadecimal characters, `openssl rand -hex 32`).
 * It must NEVER be stored in the database or change: without it, active seeds and their reveal are lost.
 * In development, a fixed fallback key is used (no security at all).
 */
const DEV_FALLBACK_KEY = "0000000000000000000000000000000000000000000000000000000000000000";
export function masterKey(): string {
  const key = process.env.SEED_MASTER_KEY;
  if (key) {
    if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error("SEED_MASTER_KEY must be 64 hexadecimal characters");
    return key;
  }
  if (process.env.NODE_ENV === "production") throw new Error("SEED_MASTER_KEY is missing");
  return DEV_FALLBACK_KEY;
}

/** ServerSeed row for a new seed: only the salt and hash are stored; the seed stays computable on demand. */
export function newSeedRecord() {
  const salt = newSalt();
  return { seed: "", salt, hash: hashSeed(deriveServerSeed(masterKey(), salt)) };
}

type SeedRow = { id: string; seed: string; hash: string; nextNonce: number; clientSeed: string | null };
type RawSeedRow = SeedRow & { salt: string | null };

/** Seed value: recomputed from the salt, or read from the database for legacy seeds. */
const resolveSeed = (row: { seed: string; salt: string | null }) => (row.salt ? deriveServerSeed(masterKey(), row.salt) : row.seed);

/**
 * Locks (FOR UPDATE) the user's active seed, creating it if needed.
 * Every opening goes through this lock: nonces stay unique and consecutive
 * even when several purchases are processed in parallel.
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

/** What the user can see of their verifiable draw (never the active seed). */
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
    /** false = the client seed is still to be chosen (the browser does it automatically before the next opening). */
    clientSeedBound: active.clientSeed !== null,
    revealedSeeds: revealed,
  };
}

const CLIENT_SEED_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Sets the client seed of the active server seed. It is chosen after the hash is published: the server cannot know it in advance. */
export async function setClientSeed(userId: string, clientSeed: string) {
  if (!CLIENT_SEED_RE.test(clientSeed)) {
    throw new AppError("INVALID_CLIENT_SEED", "1 to 64 characters from A-Z, a-z, 0-9, _ and -");
  }
  await prisma.$transaction(async (tx) => {
    const seed = await lockActiveSeed(tx, userId);
    await tx.serverSeed.update({ where: { id: seed.id }, data: { clientSeed } });
  });
}

/**
 * Reveals the active seed, creates a new one (without a client seed: it will be chosen after the new hash is published),
 * and returns the verification of the revealed draws. Not possible while a purchase is in progress.
 */
export async function rotateSeed(userId: string) {
  const revealedId = await prisma.$transaction(async (tx) => {
    const [{ count }] = await tx.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM "Purchase" WHERE "userId" = ${userId} AND "status" IN ('PENDING', 'PAID')`;
    if (Number(count) > 0) throw new AppError("ROTATION_BLOCKED", "A purchase is in progress: try again once it has finished.");
    const current = await lockActiveSeed(tx, userId);
    await tx.serverSeed.update({ where: { id: current.id }, data: { revealedAt: new Date(), seed: current.seed } });
    await lockActiveSeed(tx, userId);
    return current.id;
  });
  return verifySeed(userId, revealedId);
}

/**
 * Recomputes every opening made with a revealed seed: the rarity (seed + pity) AND the photo
 * (number u2 + the rarity's photos + the user's collection at that moment).
 * Assumption: a case's drawConfig and a series' photos no longer change once openings have started, except for photos added
 * after publication, which enter the computation only from their approval (`releasedAt`), and photos hidden by moderation,
 * which an opening records as left out (`excludedPhotoIds`, flag `excludeHiddenFromDraws`, src/server/draw-pool.ts).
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
  const foilMismatches: { openingId: string; nonce: number; expected: boolean; actual: boolean }[] = [];

  // Collection history per series, to reconstruct what the user owned at each draw.
  const history = new Map<string, Awaited<ReturnType<typeof loadSeriesHistory>>>();
  for (const o of openings) {
    const [u1, u2, u3] = drawFloats(seed.seed, o.clientSeed, o.nonce);
    // The foil roll is independent of the rest of the draw. Openings made before foils existed have none (foilChance null).
    const expectedFoil = o.foilChance !== null && isFoil(u3, o.foilChance);
    if (expectedFoil !== o.foil) foilMismatches.push({ openingId: o.id, nonce: o.nonce, expected: expectedFoil, actual: o.foil });
    const pity = { sinceLegendary: o.pityLegendaryBefore, sinceRare: o.pityRareBefore };
    const tiers = parseTiers(o.case.series.rarities);
    const expected = rollRarity(u1, pity, parseDrawConfig(o.case.drawConfig));
    if (tiers[expected]?.key !== o.rarity) {
      mismatches.push({ openingId: o.id, nonce: o.nonce, expected: tiers[expected]?.key ?? "?", actual: o.rarity });
      continue; // the photo depends on the rarity: no point comparing it
    }

    const sid = o.case.seriesId;
    if (!history.has(sid)) history.set(sid, await loadSeriesHistory(userId, sid));
    const h = history.get(sid)!;

    const poolAt = h.photos.filter((p) => p.rarity === o.rarity && p.releasedAt <= o.createdAt && !o.excludedPhotoIds.includes(p.id));
    const before = h.openings.filter((x) => x.createdAt < o.createdAt || (x.createdAt.getTime() === o.createdAt.getTime() && x.purchaseId === o.purchaseId && x.index < o.index));
    const ownedBase = new Set(before.map((x) => x.photoId));
    for (const c of h.crafts) if (c.createdAt < o.createdAt) ownedBase.add(c.photoId);

    // Craft or another purchase in the same millisecond: the exact order cannot be verified, so both hypotheses are tested.
    const tied = [
      ...h.crafts.filter((c) => c.createdAt.getTime() === o.createdAt.getTime()).map((c) => c.photoId),
      ...h.openings.filter((x) => x.createdAt.getTime() === o.createdAt.getTime() && x.purchaseId !== o.purchaseId).map((x) => x.photoId),
    ];
    const variants = tied.length > 0 ? [ownedBase, new Set([...ownedBase, ...tied])] : [ownedBase];

    if (poolAt.length === 0) { photoMismatches.push({ openingId: o.id, nonce: o.nonce, reason: "no photo in this rarity" }); continue; }
    const ok = variants.some((owned) => {
      const photo = pickPhoto(u2, poolAt, owned);
      return photo.id === o.photoId && !owned.has(photo.id) === o.isNew;
    });
    if (ok) continue;
    if (tied.length > 0) photoUnverifiable.push({ openingId: o.id, nonce: o.nonce });
    else photoMismatches.push({ openingId: o.id, nonce: o.nonce, reason: "photo or “new” status differs from the computation" });
  }

  return {
    seed: { id: seed.id, seed: seed.seed, hash: seed.hash, revealedAt: seed.revealedAt },
    hashMatches: hashSeed(seed.seed) === seed.hash,
    checked: openings.length,
    mismatches,
    photoMismatches,
    photoUnverifiable,
    foilMismatches,
  };
}

async function loadSeriesHistory(userId: string, seriesId: string) {
  const [photos, openings, crafts] = await Promise.all([
    prisma.photo.findMany({ where: { seriesId, isBonus: false, pendingAt: null }, orderBy: { number: "asc" }, select: { id: true, rarity: true, releasedAt: true } }),
    prisma.opening.findMany({ where: { userId, case: { seriesId } }, select: { photoId: true, purchaseId: true, index: true, createdAt: true } }),
    prisma.shardTransaction.findMany({ where: { userId, seriesId, reason: "CRAFT", photoId: { not: null } }, select: { photoId: true, createdAt: true } }),
  ]);
  return { photos, openings, crafts: crafts.map((c) => ({ photoId: c.photoId!, createdAt: c.createdAt })) };
}
