import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";
import { listMarketplace, listMyCollections } from "./creator";
import { SUBSCRIPTION_PROVIDER } from "./draw";

type Market = Awaited<ReturnType<typeof listMarketplace>>[number];

export type RecoReason =
  | { kind: "continue"; owned: number; total: number }
  | { kind: "creator"; displayName: string }
  | { kind: "trending" }
  | { kind: "new" };

/** What we know about a drop and about how this user relates to it. */
export type RecoCandidate = {
  market: Market;
  ageDays: number;
  /** Openings of this user in any drop of the same creator. */
  creatorOpenings: number;
  /** Members who paid to open this drop over the last 30 days (each counted once). */
  recentOpenings: number;
  /** Photos of the collection the user owns / the collection size. */
  owned: number;
  total: number;
};

export const RECO_PER_CREATOR = 2;
const NEW_DAYS = 14;

/** Score of a candidate and the strongest reason behind it (pure, so it can be unit-tested). */
export function scoreCandidate(c: RecoCandidate): { score: number; reason: RecoReason } | null {
  // Finished collections have nothing left to offer.
  if (c.total > 0 && c.owned >= c.total) return null;
  const parts: { score: number; reason: RecoReason }[] = [];
  if (c.owned > 0) parts.push({ score: 100 + 60 * (c.owned / Math.max(1, c.total)), reason: { kind: "continue", owned: c.owned, total: c.total } });
  if (c.creatorOpenings > 0) parts.push({ score: 25 * Math.log2(1 + c.creatorOpenings), reason: { kind: "creator", displayName: c.market.creator.displayName } });
  if (c.recentOpenings > 0) parts.push({ score: 10 * Math.log2(1 + c.recentOpenings), reason: { kind: "trending" } });
  if (c.ageDays < NEW_DAYS) parts.push({ score: 15 * (1 - c.ageDays / NEW_DAYS), reason: { kind: "new" } });
  if (parts.length === 0) return { score: 0, reason: { kind: "new" } };
  const total = parts.reduce((s, p) => s + p.score, 0);
  const top = parts.reduce((a, b) => (b.score > a.score ? b : a));
  return { score: total, reason: top.reason };
}

/** Best candidates first, at most RECO_PER_CREATOR per creator so one catalogue cannot take the whole shelf. */
export function pickRecommendations(cands: RecoCandidate[], limit: number) {
  const ranked = cands
    .map((c) => ({ c, s: scoreCandidate(c) }))
    .flatMap(({ c, s }) => (s ? [{ market: c.market, score: s.score, reason: s.reason, createdTie: c.ageDays }] : []))
    .sort((a, b) => b.score - a.score || a.createdTie - b.createdTie);
  const perCreator = new Map<string, number>();
  const out: { market: Market; reason: RecoReason }[] = [];
  for (const r of ranked) {
    const n = perCreator.get(r.market.creator.handle) ?? 0;
    if (n >= RECO_PER_CREATOR) continue;
    perCreator.set(r.market.creator.handle, n + 1);
    out.push({ market: r.market, reason: r.reason });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * What makes a drop trending: openings someone paid for (a purchase, or a paid subscription's credits). Free openings (shards,
 * free plans, streaks, referral credits) can be farmed with throwaway accounts, so they don't count.
 */
const PAID_OPENING = {
  OR: [{ amountCents: { gt: 0 } }, { provider: SUBSCRIPTION_PROVIDER, subscription: { priceCents: { gt: 0 } } }],
} satisfies Prisma.PurchaseWhereInput;

/** Drops suggested to a user: unfinished collections first, then creators they open from, then what is trending or new. */
export async function recommendCases(userId: string, limit = 6) {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [market, meta, myCreator, myOpenings, recentOpeningsByCase, collections] = await Promise.all([
    listMarketplace(),
    prisma.case.findMany({ where: { active: true, series: { status: "LIVE" } }, select: { slug: true, id: true, createdAt: true, series: { select: { creatorId: true } } } }),
    prisma.creator.findUnique({ where: { userId }, select: { handle: true } }),
    prisma.opening.groupBy({ by: ["caseId"], where: { userId }, _count: { _all: true } }),
    prisma.opening.groupBy({ by: ["caseId", "userId"], where: { createdAt: { gte: since }, purchase: PAID_OPENING } }),
    listMyCollections(userId),
  ]);
  const info = new Map(meta.map((m) => [m.slug, m]));
  const creatorOf = new Map(meta.map((m) => [m.id, m.series.creatorId]));
  const creatorOpenings = new Map<string, number>();
  for (const g of myOpenings) {
    const cr = creatorOf.get(g.caseId);
    if (cr) creatorOpenings.set(cr, (creatorOpenings.get(cr) ?? 0) + g._count._all);
  }
  const recent = new Map<string, number>();
  for (const g of recentOpeningsByCase) recent.set(g.caseId, (recent.get(g.caseId) ?? 0) + 1);
  const progress = new Map(collections.map((c) => [c.slug, c]));
  const now = Date.now();

  const cands: RecoCandidate[] = market.flatMap((m) => {
    const i = info.get(m.slug);
    if (!i || m.creator.handle === myCreator?.handle) return []; // a creator cannot buy their own drops
    const p = progress.get(m.series.slug);
    return [{
      market: m,
      ageDays: (now - i.createdAt.getTime()) / 86_400_000,
      creatorOpenings: creatorOpenings.get(i.series.creatorId) ?? 0,
      recentOpenings: recent.get(i.id) ?? 0,
      owned: p?.owned ?? 0,
      total: p?.total ?? m.series.photoCount,
    }];
  });
  return pickRecommendations(cands, limit).map((r) => ({ ...r.market, reason: r.reason }));
}
