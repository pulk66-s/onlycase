import type { PurchaseStatus } from "@/generated/prisma/client";
import { fxLevel, parseTiers } from "@/lib/rarity";
import { streakDay } from "@/lib/streak";
import {
  currentPeriod, levelOf, parseQuestSource, parisDayStart, QUEST_TREE, questsFor, questSourceId, TREE_TOTAL, treeSourceId,
  type Period, type QuestMetric, type QuestPeriod, type TreeMetric, type TreeQuest,
} from "@/lib/quests";
import { betaRanking } from "./beta-score";
import { prisma } from "./db";
import { SHARDS_PROVIDER } from "./draw";
import { AppError } from "./errors";
import { getFlags } from "./flags";

/*
 * Beta quests (see src/lib/quests.ts for the catalogue and the balance). Progress is read from what the member did during the
 * period; a claim adds a QUEST row to the beta score ledger, whose (reason, sourceId) is unique per member, period and quest.
 */

type Window = { gte: Date; lt: Date };
/** A crafted case is paid at once, then fulfilled when its draw is dealt. */
const CRAFTED: PurchaseStatus[] = ["PAID", "FULFILLED"];
const windowOf = (p: Period): Window => ({ gte: parisDayStart(p.firstDay), lt: p.endsAt });

/** The quest claims of a period: the keys already paid. */
async function claimedKeys(userId: string, p: Period) {
  const rows = await prisma.betaPoint.findMany({
    where: { userId, reason: "QUEST", sourceId: { startsWith: `${userId}:${p.key}:` } },
    select: { sourceId: true },
  });
  return new Set(rows.map((r) => parseQuestSource(r.sourceId)?.key).filter((k): k is string => !!k));
}

/** Draws of the third rarity of their collection or rarer ("Rare" with the default rarities). */
async function rarePulls(userId: string, w: Window) {
  const groups = await prisma.opening.groupBy({ by: ["caseId", "rarity"], where: { userId, createdAt: w }, _count: true });
  if (!groups.length) return 0;
  const cases = await prisma.case.findMany({ where: { id: { in: [...new Set(groups.map((g) => g.caseId))] } }, select: { id: true, series: { select: { rarities: true } } } });
  const tiers = new Map(cases.map((c) => [c.id, parseTiers(c.series.rarities).map((t) => t.key)]));
  return groups.reduce((n, g) => n + ((tiers.get(g.caseId)?.indexOf(g.rarity) ?? -1) >= 2 ? g._count : 0), 0);
}

async function creatorsOpened(userId: string, w: Window) {
  const groups = await prisma.opening.groupBy({ by: ["caseId"], where: { userId, createdAt: w } });
  if (!groups.length) return 0;
  const cases = await prisma.case.findMany({ where: { id: { in: groups.map((g) => g.caseId) } }, select: { series: { select: { creatorId: true } } } });
  return new Set(cases.map((c) => c.series.creatorId)).size;
}

/** Days of the week (Paris) with at least one daily quest claimed. */
async function activeDays(userId: string, p: Period) {
  const rows = await prisma.betaPoint.findMany({
    where: { userId, reason: "QUEST", sourceId: { startsWith: `${userId}:d` }, createdAt: { gte: parisDayStart(p.firstDay) } },
    select: { sourceId: true },
  });
  const days = new Set(rows.map((r) => parseQuestSource(r.sourceId)?.day).filter((d): d is number => d != null && d >= p.firstDay && d <= p.lastDay));
  return days.size;
}

/** How far the member got on one metric over the period. */
function measure(metric: Exclude<QuestMetric, "sweep">, userId: string, p: Period): Promise<number> {
  const w = windowOf(p);
  switch (metric) {
    case "visit": return Promise.resolve(1);
    case "openings": return prisma.opening.count({ where: { userId, createdAt: w } });
    case "newPhotos": return prisma.opening.count({ where: { userId, createdAt: w, isNew: true } });
    case "rarePulls": return rarePulls(userId, w);
    case "creators": return creatorsOpened(userId, w);
    case "checkIn": return prisma.creatorStreak.count({ where: { userId, lastDay: streakDay() } });
    case "streak5": return prisma.creatorStreak.count({ where: { userId, current: { gte: 5 }, lastDay: { gte: p.firstDay, lte: p.lastDay } } });
    case "decrafts": return prisma.shardTransaction.count({ where: { userId, reason: "DECRAFT", createdAt: w } });
    case "crafts": return prisma.purchase.count({ where: { userId, provider: SHARDS_PROVIDER, status: { in: CRAFTED }, createdAt: w } });
    case "messages": return prisma.message.count({ where: { senderId: userId, createdAt: w } });
    case "tradeOffers": return prisma.tradeOffer.count({ where: { senderId: userId, createdAt: w } });
    case "tradesDone": return prisma.tradeOffer.count({ where: { status: "ACCEPTED", closedAt: w, OR: [{ senderId: userId }, { recipientId: userId }] } });
    case "completions": return prisma.seriesCompletion.count({ where: { userId, completedAt: w } });
    case "feedback": return prisma.feedback.count({ where: { userId, createdAt: w } });
    case "featureRequests": return prisma.featureRequest.count({ where: { userId, createdAt: w } });
    case "activeDays": return activeDays(userId, p);
  }
}

export type QuestState = {
  key: string; period: QuestPeriod; metric: QuestMetric; title: string; icon: string; target: number; points: number;
  progress: number; done: boolean; claimed: boolean;
};

/** A period's quests with the member's progress on each. */
async function periodQuests(userId: string, period: QuestPeriod, now = new Date()) {
  const p = currentPeriod(period, now);
  const flags = await getFlags();
  const defs = questsFor(p, (f) => flags[f]);
  const claimed = await claimedKeys(userId, p);
  const progress = await Promise.all(defs.map((q) => (q.metric === "sweep" ? Promise.resolve(0) : measure(q.metric, userId, p))));
  const quests: QuestState[] = defs.map((q, i) => {
    const value = q.metric === "sweep" ? defs.filter((d) => d.metric !== "sweep" && claimed.has(d.key)).length : progress[i];
    return { key: q.key, period, metric: q.metric, title: q.title, icon: q.icon, target: q.target, points: q.points, progress: Math.min(value, q.target), done: value >= q.target, claimed: claimed.has(q.key) };
  });
  return { period: p, defs, quests };
}

/** Consecutive days (up to today, or yesterday while today's quests aren't claimed yet) with a daily quest claimed. */
async function questStreak(userId: string) {
  const rows = await prisma.betaPoint.findMany({
    where: { userId, reason: "QUEST", sourceId: { startsWith: `${userId}:d` } },
    select: { sourceId: true }, orderBy: { createdAt: "desc" }, take: 2000,
  });
  const days = new Set(rows.map((r) => parseQuestSource(r.sourceId)?.day));
  const today = streakDay();
  let day = days.has(today) ? today : today - 1;
  let run = 0;
  while (days.has(day)) { run++; day--; }
  return { days: run, today: days.has(today) };
}

/** The member's quests of the day and of the week, their beta level and rank: what the quests page and the points menu show. */
export async function questBoard(userId: string, now = new Date()) {
  const [daily, weekly, tree, ranking, mine, streak] = await Promise.all([
    periodQuests(userId, "daily", now),
    periodQuests(userId, "weekly", now),
    treeQuests(userId),
    betaRanking(),
    prisma.betaPoint.groupBy({ by: ["reason"], where: { userId }, _sum: { points: true } }),
    questStreak(userId),
  ]);
  const points = mine.reduce((s, r) => s + (r._sum.points ?? 0), 0);
  const fromQuests = mine.find((r) => r.reason === "QUEST")?._sum.points ?? 0;
  const all = [...daily.quests, ...weekly.quests, ...tree];
  return {
    points,
    fromQuests,
    level: levelOf(points),
    rank: ranking.rankOf(userId),
    participants: ranking.participants,
    streak,
    claimable: all.filter((q) => q.done && !q.claimed).length,
    daily: { endsAt: daily.period.endsAt.toISOString(), quests: daily.quests },
    weekly: { endsAt: weekly.period.endsAt.toISOString(), quests: weekly.quests },
    tree: { total: TREE_TOTAL, quests: tree },
  };
}

/**
 * Claims a finished quest: its points join the beta score. A quest of another period, not finished yet or already claimed pays
 * nothing (a second claim, from a double click or another tab, is a no-op).
 */
export async function claimQuest(userId: string, period: QuestPeriod, key: string) {
  const { period: p, quests } = await periodQuests(userId, period);
  const q = quests.find((x) => x.key === key);
  if (!q) throw new AppError("NOT_FOUND", "This quest is over: a new one has started.");
  if (!q.done) throw new AppError("QUEST_NOT_DONE", "This quest isn't finished yet.");
  return { points: await award(userId, p, q) };
}

/** Pays a quest once: the points it added (0 when it was already claimed). */
async function award(userId: string, p: Period, q: QuestState) {
  const { count } = await prisma.betaPoint.createMany({
    data: [{ userId, reason: "QUEST", sourceId: questSourceId(userId, p.key, q.key), points: q.points }],
    skipDuplicates: true,
  });
  return count ? q.points : 0;
}

/** Claims every finished quest of the day and the week at once, then the sweep bonus of a period whose quests are now all in. */
export async function claimAllQuests(userId: string) {
  let total = 0;
  for (const period of ["daily", "weekly"] as const) {
    const { period: p, quests } = await periodQuests(userId, period);
    const others = quests.filter((q) => q.metric !== "sweep");
    for (const q of others) if (q.done && !q.claimed) total += await award(userId, p, q);
    const sweep = quests.find((q) => q.metric === "sweep");
    if (sweep && !sweep.claimed && others.every((q) => q.done)) total += await award(userId, p, sweep);
  }
  // A claim in the tree can unlock the next quests, already done: go on until nothing is left to claim.
  for (;;) {
    const ready = (await treeQuests(userId)).filter((q) => q.done && !q.claimed);
    if (!ready.length) break;
    for (const q of ready) total += await awardTree(userId, q);
  }
  return { points: total };
}

/* Quest tree ---------------------------------------------------------------------------------------------------------------- */

/** The highest rarity the member ever pulled, as an effects level (0 = most common ... 4 = the rarest of its collection). */
async function bestRarity(userId: string) {
  const groups = await prisma.opening.groupBy({ by: ["caseId", "rarity"], where: { userId } });
  if (!groups.length) return 0;
  const cases = await prisma.case.findMany({ where: { id: { in: [...new Set(groups.map((g) => g.caseId))] } }, select: { id: true, series: { select: { rarities: true } } } });
  const tiers = new Map(cases.map((c) => [c.id, parseTiers(c.series.rarities).map((t) => t.key)]));
  return Math.max(0, ...groups.map((g) => {
    const keys = tiers.get(g.caseId) ?? [];
    const i = keys.indexOf(g.rarity);
    return i < 0 ? 0 : fxLevel(i, keys.length);
  }));
}

/** How far the member got on one tree metric, over their whole history. */
function measureAllTime(metric: Exclude<TreeMetric, "unlocked">, userId: string): Promise<number> {
  switch (metric) {
    case "openings": return prisma.opening.count({ where: { userId } });
    case "bestRarity": return bestRarity(userId);
    case "photos": return prisma.inventoryItem.count({ where: { userId, quantity: { gt: 0 } } });
    case "decrafts": return prisma.shardTransaction.count({ where: { userId, reason: "DECRAFT" } });
    case "crafts": return prisma.purchase.count({ where: { userId, provider: SHARDS_PROVIDER, status: { in: CRAFTED } } });
    case "messages": return prisma.message.count({ where: { senderId: userId, conversation: { userId } } });
    case "tradesDone": return prisma.tradeOffer.count({ where: { status: "ACCEPTED", OR: [{ senderId: userId }, { recipientId: userId }] } });
    case "completions": return prisma.seriesCompletion.count({ where: { userId } });
    case "feedback": return prisma.feedback.count({ where: { userId } });
    case "featureRequests": return prisma.featureRequest.count({ where: { userId } });
    case "bestStreak": return prisma.creatorStreak.aggregate({ where: { userId }, _max: { best: true } }).then((r) => r._max.best ?? 0);
    case "subscriptions": return prisma.subscription.count({ where: { userId, currentPeriodStart: { not: null } } });
    case "referrals": return prisma.referral.count({ where: { referrerId: userId } });
    case "ratedFeedback": return prisma.betaPoint.count({ where: { userId, reason: "FEEDBACK" } });
    case "acceptedFeatures": return prisma.betaPoint.count({ where: { userId, reason: "FEATURE_ACCEPTED" } });
  }
}

export type TreeQuestState = TreeQuest & { progress: number; unlocked: boolean; done: boolean; claimed: boolean };

/** The quest tree with the member's progress: a quest is unlocked once every quest it requires is claimed. */
async function treeQuests(userId: string): Promise<TreeQuestState[]> {
  const metrics = [...new Set(QUEST_TREE.map((q) => q.metric))].filter((m): m is Exclude<TreeMetric, "unlocked"> => m !== "unlocked");
  const [values, rows] = await Promise.all([
    Promise.all(metrics.map((m) => measureAllTime(m, userId))),
    prisma.betaPoint.findMany({ where: { userId, reason: "QUEST", sourceId: { startsWith: `${userId}:t:` } }, select: { sourceId: true } }),
  ]);
  const value = new Map(metrics.map((m, i) => [m, values[i]]));
  const claimed = new Set(rows.map((r) => r.sourceId.slice(`${userId}:t:`.length)));
  return QUEST_TREE.map((q) => {
    const unlocked = q.requires.every((k) => claimed.has(k));
    const v = q.metric === "unlocked" ? (unlocked ? 1 : 0) : value.get(q.metric) ?? 0;
    return { ...q, progress: Math.min(v, q.target), unlocked, done: unlocked && v >= q.target, claimed: claimed.has(q.key) };
  });
}

async function awardTree(userId: string, q: TreeQuestState) {
  const { count } = await prisma.betaPoint.createMany({
    data: [{ userId, reason: "QUEST", sourceId: treeSourceId(userId, q.key), points: q.points }],
    skipDuplicates: true,
  });
  return count ? q.points : 0;
}

/** Claims a quest of the tree: it must be unlocked (the quests it requires claimed) and done. A second claim is a no-op. */
export async function claimTreeQuest(userId: string, key: string) {
  const q = (await treeQuests(userId)).find((x) => x.key === key);
  if (!q) throw new AppError("NOT_FOUND");
  if (!q.unlocked) throw new AppError("QUEST_NOT_DONE", "Claim the quests it requires first.");
  if (!q.done) throw new AppError("QUEST_NOT_DONE", "This quest isn't finished yet.");
  return { points: await awardTree(userId, q) };
}
