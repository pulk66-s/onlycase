import { parseDrawConfig, rareFromOf } from "@/lib/draw/config";
import { readOpeningFx } from "@/lib/opening-fx";
import { parseTiers } from "@/lib/rarity";
import { getCurrentUser } from "@/server/auth";
import { getFlags } from "@/server/flags";
import { prisma } from "@/server/db";
import { drawExclusions, emptyRarities } from "@/server/draw-pool";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { hiddenInReview } from "@/server/review-visibility";
import { dropCoverUrl, photoPreviewUrl } from "@/server/media-url";
import { getUserCaseState, rarityRates } from "@/server/stats";
import { streakCreditsFor } from "@/server/streaks";
import { listPublicPlans, subscriptionCreditsFor } from "@/server/subscriptions";

const tierRef = (tiers: ReturnType<typeof parseTiers>, key: string) => {
  const t = tiers.find((x) => x.key === key) ?? tiers[0];
  return { key: t.key, label: t.label, color: t.color };
};

export const GET = handle(async (_req, ctx: RouteContext<"/api/cases/[slug]">) => {
  const { slug } = await ctx.params;
  // Session and case in parallel (two fewer round trips on the critical path).
  const [kase, user] = await Promise.all([
    prisma.case.findUnique({
      where: { slug },
      include: { series: { include: { creator: true, photos: { where: { pendingAt: null }, select: { id: true, number: true, title: true, rarity: true, isBonus: true, isPreview: true, hiddenAt: true }, orderBy: { number: "asc" } } } } },
    }),
    getCurrentUser(),
  ]);
  if (!kase || kase.series.status === "DRAFT" || kase.series.takenDownAt || hiddenInReview(kase.series.status, kase.series.creator.userId, user)) throw new AppError("NOT_FOUND");

  const cfg = parseDrawConfig(kase.drawConfig);
  const tiers = parseTiers(kase.series.rarities);
  // While `excludeHiddenFromDraws` is on, the photos the draws leave out are not counted, and a rarity left without photos
  // closes the drop (src/server/draw-pool.ts); while it is off (null), everything is as before.
  const excluded = await drawExclusions(prisma, kase.seriesId);
  const drawable = kase.series.photos.filter((p) => !p.isBonus && !excluded?.has(p.id));
  const openable = !excluded || emptyRarities(cfg, tiers, drawable, excluded).length === 0;

  // Player state: pity/spending and a summary of their collection, in parallel. The summary saves the browser a second call.
  const [plans, subscriptions, streakRewards] = await Promise.all([
    listPublicPlans({ caseId: kase.id }),
    user ? subscriptionCreditsFor(user.id, kase.id) : [],
    user ? streakCreditsFor(user.id, kase.id) : [],
  ]);
  const [me, collection] = user
    ? await Promise.all([
        getUserCaseState(user.id, kase),
        Promise.all([
          prisma.inventoryItem.count({ where: { userId: user.id, photo: { seriesId: kase.seriesId, isBonus: false, ...(excluded && { id: { notIn: [...excluded] } }) } } }),
          prisma.shardBalance.findUnique({ where: { userId_seriesId: { userId: user.id, seriesId: kase.seriesId } } }),
          prisma.seriesCompletion.findUnique({ where: { userId_seriesId: { userId: user.id, seriesId: kase.seriesId } } }),
        ]).then(([owned, balance, completion]) => ({
          series: { id: kase.series.id, slug: kase.series.slug, title: kase.series.title },
          owned, total: drawable.length, shardBalance: balance?.balance ?? 0, completedAt: completion?.completedAt ?? null,
        })),
      ])
    : [null, null];

  return Response.json({
    case: {
      slug: kase.slug,
      name: kase.name,
      active: kase.active && kase.series.status === "LIVE" && kase.series.creator.active && openable,
      priceCents: kase.priceCents,
      bundlePriceCents: kase.bundlePriceCents,
      currency: "EUR",
      openingFx: readOpeningFx(kase.openingFx),
    },
    series: {
      slug: kase.series.slug, title: kase.series.title, description: kase.series.description, photoCount: drawable.length,
      // The drop's own image when it has one (flag `caseCovers`), else the collection's cover.
      coverUrl: dropCoverUrl(kase, kase.series, (await getFlags()).caseCovers),
      /** The viewer may report the collection: on public view and not theirs (see reportSeries). */
      canReport: !!user && kase.series.creator.userId !== user.id && (kase.series.status === "LIVE" || kase.series.status === "ARCHIVED"),
    },
    creator: { handle: kase.series.creator.handle, displayName: kase.series.creator.displayName },
    rarities: rarityRates(kase.drawConfig, kase.series.rarities).map((r) => ({
      ...r,
      photoCount: drawable.filter((p) => p.rarity === r.key).length,
    })),
    // Only ids and blurred URLs: the sharp image stays behind /api/photos/[id]/image.
    previews: kase.series.photos.filter((p) => p.isPreview && !p.hiddenAt).map((p) => ({
      id: p.id, title: p.title, rarity: tierRef(tiers, p.rarity), previewUrl: photoPreviewUrl(p.id),
    })),
    pity: { ...cfg.pity, rareFrom: rareFromOf(cfg) },
    topTier: { label: tiers[tiers.length - 1].label, color: tiers[tiers.length - 1].color },
    guaranteeTier: { label: tiers[Math.min(rareFromOf(cfg), tiers.length - 1)].label, color: tiers[Math.min(rareFromOf(cfg), tiers.length - 1)].color },
    me,
    collection,
    /** Subscriptions offered on this drop, and the viewer's subscriptions with cases of it left to open. */
    plans,
    subscriptions,
    /** The viewer's streak rewards with cases of this drop left to open. */
    streakRewards,
    /** The viewer's referral credits, usable on any drop but their own. */
    referralCredits: user && kase.series.creator.userId !== user.id ? user.referralCredits : 0,
  });
});
