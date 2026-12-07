import { parseShardConfig } from "@/lib/draw/config";
import { creditedLeft } from "@/lib/draw/foil";
import { parseTiers } from "@/lib/rarity";
import { prisma } from "./db";
import { lockShardBalance } from "./draw";
import { AppError } from "./errors";
import { isEnabled } from "./flags";

/** Most copies decrafted in one request (a ×10 opening, or "decraft every duplicate" of a big collection). */
export const MAX_DECRAFT_ITEMS = 200;

export type DecraftItem = { photoId: string; count: number };
export type DecraftResult = {
  /** Shards earned, in total. */
  gained: number;
  /** New shard balance of each collection touched, by series id. */
  balances: Record<string, number>;
  /** Copies left of each decrafted photo, by photo id. */
  quantities: Record<string, number>;
};

/**
 * Decrafting: turns spare copies of photos back into shards of their collection, each worth what a duplicate of its
 * rarity gives (Series.shardConfig). Only spare copies go: the member always keeps one copy of every photo, so their
 * progress (series completion, the "owned" set the fair draw prefers to skip) never moves backwards. Foil copies never go.
 * All or nothing: if any copy is gone (traded, decrafted elsewhere), nothing is decrafted.
 */
export async function decraft(userId: string, items: DecraftItem[]): Promise<DecraftResult> {
  const counts = new Map<string, number>();
  for (const { photoId, count } of items) counts.set(photoId, (counts.get(photoId) ?? 0) + count);
  if (counts.size === 0 || [...counts.values()].some((n) => !Number.isInteger(n) || n < 1) || [...counts.values()].reduce((a, n) => a + n, 0) > MAX_DECRAFT_ITEMS) {
    throw new AppError("INVALID_QUANTITY");
  }

  const photos = await prisma.photo.findMany({
    where: { id: { in: [...counts.keys()] }, isBonus: false, series: { status: { not: "DRAFT" } } },
    select: { id: true, rarity: true, seriesId: true, series: { select: { rarities: true, shardConfig: true } } },
  });
  if (photos.length !== counts.size) throw new AppError("NOT_DECRAFTABLE", "One of these photos can't be decrafted.");
  const value = new Map(photos.map((p) => {
    const tier = parseTiers(p.series.rarities).findIndex((t) => t.key === p.rarity);
    return [p.id, parseShardConfig(p.series.shardConfig).perDuplicate[tier] ?? 0];
  }));

  // Read once per request (decrafting itself needs the `decraft` flag, so this is the rule of the draws too).
  const creditedCount = await isEnabled("shardsOnDecraftOnly");

  return prisma.$transaction(async (tx) => {
    // Same lock order as a draw (ShardBalance, then the inventory rows), so a decraft and an opening never deadlock.
    const seriesIds = [...new Set(photos.map((p) => p.seriesId))].sort();
    for (const seriesId of seriesIds) await lockShardBalance(tx, userId, seriesId);

    const now = new Date();
    const quantities: Record<string, number> = {};
    const gainedBySeries = new Map<string, number>();
    for (const p of [...photos].sort((a, b) => a.id.localeCompare(b.id))) {
      const count = counts.get(p.id)!;
      // What is left must still cover one copy and every foil (see spareRegular).
      const taken = await tx.$queryRaw<{ quantity: number; creditedCopies: number }[]>`
        UPDATE "InventoryItem" SET "quantity" = "quantity" - ${count}
        WHERE "userId" = ${userId} AND "photoId" = ${p.id} AND "quantity" - ${count} >= GREATEST(1, "foils")
        RETURNING "quantity", "creditedCopies"`;
      if (taken.length !== 1) throw new AppError("NOT_DECRAFTABLE", "You can only decraft your spare copies.");
      const { quantity, creditedCopies } = taken[0];
      quantities[p.id] = quantity;
      // Unpaid copies go first; the copies already paid at draw time are used up only once nothing else is left.
      const credited = creditedLeft(creditedCopies, quantity);
      if (credited !== creditedCopies) await tx.inventoryItem.update({ where: { userId_photoId: { userId, photoId: p.id } }, data: { creditedCopies: credited } });
      const delta = value.get(p.id)! * (creditedCount ? count - (creditedCopies - credited) : count);
      gainedBySeries.set(p.seriesId, (gainedBySeries.get(p.seriesId) ?? 0) + delta);
      if (delta > 0) await tx.shardTransaction.create({ data: { userId, seriesId: p.seriesId, delta, reason: "DECRAFT", photoId: p.id, createdAt: now } });
    }

    const balances: Record<string, number> = {};
    for (const seriesId of seriesIds) {
      const b = await tx.shardBalance.update({
        where: { userId_seriesId: { userId, seriesId } },
        data: { balance: { increment: gainedBySeries.get(seriesId) ?? 0 } },
      });
      balances[seriesId] = b.balance;
    }
    return { gained: [...gainedBySeries.values()].reduce((a, n) => a + n, 0), balances, quantities };
  });
}
