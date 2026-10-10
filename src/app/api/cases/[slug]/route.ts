import { parseDrawConfig, RARITIES } from "@/lib/draw/config";
import { getCurrentUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { consolidated, getUserCaseState } from "@/server/stats";

export const GET = handle(async (_req, ctx: RouteContext<"/api/cases/[slug]">) => {
  const { slug } = await ctx.params;
  const kase = await prisma.case.findUnique({
    where: { slug },
    include: { series: { include: { creator: true, photos: { select: { rarity: true, isBonus: true } } } } },
  });
  if (!kase || kase.series.status === "DRAFT") throw new AppError("NOT_FOUND");

  const cfg = parseDrawConfig(kase.drawConfig);
  const sim = consolidated(cfg);
  const drawable = kase.series.photos.filter((p) => !p.isBonus);
  const user = await getCurrentUser();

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
    rarities: RARITIES.map((rarity, i) => ({
      rarity,
      baseRate: cfg.rates[i],
      consolidatedRate: sim.consolidatedRates[i],
      photoCount: drawable.filter((p) => p.rarity === rarity).length,
    })),
    pity: cfg.pity,
    me: user ? await getUserCaseState(user.id, slug) : null,
  });
});
