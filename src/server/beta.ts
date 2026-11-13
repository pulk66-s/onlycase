import type { FeedbackKind, FeedbackStatus } from "@/generated/prisma/client";
import type { ApiCaller } from "./api-tokens";
import { prisma } from "./db";
import { feedbackPoints } from "./beta-score";
import { AppError } from "./errors";
import { appUrl } from "./mail";
import { notifyMyWorldFeedback } from "./my-world";
import { notifyReview } from "./review-alerts";

/* Beta feedback. The closed-beta access requests and invitations live in src/server/access-requests.ts. */

/* ---------- Feedback ---------- */

export const MAX_FEEDBACK = 2000;
export const FEEDBACK_KINDS = ["BUG", "IDEA", "OTHER"] as const satisfies readonly FeedbackKind[];

export async function sendFeedback(userId: string, input: { kind: FeedbackKind; message: string; page?: string | null; userAgent?: string | null }) {
  const message = input.message.trim();
  if (!message) throw new AppError("INVALID_INPUT", "Describe the problem or the idea.");
  if (message.length > MAX_FEEDBACK) throw new AppError("INVALID_INPUT", "At most {max} characters.", { max: MAX_FEEDBACK });
  const f = await prisma.feedback.create({
    data: { userId, kind: input.kind, message, page: input.page?.slice(0, 200) || null, userAgent: input.userAgent?.slice(0, 300) || null },
    include: { user: { select: { username: true } } },
  });
  void notifyReview({
    kind: "FEEDBACK_RECEIVED",
    section: "feedback",
    subject: (t) => (f.kind === "BUG" ? t("Bug report from @{user}", { user: f.user.username }) : f.kind === "IDEA" ? t("Idea from @{user}", { user: f.user.username }) : t("Feedback from @{user}", { user: f.user.username })),
    lines: (t) => [
      `« ${f.message} »`,
      "",
      f.page ? t("Page: {page}", { page: f.page }) : null,
      f.userAgent ? t("Browser: {ua}", { ua: f.userAgent }) : null,
    ],
  });
  void notifyMyWorldFeedback({ kind: f.kind, username: f.user.username, message: f.message });
}

/** Most rows per feedbackFeed call: a client that gets this many asks again from the last createdAt. */
export const FEED_PAGE = 200;

/**
 * For an outside tool (the owner's my_world dashboard turns each feedback into a task): every feedback created at or after
 * `since` (inclusive: the client dedupes on id), oldest first. The caller's `oc_pat_…` token needs the admin:read scope;
 * anything else gets the same answer as a route that does not exist.
 */
export async function feedbackFeed(caller: ApiCaller, since: Date) {
  if (!caller.scopes.includes("admin:read")) throw new AppError("NOT_FOUND");
  const rows = await prisma.feedback.findMany({
    where: { createdAt: { gte: since } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: FEED_PAGE,
    include: { user: { select: { username: true } } },
  });
  const url = `${appUrl()}/#admin=feedback`;
  return rows.map((f) => ({
    id: f.id, kind: f.kind, message: f.message, page: f.page, status: f.status, from: f.user.username, createdAt: f.createdAt.toISOString(), url,
  }));
}

export async function listFeedback(status: FeedbackStatus) {
  const rows = await prisma.feedback.findMany({
    where: { status },
    orderBy: { createdAt: status === "OPEN" ? "asc" : "desc" },
    take: 100,
    include: { user: { select: { username: true, email: true } }, resolvedBy: { select: { username: true } } },
  });
  const points = await feedbackPoints(rows.map((f) => f.id));
  return rows.map((f) => ({
    id: f.id, kind: f.kind, message: f.message, page: f.page, userAgent: f.userAgent, status: f.status,
    from: f.user.username, email: f.user.email, createdAt: f.createdAt.toISOString(),
    resolvedAt: f.resolvedAt?.toISOString() ?? null, resolvedBy: f.resolvedBy?.username ?? null, points: points.get(f.id) ?? 0,
  }));
}

/** The member's own reports, with whether they were handled and the points they earned. */
export async function listMyFeedback(userId: string) {
  const rows = await prisma.feedback.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100 });
  const points = await feedbackPoints(rows.map((f) => f.id));
  return rows.map((f) => ({
    id: f.id, kind: f.kind, message: f.message, status: f.status, createdAt: f.createdAt.toISOString(),
    resolvedAt: f.resolvedAt?.toISOString() ?? null, points: points.get(f.id) ?? 0,
  }));
}

/** Marks feedback as handled, or reopens it. */
export async function setFeedbackStatus(adminId: string, id: string, status: FeedbackStatus) {
  const done = await prisma.feedback.updateMany({
    where: { id },
    data: status === "RESOLVED" ? { status, resolvedAt: new Date(), resolvedById: adminId } : { status, resolvedAt: null, resolvedById: null },
  });
  if (done.count !== 1) throw new AppError("NOT_FOUND");
}

/** Badges of the admin panel. */
export async function betaCounts() {
  const [accessRequests, feedback] = await Promise.all([
    prisma.accessRequest.count({ where: { status: "PENDING" } }),
    prisma.feedback.count({ where: { status: "OPEN" } }),
  ]);
  return { accessRequests, feedback };
}
