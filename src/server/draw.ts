import { mediaKindOf, type MediaKind } from "@/lib/media";
import { caseCraftCost, parseDrawConfig, parseShardConfig } from "@/lib/draw/config";
import { parseTiers, tierInfo, type Tier, type TierInfo } from "@/lib/rarity";
import { nextPity, pickPhoto, rollRarity, type Pity } from "@/lib/draw/engine";
import { drawFloats } from "@/lib/draw/fairness";
import { FOIL_CHANCE, isFoil, spareRegular } from "@/lib/draw/foil";
import { completeSeriesIfDone, releasedPhoto } from "./collection";
import { prisma, type Tx } from "./db";
import { drawExclusions, emptyRarities } from "./draw-pool";
import { AppError } from "./errors";
import { isEnabled } from "./flags";
import { mediaUrls } from "./media-url";
import { lockActiveSeed } from "./seeds";

export type DrawResult = {
  index: number;
  nonce: number;
  rarity: string;
  /** Name, color and effects level of the rarity (specific to the collection). */
  tier: TierInfo;
  photo: { id: string; number: number; title: string; imageUrl: string; kind: MediaKind };
  isNew: boolean;
  /** Shiny version of the photo. */
  foil: boolean;
  /**
   * Shards credited by the draw itself: what a duplicate gives, or 0 for a new photo (and for a duplicate decraft can
   * take while `shardsOnDecraftOnly` and `decraft` are both on).
   */
  shardsGained: number;
  /**
   * Only on a duplicate that earned nothing at draw time because of `shardsOnDecraftOnly` (absent otherwise, so the
   * answer is unchanged while the flag is off): the shards decrafting a copy of it gives, for the opening screen.
   */
  decraftValue?: number;
};

export type FulfillResult = {
  purchaseId: string;
  openings: DrawResult[];
  pity: Pity;
  shardBalance: number;
  seriesCompleted: boolean;
};

/** `Purchase.provider` of a case crafted with shards instead of being paid for (amount 0, shards debited at fulfilment). */
export const SHARDS_PROVIDER = "shards";
/** `Purchase.provider` of an opening redeemed from a subscription's credits (amount 0: the subscription period was the payment). */
export const SUBSCRIPTION_PROVIDER = "subscription";
/** `Purchase.provider` of a free subscription's period (amount 0, nothing to pay): confirmed at once, without a payment provider. */
export const FREE_PLAN_PROVIDER = "free";
/** `Purchase.provider` of an opening redeemed from a streak reward (amount 0: a gift from the creator). */
export const STREAK_PROVIDER = "streak";
/** `Purchase.provider` of an opening paid with referral credits (amount 0: offered by the platform). */
export const REFERRAL_PROVIDER = "referral";
/** Openings that are not a sale: excluded from purchase counts and from invoices. */
export const FREE_PROVIDERS = [SHARDS_PROVIDER, SUBSCRIPTION_PROVIDER, FREE_PLAN_PROVIDER, STREAK_PROVIDER, REFERRAL_PROVIDER];

export type LockedPurchase = {
  id: string; status: string; kind: string; userId: string; caseId: string; quantity: number; provider: string; subscriptionId: string | null;
};

export async function lockPurchase(tx: Tx, purchaseId: string): Promise<LockedPurchase> {
  const [p] = await tx.$queryRaw<LockedPurchase[]>`
    SELECT "id", "status"::text AS "status", "kind"::text AS "kind", "userId", "caseId", "quantity", "provider", "subscriptionId"
    FROM "Purchase" WHERE "id" = ${purchaseId} FOR UPDATE`;
  if (!p) throw new AppError("NOT_FOUND");
  return p;
}

/** Deals the draws of a paid purchase. Idempotent: an already-dealt purchase returns its draws. */
export function fulfillPurchase(purchaseId: string): Promise<FulfillResult> {
  return prisma.$transaction((tx) => fulfillInTx(tx, purchaseId));
}

/**
 * Lock order: Purchase → PityState → ServerSeed → ShardBalance.
 * A case crafted with shards goes through this same function (its shards are debited here, after the balance lock),
 * so crafts and purchases can never deadlock each other.
 */
export async function fulfillInTx(tx: Tx, purchaseId: string): Promise<FulfillResult> {
  const purchase = await lockPurchase(tx, purchaseId);
  // A subscription period is fulfilled by crediting the subscription (see confirmSubscriptionPayment), never by drawing.
  if (purchase.kind !== "CASES") throw new AppError("NOT_FOUND");
  if (purchase.status === "FULFILLED") return loadFulfilled(tx, purchase);
  if (purchase.status !== "PAID") throw new AppError("PURCHASE_NOT_PAID");

  const { userId, caseId } = purchase;
  const kase = await tx.case.findUniqueOrThrow({
    where: { id: caseId },
    include: { series: { include: { photos: { where: { isBonus: false, ...releasedPhoto }, orderBy: { number: "asc" } } } } },
  });
  const drawCfg = parseDrawConfig(kase.drawConfig);
  const shardCfg = parseShardConfig(kase.series.shardConfig);
  const tiers = parseTiers(kase.series.rarities);
  const seriesId = kase.seriesId;

  await tx.$executeRaw`
    INSERT INTO "PityState" ("userId", "caseId") VALUES (${userId}, ${caseId}) ON CONFLICT DO NOTHING`;
  const [pityRow] = await tx.$queryRaw<Pity[]>`
    SELECT "sinceLegendary", "sinceRare" FROM "PityState"
    WHERE "userId" = ${userId} AND "caseId" = ${caseId} FOR UPDATE`;
  const seed = await lockActiveSeed(tx, userId);
  const balanceBefore = await lockShardBalance(tx, userId, seriesId);
  const craftCost = purchase.provider === SHARDS_PROVIDER ? caseCraftCost(drawCfg, shardCfg) : 0;
  if (balanceBefore < craftCost) throw new AppError("INSUFFICIENT_SHARDS");

  // Normally impossible: the purchase already rejects a seed without a client seed, and rotation is blocked while a purchase is in progress.
  if (!seed.clientSeed) throw new AppError("CLIENT_SEED_REQUIRED");
  const clientSeed = seed.clientSeed;
  const items = await tx.inventoryItem.findMany({
    where: { userId, photo: { seriesId } },
    select: { photoId: true, quantity: true, foils: true },
  });
  const owned = new Set(items.map((i) => i.photoId));
  // Copies and foils held of each photo, followed draw by draw: tells whether a drawn copy can ever be decrafted.
  const held = new Map(items.map((i) => [i.photoId, { quantity: i.quantity, foils: i.foils }]));

  // Foil roll of these draws; null while the `foils` flag is off: no roll at all, like the openings made before foils.
  const foilChance = (await isEnabled("foils")) ? FOIL_CHANCE : null;
  // Read once for the whole purchase, so a ×10 never mixes both rules. With `shardsOnDecraftOnly` and `decraft` both on,
  // a duplicate that decrafting can take credits nothing now: its shards come when the member decrafts the copy (which
  // still joins the inventory), so it is never paid twice. Otherwise (either flag off, or a copy decraft can never take)
  // the duplicate credits its value at once, as before.
  const shardsOnDecraftOnly = (await isEnabled("shardsOnDecraftOnly")) && (await isEnabled("decraft"));
  // Photos hidden by moderation, left out of these draws while `excludeHiddenFromDraws` is on (null while off: nothing is
  // left out, as before). A rarity the draw can reach with no photo left closes the drop rather than changing its odds.
  const excluded = await drawExclusions(tx, seriesId);
  if (excluded && emptyRarities(drawCfg, tiers, kase.series.photos, excluded).length > 0) throw new AppError("CASE_UNAVAILABLE");

  // 1. Draws (pure computation, nothing written yet)
  let pity: Pity = { sinceLegendary: pityRow.sinceLegendary, sinceRare: pityRow.sinceRare };
  const draws = [];
  for (let index = 0; index < purchase.quantity; index++) {
    const nonce = seed.nextNonce + index;
    const [u1, u2, u3] = drawFloats(seed.seed, clientSeed, nonce);
    const rarity = rollRarity(u1, pity, drawCfg);
    const inRarity = kase.series.photos.filter((p) => p.rarity === tiers[rarity].key);
    const pool = excluded ? inRarity.filter((p) => !excluded.has(p.id)) : inRarity;
    if (pool.length === 0) throw new Error(`Series ${seriesId} has no ${tiers[rarity].key} photo`);
    const photo = pickPhoto(u2, pool, owned);
    const isNew = !owned.has(photo.id);
    owned.add(photo.id);
    const foil = foilChance !== null && isFoil(u3, foilChance);
    const duplicateValue = isNew ? 0 : shardCfg.perDuplicate[rarity];
    const paidOnDecraft = shardsOnDecraftOnly && addsSpareCopy(held, photo.id, foil);
    draws.push({
      index,
      nonce,
      rarity: tiers[rarity].key,
      photo,
      isNew,
      foil,
      shardsGained: paidOnDecraft ? 0 : duplicateValue,
      decraftValue: paidOnDecraft && duplicateValue > 0 ? duplicateValue : undefined,
      pityBefore: pity,
      excludedPhotoIds: pool.length < inRarity.length ? inRarity.filter((p) => excluded?.has(p.id)).map((p) => p.id) : [],
    });
    pity = nextPity(pity, rarity, drawCfg);
  }

  // 2. Writes
  const now = new Date();
  const created = await tx.opening.createManyAndReturn({
    data: draws.map((d) => ({
      purchaseId,
      index: d.index,
      userId,
      caseId,
      serverSeedId: seed.id,
      clientSeed,
      nonce: d.nonce,
      rarity: d.rarity,
      photoId: d.photo.id,
      isNew: d.isNew,
      foil: d.foil,
      foilChance,
      shardsGained: d.shardsGained,
      pityLegendaryBefore: d.pityBefore.sinceLegendary,
      pityRareBefore: d.pityBefore.sinceRare,
      excludedPhotoIds: d.excludedPhotoIds,
      createdAt: now,
    })),
    select: { id: true, index: true },
  });
  const openingIdByIndex = new Map(created.map((o) => [o.index, o.id]));

  // `credited`: copies whose shards this draw credited although `shardsOnDecraftOnly` is on (decraft can never take
  // them), so that decraft never pays them again, even once traded (see creditedLeft in decraft.ts).
  const perPhoto = new Map<string, { count: number; foils: number; credited: number }>();
  for (const d of draws) {
    const c = perPhoto.get(d.photo.id) ?? { count: 0, foils: 0, credited: 0 };
    perPhoto.set(d.photo.id, { count: c.count + 1, foils: c.foils + (d.foil ? 1 : 0), credited: c.credited + (shardsOnDecraftOnly && d.shardsGained > 0 ? 1 : 0) });
  }
  for (const [photoId, { count, foils, credited }] of perPhoto) {
    await tx.inventoryItem.upsert({
      where: { userId_photoId: { userId, photoId } },
      create: { userId, photoId, quantity: count, foils, creditedCopies: credited, source: "DRAW", firstObtainedAt: now },
      update: { quantity: { increment: count }, foils: { increment: foils }, creditedCopies: { increment: credited } },
    });
  }

  const duplicates = draws.filter((d) => d.shardsGained > 0);
  const shardsTotal = duplicates.reduce((sum, d) => sum + d.shardsGained, 0);
  const balance = await tx.shardBalance.update({
    where: { userId_seriesId: { userId, seriesId } },
    data: { balance: { increment: shardsTotal - craftCost } },
  });
  if (craftCost > 0) {
    await tx.shardTransaction.create({ data: { userId, seriesId, delta: -craftCost, reason: "CRAFT", createdAt: now } });
  }
  if (duplicates.length > 0) {
    await tx.shardTransaction.createMany({
      data: duplicates.map((d) => ({
        userId,
        seriesId,
        delta: d.shardsGained,
        reason: "DUPLICATE" as const,
        openingId: openingIdByIndex.get(d.index),
        createdAt: now,
      })),
    });
  }

  await tx.pityState.update({ where: { userId_caseId: { userId, caseId } }, data: pity });
  await tx.serverSeed.update({ where: { id: seed.id }, data: { nextNonce: seed.nextNonce + draws.length } });
  await tx.purchase.update({ where: { id: purchaseId }, data: { status: "FULFILLED", fulfilledAt: now } });
  const seriesCompleted = await completeSeriesIfDone(tx, userId, seriesId, now);
  const urls = await mediaUrls(userId, tx);

  return {
    purchaseId,
    openings: draws.map((d) => ({
      index: d.index,
      nonce: d.nonce,
      rarity: d.rarity,
      tier: tierInfo(tiers, d.rarity),
      photo: { id: d.photo.id, number: d.photo.number, title: d.photo.title, imageUrl: urls.photo(d.photo.id), kind: mediaKindOf(d.photo.storageKey) },
      isNew: d.isNew,
      foil: d.foil,
      shardsGained: d.shardsGained,
      ...(d.decraftValue !== undefined && { decraftValue: d.decraftValue }),
    })),
    pity,
    shardBalance: balance.balance,
    seriesCompleted,
  };
}

/**
 * Adds a drawn copy to `held` and tells whether it gives one more copy that decraft can take (spareRegular, the very
 * rule of decraft.ts: the member keeps one copy and every foil). A regular duplicate always does; a foil duplicate only
 * while no foil was held (the foil becomes the copy kept, a regular one turns spare); a new photo never does.
 */
export function addsSpareCopy(held: Map<string, { quantity: number; foils: number }>, photoId: string, foil: boolean): boolean {
  const before = held.get(photoId) ?? { quantity: 0, foils: 0 };
  const after = { quantity: before.quantity + 1, foils: before.foils + (foil ? 1 : 0) };
  held.set(photoId, after);
  return spareRegular(after.quantity, after.foils) > spareRegular(before.quantity, before.foils);
}

export async function lockShardBalance(tx: Tx, userId: string, seriesId: string): Promise<number> {
  await tx.$executeRaw`
    INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES (${userId}, ${seriesId}, 0)
    ON CONFLICT DO NOTHING`;
  const [row] = await tx.$queryRaw<{ balance: number }[]>`
    SELECT "balance" FROM "ShardBalance" WHERE "userId" = ${userId} AND "seriesId" = ${seriesId} FOR UPDATE`;
  return row.balance;
}

/** Response for an already-dealt purchase (replayed webhook or request). */
async function loadFulfilled(tx: Tx, purchase: LockedPurchase): Promise<FulfillResult> {
  const p = await tx.purchase.findUniqueOrThrow({
    where: { id: purchase.id },
    include: {
      openings: { orderBy: { index: "asc" }, include: { photo: true } },
      case: { select: { seriesId: true, series: { select: { rarities: true, shardConfig: true } } } },
    },
  });
  const tiers: Tier[] = parseTiers(p.case.series.rarities);
  const perDuplicate = parseShardConfig(p.case.series.shardConfig).perDuplicate;
  const key = { userId: p.userId, seriesId: p.case.seriesId };
  const pity = await tx.pityState.findUniqueOrThrow({ where: { userId_caseId: { userId: p.userId, caseId: p.caseId } } });
  const balance = await tx.shardBalance.findUnique({ where: { userId_seriesId: key } });
  const completion = await tx.seriesCompletion.findUnique({ where: { userId_seriesId: key } });
  const urls = await mediaUrls(p.userId, tx);
  return {
    purchaseId: p.id,
    openings: p.openings.map((o) => ({
      index: o.index,
      nonce: o.nonce,
      rarity: o.rarity,
      tier: tierInfo(tiers, o.rarity),
      photo: { id: o.photo.id, number: o.photo.number, title: o.photo.title, imageUrl: urls.photo(o.photo.id), kind: mediaKindOf(o.photo.storageKey) },
      isNew: o.isNew,
      foil: o.foil,
      shardsGained: o.shardsGained,
      ...replayedDecraftValue(o, perDuplicate[tiers.findIndex((t) => t.key === o.rarity)] ?? 0),
    })),
    pity: { sinceLegendary: pity.sinceLegendary, sinceRare: pity.sinceRare },
    shardBalance: balance?.balance ?? 0,
    seriesCompleted: completion !== null && completion.completedAt.getTime() === p.fulfilledAt?.getTime(),
  };
}

/**
 * `decraftValue` of a replayed draw. A duplicate that credited nothing although its rarity is worth shards was drawn
 * under `shardsOnDecraftOnly` (with the flag off, a duplicate always credits its value), so it gets the same field as
 * when it was dealt; any other draw gets none, as before the flag existed.
 */
export function replayedDecraftValue(o: { isNew: boolean; shardsGained: number }, value: number): { decraftValue?: number } {
  return !o.isNew && o.shardsGained === 0 && value > 0 ? { decraftValue: value } : {};
}
