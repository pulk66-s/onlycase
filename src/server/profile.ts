import { fxLevel, parseTiers } from "@/lib/rarity";
import { prisma } from "./db";
import { AppError } from "./errors";
import { weeklySpendCents } from "./purchases";

/** Plafond de la limite hebdomadaire que l'utilisateur peut se fixer lui-même. */
export const MAX_WEEKLY_LIMIT_CENTS = 50_000;

export async function getProfile(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const [spentWeek, spentTotal, purchases, byRarity, items, shards, completions] = await Promise.all([
    weeklySpendCents(prisma, userId),
    prisma.purchase.aggregate({ where: { userId, status: { in: ["PAID", "FULFILLED"] } }, _sum: { amountCents: true } }),
    prisma.purchase.count({ where: { userId, status: "FULFILLED" } }),
    prisma.opening.groupBy({ by: ["caseId", "rarity"], where: { userId }, _count: { _all: true } }),
    prisma.inventoryItem.aggregate({ where: { userId }, _count: { _all: true }, _sum: { quantity: true } }),
    prisma.shardBalance.aggregate({ where: { userId }, _sum: { balance: true } }),
    prisma.seriesCompletion.count({ where: { userId } }),
  ]);
  // Les raretés sont propres à chaque collection : on les classe par niveau relatif (0 = la plus commune … 4 = la plus rare).
  const cases = await prisma.case.findMany({ where: { id: { in: [...new Set(byRarity.map((b) => b.caseId))] } }, select: { id: true, series: { select: { rarities: true } } } });
  const tiersByCase = new Map(cases.map((c) => [c.id, parseTiers(c.series.rarities)]));
  const countsByLevel = [0, 0, 0, 0, 0];
  let best: { label: string; color: string; level: number } | null = null;
  for (const b of byRarity) {
    const tiers = tiersByCase.get(b.caseId)!;
    const i = Math.max(0, tiers.findIndex((t) => t.key === b.rarity));
    const level = fxLevel(i, tiers.length);
    countsByLevel[level] += b._count._all;
    if (!best || level > best.level) best = { label: tiers[i].label, color: tiers[i].color, level };
  }
  const openings = countsByLevel.reduce((a, b) => a + b, 0);

  return {
    username: user.username,
    email: user.email,
    memberSince: user.createdAt,
    ageVerifiedAt: user.ageVerifiedAt,
    emailVerifiedAt: user.emailVerifiedAt,
    hasPassword: user.passwordHash !== null,
    googleLinked: user.googleId !== null,
    weeklySpendLimitCents: user.weeklySpendLimitCents,
    maxWeeklyLimitCents: MAX_WEEKLY_LIMIT_CENTS,
    weeklySpentCents: spentWeek,
    stats: {
      openings,
      purchases,
      totalSpentCents: spentTotal._sum.amountCents ?? 0,
      distinctPhotos: items._count._all,
      totalPhotos: items._sum.quantity ?? 0,
      shards: shards._sum.balance ?? 0,
      completedSeries: completions,
      bestRarity: best ? { label: best.label, color: best.color } : null,
      countsByLevel,
    },
  };
}

/**
 * Limite de dépense : on peut la baisser ou la fixer à tout moment, effet immédiat.
 * La relever n'est pas encore possible (il faudra un délai de réflexion avant qu'elle ne s'applique).
 */
export async function setWeeklyLimit(userId: string, cents: number | null) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { weeklySpendLimitCents: true } });
  const current = user.weeklySpendLimitCents;
  if (cents === null || cents > MAX_WEEKLY_LIMIT_CENTS) throw new AppError("INVALID_LIMIT", `La limite doit être comprise entre 0 et ${MAX_WEEKLY_LIMIT_CENTS / 100} €.`);
  if (current !== null && cents > current) {
    throw new AppError("INVALID_LIMIT", "Tu peux baisser ta limite immédiatement ; la relever n'est pas encore possible depuis l'application.");
  }
  await prisma.user.update({ where: { id: userId }, data: { weeklySpendLimitCents: cents } });
}

export async function getHistory(userId: string, limit = 50) {
  const rows = await prisma.opening.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { photo: { select: { number: true, title: true } }, purchase: { select: { quantity: true } }, case: { select: { series: { select: { rarities: true } } } } },
  });
  return rows.map((o) => ({
    id: o.id,
    at: o.createdAt,
    rarity: (() => { const t = parseTiers(o.case.series.rarities).find((x) => x.key === o.rarity); return { label: t?.label ?? o.rarity, color: t?.color ?? "#9aa5b1" }; })(),
    photo: { number: o.photo.number, title: o.photo.title },
    isNew: o.isNew,
    shardsGained: o.shardsGained,
    nonce: o.nonce,
    bundle: o.purchase.quantity,
  }));
}

/** Export des données personnelles (droit à la portabilité). */
export async function exportUserData(userId: string) {
  const [user, purchases, openings, inventory, shards] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, username: true, createdAt: true, ageVerifiedAt: true, weeklySpendLimitCents: true } }),
    prisma.purchase.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { id: true, quantity: true, amountCents: true, currency: true, status: true, createdAt: true, paidAt: true } }),
    prisma.opening.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { purchaseId: true, index: true, nonce: true, rarity: true, isNew: true, shardsGained: true, createdAt: true, photo: { select: { number: true, title: true } } } }),
    prisma.inventoryItem.findMany({ where: { userId }, select: { quantity: true, source: true, firstObtainedAt: true, photo: { select: { number: true, title: true, rarity: true } } } }),
    prisma.shardBalance.findMany({ where: { userId }, select: { balance: true, series: { select: { slug: true } } } }),
  ]);
  return { exportedAt: new Date().toISOString(), user, purchases, openings, inventory, shardBalances: shards };
}
