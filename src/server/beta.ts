import type { AccessRequestStatus, FeedbackKind, FeedbackStatus } from "@/generated/prisma/client";
import { asLocale, type Locale } from "@/i18n/config";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";
import { appUrl, mails, sendMail } from "./mail";
import { log } from "./moderation";
import { newToken, sha256 } from "./session";

/**
 * Private beta. While the `beta` flag is on, nobody signs up freely: people ask for access (first name, last name, email),
 * a moderator approves or turns the request down, and an approved person receives a one-time link to create their account.
 * The same invitation also lets them create the account with Google, as long as the Google address is the invited one.
 */
export const INVITE_DAYS = 14;
export const MAX_NAME = 60;
const normalize = (e: string) => e.trim().toLowerCase();
const cleanName = (s: string) => s.trim().replace(/\s+/g, " ").slice(0, MAX_NAME);

/* ---------- Asking for access (public) ---------- */

/**
 * Records a request. The answer is the same whatever happens (already a member, already asked…), so the form can't be used
 * to find out who has an account. A turned-down person can ask again; their request goes back to the queue.
 */
export async function requestAccess(input: { firstName: string; lastName: string; email: string; locale?: Locale }) {
  const firstName = cleanName(input.firstName), lastName = cleanName(input.lastName), email = normalize(input.email);
  if (!firstName || !lastName) throw new AppError("INVALID_INPUT", "Enter your first and last name.");
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) return;
  const existing = await prisma.accessRequest.findUnique({ where: { email } });
  if (existing && existing.status !== "REJECTED") return;
  const data = { firstName, lastName, locale: input.locale ?? "en", status: "PENDING" as const, createdAt: new Date(), decidedAt: null, decidedById: null };
  await prisma.accessRequest.upsert({ where: { email }, create: { email, ...data }, update: data });
}

/* ---------- Moderation ---------- */

export const ACCESS_LIST_LIMIT = 100;

export async function listAccessRequests(status: AccessRequestStatus) {
  const rows = await prisma.accessRequest.findMany({
    where: { status },
    orderBy: status === "PENDING" ? { createdAt: "asc" } : { decidedAt: "desc" },
    take: ACCESS_LIST_LIMIT,
    include: { decidedBy: { select: { username: true } } },
  });
  const now = new Date();
  return rows.map((r) => ({
    id: r.id, firstName: r.firstName, lastName: r.lastName, email: r.email, status: r.status, createdAt: r.createdAt.toISOString(),
    decidedAt: r.decidedAt?.toISOString() ?? null, decidedBy: r.decidedBy?.username ?? null,
    // Approved requests: has the person created their account yet, or has the invitation expired?
    accountCreated: r.usedAt !== null,
    inviteExpired: r.status === "APPROVED" && !r.usedAt && (!r.inviteExpiresAt || r.inviteExpiresAt <= now),
  }));
}

/** Approves a request (or sends the invitation again) and emails a fresh one-time link. */
export async function approveAccess(adminId: string, requestId: string) {
  const token = newToken();
  const req = await prisma.$transaction(async (tx) => {
    const r = await tx.accessRequest.findUnique({ where: { id: requestId } });
    if (!r) throw new AppError("NOT_FOUND");
    if (r.usedAt) throw new AppError("INVALID_INPUT", "This person has already created their account.");
    const updated = await tx.accessRequest.update({
      where: { id: requestId },
      data: { status: "APPROVED", decidedAt: new Date(), decidedById: adminId, inviteTokenHash: sha256(token), inviteExpiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000) },
    });
    await log(tx, adminId, "APPROVE_ACCESS", "access", r.id, `${r.firstName} ${r.lastName} <${r.email}>`);
    return updated;
  });
  await sendMail(mails.accessApproved(req.email, req.firstName, `${appUrl()}/?invite=${token}`, asLocale(req.locale)));
}

/** Turns a request down; the person is told by email (politely, without a reason). */
export async function rejectAccess(adminId: string, requestId: string, note?: string | null) {
  const req = await prisma.$transaction(async (tx) => {
    const r = await tx.accessRequest.findUnique({ where: { id: requestId } });
    if (!r) throw new AppError("NOT_FOUND");
    if (r.usedAt) throw new AppError("INVALID_INPUT", "This person has already created their account.");
    const updated = await tx.accessRequest.update({
      where: { id: requestId },
      data: { status: "REJECTED", decidedAt: new Date(), decidedById: adminId, inviteTokenHash: null, inviteExpiresAt: null },
    });
    await log(tx, adminId, "REJECT_ACCESS", "access", r.id, `${r.firstName} ${r.lastName} <${r.email}>`, note);
    return updated;
  });
  await sendMail(mails.accessRejected(req.email, req.firstName, asLocale(req.locale)));
}

/* ---------- Invitations ---------- */

const validInvite = (token: string) => ({ inviteTokenHash: sha256(token), status: "APPROVED" as const, usedAt: null, inviteExpiresAt: { gt: new Date() } });

/** What the sign-up form shows for an invitation link: who it is for. Null when the link is invalid, used or expired. */
export async function invitation(token: string) {
  return prisma.accessRequest.findFirst({ where: validInvite(token), select: { email: true, firstName: true } });
}

/** Uses up an invitation for the account being created (in the same transaction). Returns the invited address. */
export async function claimInvitation(tx: Tx, token: string) {
  const r = await tx.accessRequest.findFirst({ where: validInvite(token) });
  if (!r) throw new AppError("INVALID_TOKEN", "This invitation is invalid, already used or expired.");
  const claimed = await tx.accessRequest.updateMany({ where: { id: r.id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count !== 1) throw new AppError("INVALID_TOKEN", "This invitation is invalid, already used or expired.");
  return { id: r.id, email: r.email };
}

/* ---------- Feedback ---------- */

export const MAX_FEEDBACK = 2000;
export const FEEDBACK_KINDS = ["BUG", "IDEA", "OTHER"] as const satisfies readonly FeedbackKind[];

export async function sendFeedback(userId: string, input: { kind: FeedbackKind; message: string; page?: string | null; userAgent?: string | null }) {
  const message = input.message.trim();
  if (!message) throw new AppError("INVALID_INPUT", "Describe the problem or the idea.");
  if (message.length > MAX_FEEDBACK) throw new AppError("INVALID_INPUT", "At most {max} characters.", { max: MAX_FEEDBACK });
  await prisma.feedback.create({
    data: { userId, kind: input.kind, message, page: input.page?.slice(0, 200) || null, userAgent: input.userAgent?.slice(0, 300) || null },
  });
}

export async function listFeedback(status: FeedbackStatus) {
  const rows = await prisma.feedback.findMany({
    where: { status },
    orderBy: { createdAt: status === "OPEN" ? "asc" : "desc" },
    take: 100,
    include: { user: { select: { username: true, email: true } }, resolvedBy: { select: { username: true } } },
  });
  return rows.map((f) => ({
    id: f.id, kind: f.kind, message: f.message, page: f.page, userAgent: f.userAgent, status: f.status,
    from: f.user.username, email: f.user.email, createdAt: f.createdAt.toISOString(),
    resolvedAt: f.resolvedAt?.toISOString() ?? null, resolvedBy: f.resolvedBy?.username ?? null,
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
