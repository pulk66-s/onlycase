import { parseDrawConfig, rareFromOf } from "@/lib/draw/config";
import { parseTiers } from "@/lib/rarity";
import { getCurrentUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { consolidated, getUserCaseState } from "@/server/stats";

export const GET = handle(async (_req, ctx: RouteContext<"/api/cases/[slug]">) => {
  const { slug } = await ctx.params;
  // Session et case en parallèle (deux allers-retours en moins sur le chemin critique).
  const [kase, user] = await Promise.all([
    prisma.case.findUnique({
      where: { slug },
      include: { series: { include: { creator: true, photos: { select: { rarity: true, isBonus: true } } } } },
    }),
    getCurrentUser(),
  ]);
  if (!kase || kase.series.status === "DRAFT") throw new AppError("NOT_FOUND");

  const cfg = parseDrawConfig(kase.drawConfig);
  const tiers = parseTiers(kase.series.rarities);
  const sim = consolidated(cfg);
  const drawable = kase.series.photos.filter((p) => !p.isBonus);

  // État du joueur : pitié/dépenses et résumé de sa collection, en parallèle. Le résumé évite un second appel côté navigateur.
  const [me, collection] = user
    ? await Promise.all([
        getUserCaseState(user.id, kase),
        Promise.all([
          prisma.inventoryItem.count({ where: { userId: user.id, photo: { seriesId: kase.seriesId, isBonus: false } } }),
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
      active: kase.active && kase.series.status === "LIVE" && kase.series.creator.active,
      priceCents: kase.priceCents,
      bundlePriceCents: kase.bundlePriceCents,
      currency: "EUR",
    },
    series: {
      slug: kase.series.slug, title: kase.series.title, description: kase.series.description, photoCount: drawable.length,
      coverUrl: kase.series.coverKey ? `/api/series/${kase.series.slug}/cover` : null,
    },
    creator: { handle: kase.series.creator.handle, displayName: kase.series.creator.displayName },
    rarities: tiers.map((t, i) => ({
      key: t.key, label: t.label, color: t.color,
      baseRate: cfg.rates[i],
      consolidatedRate: sim.consolidatedRates[i],
      photoCount: drawable.filter((p) => p.rarity === t.key).length,
    })),
    pity: { ...cfg.pity, rareFrom: rareFromOf(cfg) },
    topTier: { label: tiers[tiers.length - 1].label, color: tiers[tiers.length - 1].color },
    guaranteeTier: { label: tiers[Math.min(rareFromOf(cfg), tiers.length - 1)].label, color: tiers[Math.min(rareFromOf(cfg), tiers.length - 1)].color },
    me,
    collection,
  });
});
