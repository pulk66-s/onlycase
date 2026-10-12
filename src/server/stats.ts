import { parseDrawConfig, PITY_DISABLED, type DrawConfig } from "@/lib/draw/config";
import { parseTiers } from "@/lib/rarity";
import { legendaryChance, simulate } from "@/lib/draw/engine";
import { prisma } from "./db";
import { AppError } from "./errors";
import { weeklySpendCents } from "./purchases";

const SIMULATION_DRAWS = 300_000;
const HISTOGRAM_BUCKET = 5;

/** Générateur pseudo-aléatoire déterministe : les taux affichés ne bougent pas d'un rechargement à l'autre. */
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const simCache = new Map<string, ReturnType<typeof summarizeSimulation>>();

function summarizeSimulation(cfg: DrawConfig) {
  const sim = simulate(cfg, SIMULATION_DRAWS, mulberry32(42));
  const gaps = sim.legendaryGaps;
  const hasLegendary = gaps.length > 0 && cfg.pity.hard < PITY_DISABLED;
  return {
    consolidatedRates: sim.counts.map((c) => c / sim.draws),
    meanDrawsPerLegendary: hasLegendary ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null,
    histogram: hasLegendary ? histogram(gaps, cfg.pity.hard, (g) => g) : [],
  };
}

/** Taux réels à long terme, pitié comprise (calculés par simulation, mis en cache par configuration). */
export function consolidated(cfg: DrawConfig) {
  const key = JSON.stringify(cfg);
  let s = simCache.get(key);
  if (!s) simCache.set(key, (s = summarizeSimulation(cfg)));
  return s;
}

/** Répartition « nombre d'ouvertures pour obtenir un légendaire », par tranches de 5, en proportions. */
function histogram<T>(items: T[], max: number, gapOf: (item: T) => number, weightOf: (item: T) => number = () => 1) {
  const buckets = new Array(Math.ceil(max / HISTOGRAM_BUCKET)).fill(0);
  let total = 0;
  for (const it of items) {
    const w = weightOf(it);
    buckets[Math.min(buckets.length - 1, Math.floor((gapOf(it) - 1) / HISTOGRAM_BUCKET))] += w;
    total += w;
  }
  return buckets.map((count, i) => ({
    from: i * HISTOGRAM_BUCKET + 1,
    to: Math.min(max, (i + 1) * HISTOGRAM_BUCKET),
    share: total ? count / total : 0,
  }));
}

/** Stats publiques d'une case : annoncé, consolidé, observé. Aucune donnée personnelle. */
export async function getCaseStats(caseSlug: string) {
  const kase = await prisma.case.findUnique({ where: { slug: caseSlug }, include: { series: { select: { rarities: true } } } });
  if (!kase) throw new AppError("NOT_FOUND");
  const cfg = parseDrawConfig(kase.drawConfig);
  const tiers = parseTiers(kase.series.rarities);

  const [byRarity, legendaryGaps, recentHighlights] = await Promise.all([
    prisma.opening.groupBy({ by: ["rarity"], where: { caseId: kase.id }, _count: { _all: true } }),
    prisma.opening.groupBy({
      by: ["pityLegendaryBefore"],
      where: { caseId: kase.id, rarity: tiers[tiers.length - 1].key },
      _count: { _all: true },
    }),
    prisma.opening.findMany({
      where: { caseId: kase.id, rarity: { in: tiers.slice(-2).map((t) => t.key) } },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: { rarity: true, createdAt: true, photo: { select: { number: true, title: true } } },
    }),
  ]);

  const counts = tiers.map((t) => byRarity.find((g) => g.rarity === t.key)?._count._all ?? 0);
  const total = counts.reduce((a, b) => a + b, 0);
  const sim = consolidated(cfg);
  const pityOn = cfg.pity.hard < PITY_DISABLED;
  const observedGaps = !pityOn ? [] : histogram(
    legendaryGaps,
    cfg.pity.hard,
    (g) => g.pityLegendaryBefore + 1,
    (g) => g._count._all,
  );

  return {
    case: { slug: kase.slug, name: kase.name },
    pity: cfg.pity,
    rarities: tiers.map((t, i) => ({
      key: t.key, label: t.label, color: t.color,
      baseRate: cfg.rates[i],
      consolidatedRate: sim.consolidatedRates[i],
      observedCount: counts[i],
      observedRate: total ? counts[i] / total : null,
    })),
    totalOpenings: total,
    legendary: {
      meanDraws: sim.meanDrawsPerLegendary,
      maxDraws: pityOn ? cfg.pity.hard : null,
      expectedHistogram: sim.histogram,
      observedHistogram: counts[tiers.length - 1] && pityOn ? observedGaps : null,
    },
    /** Fil anonyme des derniers tirages Épique / Légendaire. */
    recentHighlights,
  };
}

/** État personnel d'un utilisateur sur une case : pitié, prochaine chance de légendaire, dépenses. */
export async function getUserCaseState(userId: string, caseSlug: string) {
  const kase = await prisma.case.findUnique({ where: { slug: caseSlug } });
  if (!kase) throw new AppError("NOT_FOUND");
  const cfg = parseDrawConfig(kase.drawConfig);

  const [row, user, spent] = await Promise.all([
    prisma.pityState.findUnique({ where: { userId_caseId: { userId, caseId: kase.id } } }),
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { weeklySpendLimitCents: true } }),
    weeklySpendCents(prisma, userId),
  ]);
  const pity = { sinceLegendary: row?.sinceLegendary ?? 0, sinceRare: row?.sinceRare ?? 0 };

  return {
    pity,
    legendaryGuaranteedIn: cfg.pity.hard - pity.sinceLegendary,
    rareGuaranteedIn: cfg.pity.rareEvery - pity.sinceRare,
    nextLegendaryChance: legendaryChance(pity, cfg),
    softPityActive: pity.sinceLegendary + 1 > cfg.pity.softStart,
    weeklySpentCents: spent,
    weeklySpendLimitCents: user.weeklySpendLimitCents,
  };
}
