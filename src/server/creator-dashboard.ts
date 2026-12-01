import { fillDays, trend } from "@/lib/dashboard";
import { creatorShareOfSales } from "@/lib/revenue-share";
import { prisma } from "./db";
import { FREE_PROVIDERS } from "./draw";
import { AppError } from "./errors";

const DAY = 86_400_000;

/**
 * Sales dashboard of a creator: the last `days` days against the previous period, a per-day curve, the best sellers and the audience.
 * Only paid purchases count (crafts with shards are free openings). Revenue is what members paid (VAT included); the creator's
 * share is the indicative revenue share, computed per purchase excluding VAT and PSP fees (`creatorShareCents`).
 */
export async function creatorDashboard(userId: string, days = 30) {
  const creator = await prisma.creator.findUnique({ where: { userId }, select: { id: true, revenueShareBps: true } });
  if (!creator) throw new AppError("CREATOR_REQUIRED");
  const now = new Date();
  const since = new Date(now.getTime() - days * DAY);
  const before = new Date(since.getTime() - days * DAY);
  const paid = { status: "FULFILLED" as const, provider: { notIn: FREE_PROVIDERS }, case: { series: { creatorId: creator.id } } };

  const [cur, prev, sales, daily, perCase, openingsCur, openingsPrev, buyersAll, completions] = await Promise.all([
    prisma.purchase.aggregate({ where: { ...paid, createdAt: { gte: since } }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.purchase.aggregate({ where: { ...paid, createdAt: { gte: before, lt: since } }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.$queryRaw<{ amountCents: number; netCents: number | null; count: bigint }[]>`
      SELECT p."amountCents", i."netCents", COUNT(*) AS count
      FROM "Purchase" p JOIN "Case" c ON c."id" = p."caseId" JOIN "Series" s ON s."id" = c."seriesId" LEFT JOIN "Invoice" i ON i."purchaseId" = p."id"
      WHERE s."creatorId" = ${creator.id} AND p."status" = 'FULFILLED' AND p."provider" <> ALL(${FREE_PROVIDERS}) AND p."createdAt" >= ${since}
      GROUP BY 1, 2`,
    prisma.$queryRaw<{ day: Date; revenue: bigint; purchases: bigint }[]>`
      SELECT date_trunc('day', p."createdAt" AT TIME ZONE 'UTC') AS day, COALESCE(SUM(p."amountCents"), 0) AS revenue, COUNT(*) AS purchases
      FROM "Purchase" p JOIN "Case" c ON c."id" = p."caseId" JOIN "Series" s ON s."id" = c."seriesId"
      WHERE s."creatorId" = ${creator.id} AND p."status" = 'FULFILLED' AND p."provider" <> ALL(${FREE_PROVIDERS}) AND p."createdAt" >= ${since}
      GROUP BY 1`,
    prisma.purchase.groupBy({ by: ["caseId"], where: { ...paid, createdAt: { gte: since } }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.opening.count({ where: { case: { series: { creatorId: creator.id } }, createdAt: { gte: since } } }),
    prisma.opening.count({ where: { case: { series: { creatorId: creator.id } }, createdAt: { gte: before, lt: since } } }),
    prisma.purchase.groupBy({ by: ["userId"], where: paid, _count: { _all: true }, _min: { createdAt: true } }),
    prisma.seriesCompletion.count({ where: { series: { creatorId: creator.id } } }),
  ]);

  const caseIds = perCase.map((c) => c.caseId);
  const cases = await prisma.case.findMany({ where: { id: { in: caseIds } }, select: { id: true, name: true, series: { select: { title: true } } } });
  const caseName = new Map(cases.map((c) => [c.id, `${c.series.title} · ${c.name}`]));

  const revenue = cur._sum.amountCents ?? 0;
  const prevRevenue = prev._sum.amountCents ?? 0;
  const buyers = buyersAll.length;
  const repeat = buyersAll.filter((b) => b._count._all >= 2).length;
  const newBuyers = buyersAll.filter((b) => b._min.createdAt && b._min.createdAt >= since).length;
  const dailyRevenue = daily.map((d) => ({ day: d.day, value: Number(d.revenue) }));
  const dailyPurchases = daily.map((d) => ({ day: d.day, value: Number(d.purchases) }));

  return {
    days,
    revenueCents: revenue, shareCents: creatorShareOfSales(sales, creator.revenueShareBps), revenueTrend: trend(revenue, prevRevenue),
    purchases: cur._count._all, purchasesTrend: trend(cur._count._all, prev._count._all),
    openings: openingsCur, openingsTrend: trend(openingsCur, openingsPrev),
    averageBasketCents: cur._count._all ? Math.round(revenue / cur._count._all) : 0,
    audience: { buyers, newBuyers, repeatRate: buyers ? repeat / buyers : 0, completions },
    dailyRevenue: fillDays(dailyRevenue, days, now),
    dailyPurchases: fillDays(dailyPurchases, days, now),
    bestSellers: perCase
      .map((c) => ({ name: caseName.get(c.caseId) ?? "?", purchases: c._count._all, revenueCents: c._sum.amountCents ?? 0 }))
      .sort((a, b) => b.revenueCents - a.revenueCents)
      .slice(0, 5),
  };
}
