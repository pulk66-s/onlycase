import { fillDays, trend } from "@/lib/dashboard";
import { prisma } from "./db";
import { FREE_PROVIDERS } from "./draw";

const DAY = 86_400_000;
/** Reasons that hide a photo at once: they are the urgent ones in the queue. */
const URGENT = ["MINOR", "NON_CONSENSUAL", "ILLEGAL"] as const;

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Overview for moderators: what is waiting (and for how long), how fast it is handled, and how the platform is doing. */
export async function adminDashboard() {
  const now = new Date();
  const d7 = new Date(now.getTime() - 7 * DAY);
  const d14 = new Date(now.getTime() - 14 * DAY);
  const d30 = new Date(now.getTime() - 30 * DAY);
  const paid = { status: "FULFILLED" as const, provider: { notIn: FREE_PROVIDERS } };

  const [
    pendingSeries, openPhotoReports, urgentPhotoReports, oldestPhoto, openSeriesReports, urgentSeriesReports, oldestSeries, openMessageReports, oldestMessage,
    resolvedPhoto, resolvedSeries, resolvedMessage, actionsByType, banned, hiddenPhotos, suspendedSeries,
    users, newUsers7, newUsers14, creators, liveSeries, rev7, rev14, openings7, openings14,
    dailyUsers, dailyRevenue, dailyOpenings, accessRequests, oldestAccess, pendingPhotos,
  ] = await Promise.all([
    prisma.series.findMany({ where: { status: "IN_REVIEW" }, select: { rightsAttestedAt: true, createdAt: true } }),
    prisma.report.groupBy({ by: ["photoId"], where: { status: "OPEN" } }),
    prisma.report.groupBy({ by: ["photoId"], where: { status: "OPEN", reason: { in: [...URGENT] } } }),
    prisma.report.findFirst({ where: { status: "OPEN" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.seriesReport.groupBy({ by: ["seriesId"], where: { status: "OPEN" } }),
    prisma.seriesReport.groupBy({ by: ["seriesId"], where: { status: "OPEN", reason: { in: [...URGENT] } } }),
    prisma.seriesReport.findFirst({ where: { status: "OPEN" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.messageReport.count({ where: { status: "OPEN" } }),
    prisma.messageReport.findFirst({ where: { status: "OPEN" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.report.findMany({ where: { resolvedAt: { gte: d30 } }, select: { createdAt: true, resolvedAt: true } }),
    prisma.seriesReport.findMany({ where: { resolvedAt: { gte: d30 } }, select: { createdAt: true, resolvedAt: true } }),
    prisma.messageReport.findMany({ where: { resolvedAt: { gte: d30 } }, select: { createdAt: true, resolvedAt: true } }),
    prisma.moderationLog.groupBy({ by: ["action"], where: { createdAt: { gte: d7 } }, _count: { _all: true } }),
    prisma.user.count({ where: { bannedAt: { not: null } } }),
    prisma.photo.count({ where: { hiddenAt: { not: null } } }),
    prisma.series.count({ where: { status: "SUSPENDED" } }),
    prisma.user.count({ where: { deletedAt: null } }),
    prisma.user.count({ where: { createdAt: { gte: d7 }, deletedAt: null } }),
    prisma.user.count({ where: { createdAt: { gte: d14, lt: d7 } } }),
    prisma.creator.count({ where: { active: true } }),
    prisma.series.count({ where: { status: "LIVE" } }),
    prisma.purchase.aggregate({ where: { ...paid, createdAt: { gte: d7 } }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.purchase.aggregate({ where: { ...paid, createdAt: { gte: d14, lt: d7 } }, _sum: { amountCents: true } }),
    prisma.opening.count({ where: { createdAt: { gte: d7 } } }),
    prisma.opening.count({ where: { createdAt: { gte: d14, lt: d7 } } }),
    prisma.$queryRaw<{ day: Date; value: bigint }[]>`
      SELECT date_trunc('day', "createdAt" AT TIME ZONE 'UTC') AS day, COUNT(*) AS value FROM "User" WHERE "createdAt" >= ${d14} GROUP BY 1`,
    prisma.$queryRaw<{ day: Date; value: bigint }[]>`
      SELECT date_trunc('day', "createdAt" AT TIME ZONE 'UTC') AS day, COALESCE(SUM("amountCents"), 0) AS value FROM "Purchase"
      WHERE "status" = 'FULFILLED' AND "provider" <> ALL(${FREE_PROVIDERS}) AND "createdAt" >= ${d14} GROUP BY 1`,
    prisma.$queryRaw<{ day: Date; value: bigint }[]>`
      SELECT date_trunc('day', "createdAt" AT TIME ZONE 'UTC') AS day, COUNT(*) AS value FROM "Opening" WHERE "createdAt" >= ${d14} GROUP BY 1`,
    prisma.accessRequest.count({ where: { status: "PENDING" } }),
    prisma.accessRequest.findFirst({ where: { status: "PENDING" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    // Photos added to live collections: one item to review per collection.
    prisma.photo.groupBy({ by: ["seriesId"], where: { pendingAt: { not: null } }, _min: { pendingAt: true } }),
  ]);

  const ageDays = (d: Date | null | undefined) => (d ? Math.floor((now.getTime() - d.getTime()) / DAY) : null);
  const hours = (rows: { createdAt: Date; resolvedAt: Date | null }[]) =>
    avg(rows.filter((r) => r.resolvedAt).map((r) => (r.resolvedAt!.getTime() - r.createdAt.getTime()) / 3_600_000));
  const submitted = [...pendingSeries.map((s) => s.rightsAttestedAt ?? s.createdAt), ...pendingPhotos.map((p) => p._min.pendingAt!)].sort((a, b) => a.getTime() - b.getTime());
  const toPoints = (rows: { day: Date; value: bigint }[]) => fillDays(rows.map((r) => ({ day: r.day, value: Number(r.value) })), 14, now);

  return {
    queues: {
      pendingSeries: pendingSeries.length + pendingPhotos.length, pendingSeriesOldestDays: ageDays(submitted[0]),
      photoReports: openPhotoReports.length, urgentPhotoReports: urgentPhotoReports.length, photoReportsOldestDays: ageDays(oldestPhoto?.createdAt),
      seriesReports: openSeriesReports.length, urgentSeriesReports: urgentSeriesReports.length, seriesReportsOldestDays: ageDays(oldestSeries?.createdAt),
      messageReports: openMessageReports, messageReportsOldestDays: ageDays(oldestMessage?.createdAt),
      accessRequests, accessRequestsOldestDays: ageDays(oldestAccess?.createdAt),
    },
    moderation: {
      avgPhotoResolutionHours: hours(resolvedPhoto), avgSeriesResolutionHours: hours(resolvedSeries), avgMessageResolutionHours: hours(resolvedMessage),
      handledLast30Days: resolvedPhoto.length + resolvedSeries.length + resolvedMessage.length,
      actionsLast7Days: Object.fromEntries(actionsByType.map((a) => [a.action, a._count._all])),
      banned, hiddenPhotos, suspendedSeries,
    },
    platform: {
      users, creators, liveSeries,
      newUsers7: newUsers7, newUsersTrend: trend(newUsers7, newUsers14),
      revenue7Cents: rev7._sum.amountCents ?? 0, revenueTrend: trend(rev7._sum.amountCents ?? 0, rev14._sum.amountCents ?? 0),
      purchases7: rev7._count._all,
      openings7, openingsTrend: trend(openings7, openings14),
    },
    daily: { newUsers: toPoints(dailyUsers), revenueCents: toPoints(dailyRevenue), openings: toPoints(dailyOpenings) },
  };
}
