import type { BetaPointReason, FeatureRequestStatus } from "@/generated/prisma/client";
import { FEATURE_ACCEPTED_POINTS, FEATURE_SHIPPED_POINTS, FEEDBACK_POINTS, LEADERBOARD_SIZE } from "@/lib/beta-score";
import { parseQuestSource, parseTreeSource } from "@/lib/quests";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";

/*
 * Beta score, for the beta testers' contest. Points are a ledger (BetaPoint): one row per rewarded contribution, never more than
 * one per (reason, source), so re-rating a report or moving a request back and forth never counts it twice.
 */

const ACCEPTED: FeatureRequestStatus[] = ["ACCEPTED", "IN_PROGRESS", "TESTING", "SHIPPED"];

async function setPoints(tx: Tx, userId: string, reason: BetaPointReason, sourceId: string, points: number) {
  if (points <= 0) {
    await tx.betaPoint.deleteMany({ where: { reason, sourceId } });
    return;
  }
  await tx.betaPoint.upsert({
    where: { reason_sourceId: { reason, sourceId } },
    create: { userId, reason, sourceId, points },
    update: { points },
  });
}

/** Keeps a feature request's points in line with its status: accepted (any step after review), then shipped. */
export async function syncFeatureRequestPoints(tx: Tx, request: { id: string; userId: string; status: FeatureRequestStatus }) {
  await setPoints(tx, request.userId, "FEATURE_ACCEPTED", request.id, ACCEPTED.includes(request.status) ? FEATURE_ACCEPTED_POINTS : 0);
  await setPoints(tx, request.userId, "FEATURE_SHIPPED", request.id, request.status === "SHIPPED" ? FEATURE_SHIPPED_POINTS : 0);
}

/** A removed feature request (spam, duplicate) takes its points with it. */
export async function dropFeatureRequestPoints(tx: Tx, requestId: string) {
  await tx.betaPoint.deleteMany({ where: { reason: { in: ["FEATURE_ACCEPTED", "FEATURE_SHIPPED"] }, sourceId: requestId } });
}

/** Admin: rates a bug report or an idea (0 takes the points back). Rating it also marks it handled. */
export async function rateFeedback(adminId: string, id: string, points: number) {
  if (!FEEDBACK_POINTS.includes(points)) throw new AppError("INVALID_INPUT");
  await prisma.$transaction(async (tx) => {
    const f = await tx.feedback.findUnique({ where: { id }, select: { userId: true, status: true } });
    if (!f) throw new AppError("NOT_FOUND");
    await setPoints(tx, f.userId, "FEEDBACK", id, points);
    if (points > 0 && f.status === "OPEN") await tx.feedback.update({ where: { id }, data: { status: "RESOLVED", resolvedAt: new Date(), resolvedById: adminId } });
  });
}

/** Points given to each of these feedback rows (admin list, member's own reports). */
export async function feedbackPoints(ids: string[]) {
  const rows = await prisma.betaPoint.findMany({ where: { reason: "FEEDBACK", sourceId: { in: ids } }, select: { sourceId: true, points: true } });
  return new Map(rows.map((r) => [r.sourceId, r.points]));
}

/**
 * Every competing member's score, best first. Admins and suspended or deleted accounts don't compete. Ties share a rank;
 * among them, whoever got there first is listed first.
 */
export async function betaRanking() {
  const sums = await prisma.betaPoint.groupBy({
    by: ["userId"],
    where: { user: { deletedAt: null, bannedAt: null, role: { not: "ADMIN" } } },
    _sum: { points: true },
    _max: { createdAt: true },
  });
  const ranked = sums
    .map((s) => ({ userId: s.userId, points: s._sum.points ?? 0, reachedAt: s._max.createdAt?.getTime() ?? 0 }))
    .filter((s) => s.points > 0)
    .sort((a, b) => b.points - a.points || a.reachedAt - b.reachedAt);
  const rankAt = (i: number) => ranked.findIndex((s) => s.points === ranked[i].points) + 1;
  return {
    ranked,
    rankAt,
    participants: ranked.length,
    rankOf: (userId: string) => { const at = ranked.findIndex((s) => s.userId === userId); return at >= 0 ? rankAt(at) : null; },
  };
}

/** The leaderboard and where the viewer stands. */
export async function betaScoreboard(viewerId: string) {
  const { ranked, rankAt, participants, rankOf } = await betaRanking();
  const top = ranked.slice(0, LEADERBOARD_SIZE);
  const users = await prisma.user.findMany({ where: { id: { in: top.map((s) => s.userId) } }, select: { id: true, username: true } });
  const names = new Map(users.map((u) => [u.id, u.username]));
  const mine = await prisma.betaPoint.aggregate({ where: { userId: viewerId }, _sum: { points: true } });

  return {
    me: { points: mine._sum.points ?? 0, rank: rankOf(viewerId) },
    participants,
    leaderboard: top.map((s, i) => ({ rank: rankAt(i), username: names.get(s.userId) ?? "—", points: s.points, me: s.userId === viewerId })),
    history: await myPointHistory(viewerId),
  };
}

/** What earned the member their points, newest first, with what it was about. */
async function myPointHistory(userId: string) {
  const rows = await prisma.betaPoint.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100 });
  const feedbackIds = rows.filter((r) => r.reason === "FEEDBACK").map((r) => r.sourceId);
  const requestIds = rows.filter((r) => r.reason === "FEATURE_ACCEPTED" || r.reason === "FEATURE_SHIPPED").map((r) => r.sourceId);
  const [feedback, requests] = await Promise.all([
    prisma.feedback.findMany({ where: { id: { in: feedbackIds } }, select: { id: true, kind: true, message: true } }),
    prisma.featureRequest.findMany({ where: { id: { in: requestIds } }, select: { id: true, title: true } }),
  ]);
  const about = new Map<string, { kind: string; text: string }>([
    ...feedback.map((f) => [f.id, { kind: f.kind, text: f.message.length > 90 ? `${f.message.slice(0, 90)}…` : f.message }] as const),
    ...requests.map((r) => [r.id, { kind: "FEATURE", text: r.title }] as const),
  ]);
  // A quest claim names its quest by key (the page shows its title).
  const quest = (sourceId: string) => {
    const tree = parseTreeSource(sourceId);
    if (tree) return { kind: "QUEST", text: `tree:${tree}` };
    const q = parseQuestSource(sourceId);
    return q && { kind: "QUEST", text: `${q.period}:${q.key}` };
  };
  return rows.map((r) => ({
    id: r.id, reason: r.reason, points: r.points, at: r.createdAt.toISOString(),
    ...((r.reason === "QUEST" ? quest(r.sourceId) : about.get(r.sourceId)) ?? { kind: "OTHER", text: "" }),
  }));
}
