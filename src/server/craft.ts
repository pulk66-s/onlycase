import { mediaKindOf } from "@/lib/media";
import { Prisma } from "@/generated/prisma/client";
import { parseShardConfig } from "@/lib/draw/config";
import { parseTiers, tierInfo } from "@/lib/rarity";
import { completeSeriesIfDone, photoImageUrl } from "./collection";
import { prisma } from "./db";
import { lockShardBalance } from "./draw";
import { AppError } from "./errors";

/** Crafts a missing photo using its series' shards. */
export async function craftPhoto(userId: string, photoId: string) {
  try {
    return await prisma.$transaction(async (tx) => {
      const photo = await tx.photo.findUnique({ where: { id: photoId }, include: { series: true } });
      if (!photo) throw new AppError("NOT_FOUND");
      if (photo.isBonus || photo.series.status !== "LIVE") throw new AppError("NOT_CRAFTABLE");

      const { seriesId } = photo;
      const tiers = parseTiers(photo.series.rarities);
      const cost = parseShardConfig(photo.series.shardConfig).craftCost[tierInfo(tiers, photo.rarity).index];

      // The balance lock serializes crafts and draws of the same series.
      const balance = await lockShardBalance(tx, userId, seriesId);
      const owned = await tx.inventoryItem.findUnique({ where: { userId_photoId: { userId, photoId } } });
      if (owned) throw new AppError("ALREADY_OWNED");
      if (balance < cost) throw new AppError("INSUFFICIENT_SHARDS");

      const now = new Date();
      const updated = await tx.shardBalance.update({
        where: { userId_seriesId: { userId, seriesId } },
        data: { balance: { decrement: cost } },
      });
      await tx.shardTransaction.create({
        data: { userId, seriesId, delta: -cost, reason: "CRAFT", photoId, createdAt: now },
      });
      await tx.inventoryItem.create({
        data: { userId, photoId, quantity: 1, source: "CRAFT", firstObtainedAt: now },
      });
      const seriesCompleted = await completeSeriesIfDone(tx, userId, seriesId, now);

      return {
        photo: { id: photo.id, number: photo.number, title: photo.title, rarity: photo.rarity, tier: tierInfo(tiers, photo.rarity), imageUrl: photoImageUrl(photo.id), kind: mediaKindOf(photo.storageKey) },
        cost,
        shardBalance: updated.balance,
        seriesCompleted,
      };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError("ALREADY_OWNED");
    throw e;
  }
}
