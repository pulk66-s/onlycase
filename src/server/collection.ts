import { mediaKindOf } from "@/lib/media";
import { readOpeningFx } from "@/lib/opening-fx";
import { parseTiers } from "@/lib/rarity";
import { craftCostOf, parseDrawConfig, parseShardConfig } from "@/lib/draw/config";
import { paidSpares } from "@/lib/draw/foil";
import { prisma, type Tx } from "./db";
import { drawExclusions, emptyRarities } from "./draw-pool";
import { AppError } from "./errors";
import { isEnabled } from "./flags";
import { mediaUrls } from "./media-url";
import { hiddenInReview } from "./review-visibility";
import { rarityRates } from "./stats";

/** Photos members can see and draw: not those added after publication that a moderator hasn't approved yet. */
export const releasedPhoto = { pendingAt: null } as const;

/**
 * Records series completion if the user owns every drawable photo,
 * and grants them the bonus photos. Returns true only the first time.
 * While `excludeHiddenFromDraws` is on, a photo the draws leave out (hidden by moderation) is no longer needed, and a hidden
 * bonus photo is not granted (src/server/draw-pool.ts); while it is off, every released photo counts, as before.
 */
export async function completeSeriesIfDone(tx: Tx, userId: string, seriesId: string, now: Date): Promise<boolean> {
  const excluded = await drawExclusions(tx, seriesId);
  const notExcluded = excluded ? { id: { notIn: [...excluded] } } : {};
  const total = await tx.photo.count({ where: { seriesId, isBonus: false, ...releasedPhoto, ...notExcluded } });
  const owned = await tx.inventoryItem.count({ where: { userId, photo: { seriesId, isBonus: false, ...notExcluded } } });
  if (owned < total) return false;

  const created = await tx.seriesCompletion.createMany({
    data: [{ userId, seriesId, completedAt: now }],
    skipDuplicates: true,
  });
  if (created.count === 0) return false;

  const bonuses = await tx.photo.findMany({ where: { seriesId, isBonus: true, ...notExcluded }, select: { id: true } });
  for (const b of bonuses) {
    await tx.inventoryItem.upsert({
      where: { userId_photoId: { userId, photoId: b.id } },
      create: { userId, photoId: b.id, quantity: 1, source: "REWARD", firstObtainedAt: now },
      update: {},
    });
  }
  return true;
}


/** A user's collection. The image URL is only provided for owned photos. */
export async function getCollection(userId: string, seriesSlug: string) {
  const series = await prisma.series.findUnique({
    where: { slug: seriesSlug },
    include: {
      photos: { where: releasedPhoto, orderBy: { number: "asc" } },
      cases: { where: { active: true }, orderBy: [{ priceCents: "asc" }, { slug: "asc" }] },
      creator: { select: { active: true, userId: true } },
    },
  });
  // Taken down in an emergency (src/server/legal.ts): gone for everyone, collectors included.
  if (!series || series.status === "DRAFT" || series.takenDownAt || hiddenInReview(series.status, series.creator.userId, userId)) throw new AppError("NOT_FOUND");

  const [items, balance, completion, urls] = await Promise.all([
    prisma.inventoryItem.findMany({ where: { userId, photo: { seriesId: series.id } } }),
    prisma.shardBalance.findUnique({ where: { userId_seriesId: { userId, seriesId: series.id } } }),
    prisma.seriesCompletion.findUnique({ where: { userId_seriesId: { userId, seriesId: series.id } } }),
    mediaUrls(userId),
  ]);
  const qty = new Map(items.map((i) => [i.photoId, i.quantity]));
  const foilsOf = new Map(items.map((i) => [i.photoId, i.foils]));
  const creditedOf = new Map(items.map((i) => [i.photoId, i.creditedCopies]));
  // Decrafting pays nothing for a copy already paid at draw time only while `shardsOnDecraftOnly` (and decraft) are on.
  const creditedCounts = (await isEnabled("shardsOnDecraftOnly")) && (await isEnabled("decraft"));
  const tiers = parseTiers(series.rarities);
  const { perDuplicate } = parseShardConfig(series.shardConfig);

  const photos = series.photos.map((p) => {
    const quantity = qty.get(p.id) ?? 0;
    const paid = creditedCounts ? paidSpares(quantity, foilsOf.get(p.id) ?? 0, creditedOf.get(p.id) ?? 0) : 0;
    return {
      id: p.id,
      number: p.number,
      title: p.title,
      rarity: p.rarity,
      isBonus: p.isBonus,
      quantity,
      /** How many of these copies are foil. */
      foils: foilsOf.get(p.id) ?? 0,
      /** Spare copies whose shards were already credited at draw time: decrafting them gives nothing. Only when > 0. */
      ...(paid > 0 && { paidSpares: paid }),
      removed: p.hiddenAt !== null,
      imageUrl: quantity > 0 && !p.hiddenAt ? urls.photo(p.id) : null,
      kind: mediaKindOf(p.storageKey),
      thumbUrl: quantity > 0 && !p.hiddenAt && mediaKindOf(p.storageKey) === "image" ? urls.photo(p.id, "thumb") : null,
    };
  });
  // While `excludeHiddenFromDraws` is on, the photos the draws leave out are not counted (completion no longer needs them),
  // and a case with a rarity left without photos can't be opened (src/server/draw-pool.ts); while it is off (null),
  // everything is as before.
  const excluded = await drawExclusions(prisma, series.id);
  const drawable = photos.filter((p) => !p.isBonus && !excluded?.has(p.id));
  // Cases the user can craft with this collection's shards (a creator can't open their own).
  const craftable = series.status === "LIVE" && series.creator.active && series.creator.userId !== userId;
  const openable = !excluded ? series.cases : series.cases.filter((c) => emptyRarities(parseDrawConfig(c.drawConfig), tiers, series.photos.filter((p) => !p.isBonus), excluded).length === 0);
  const craftCases = craftable ? openable.map((c) => ({ slug: c.slug, name: c.name, cost: craftCostOf({ drawConfig: c.drawConfig, series }), openingFx: readOpeningFx(c.openingFx) })) : [];
  // The same cases, bought straight from the collection: only what the case page already shows publicly (name, prices,
  // and the odds per rarity, computed exactly as on the case page, so they sit next to the buy buttons).
  const buyCases = craftable ? openable.map((c) => ({
    slug: c.slug, name: c.name, priceCents: c.priceCents, bundlePriceCents: c.bundlePriceCents,
    rates: rarityRates(c.drawConfig, series.rarities),
  })) : [];

  return {
    series: { id: series.id, slug: series.slug, title: series.title },
    // `shards`: what a spare copy of this rarity gives when decrafted (= a duplicate's shards).
    tiers: tiers.map(({ key, label, color }, i) => ({ key, label, color, shards: perDuplicate[i] ?? 0 })),
    owned: drawable.filter((p) => p.quantity > 0).length,
    total: drawable.length,
    /** Photos owned in foil at least once. */
    foils: photos.filter((p) => p.foils > 0).length,
    shardBalance: balance?.balance ?? 0,
    completedAt: completion?.completedAt ?? null,
    craftCases,
    buyCases,
    photos,
  };
}
