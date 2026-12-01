import type { MessageReportReason } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";
import { AppError } from "./errors";
import { addBan, CONDUCT_CLAUSE, noEffects, reportStatementTx, sendStatements } from "./dsa";
import { banUserTx, log } from "./moderation";
import { rateLimit } from "./ratelimit";
import { notifyReview } from "./review-alerts";

export const MESSAGE_REPORT_REASONS = ["HARASSMENT", "SEXUAL_SOLICITATION", "THREAT", "SPAM", "MINOR", "OTHER"] as const satisfies readonly MessageReportReason[];
export const MAX_REPORT_DETAILS = 500;

type Conv = { id: string; userId: string; creatorId: string; creator: { userId: string } };

/** The other side of a conversation, from `me`'s point of view. */
export const otherUserId = (c: Pick<Conv, "userId" | "creator">, me: string) => (c.userId === me ? c.creator.userId : c.userId);

/** True when either person blocked the other: nobody can send in the conversation. */
export async function isBlockedBetween(a: string, b: string) {
  return (await prisma.userBlock.count({ where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] } })) > 0;
}

/** Block state shown to `me`. "locked" does not say who blocked, so the blocked person is not told. */
export async function blockStateFor(me: string, other: string): Promise<"me" | "locked" | null> {
  const rows = await prisma.userBlock.findMany({ where: { OR: [{ blockerId: me, blockedId: other }, { blockerId: other, blockedId: me }] }, select: { blockerId: true } });
  if (rows.some((r) => r.blockerId === me)) return "me";
  return rows.length > 0 ? "locked" : null;
}

/** Ids of the messages of this conversation that `me` already reported (to disable their report button). */
export async function reportedMessageIds(me: string, conversationId: string) {
  const rows = await prisma.messageReport.findMany({ where: { reporterId: me, conversationId, messageId: { not: null } }, select: { messageId: true } });
  return new Set(rows.map((r) => r.messageId as string));
}

/**
 * Reports a message received from the other side, or the whole conversation when `messageId` is omitted.
 * Only a participant can report, and never their own messages.
 */
export async function reportMessage(
  me: string,
  conv: Conv,
  input: { messageId?: string | null; reason: MessageReportReason; details?: string | null },
) {
  if (!MESSAGE_REPORT_REASONS.includes(input.reason)) throw new AppError("INVALID_INPUT", "Pick a reason.");
  const details = input.details?.trim().slice(0, MAX_REPORT_DETAILS) || null;
  if (input.reason === "OTHER" && !details) throw new AppError("INVALID_INPUT", "Tell us what is wrong.");
  const reportedUserId = otherUserId(conv, me);

  let bodySnapshot: string | null = null;
  if (input.messageId) {
    const m = await prisma.message.findFirst({ where: { id: input.messageId, conversationId: conv.id }, select: { senderId: true, body: true } });
    if (!m) throw new AppError("NOT_FOUND");
    if (m.senderId === me) throw new AppError("INVALID_INPUT", "You cannot report your own message.");
    bodySnapshot = m.body;
  } else if (await prisma.messageReport.count({ where: { reporterId: me, conversationId: conv.id, messageId: null, status: "OPEN" } }) > 0) {
    throw new AppError("INVALID_INPUT", "You already reported this conversation.");
  }
  await rateLimit(`msgreport:${me}`, 10, 3_600_000);

  try {
    await prisma.messageReport.create({ data: { reporterId: me, reportedUserId, conversationId: conv.id, messageId: input.messageId ?? null, bodySnapshot, reason: input.reason, details } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError("INVALID_INPUT", "You already reported this message.");
    throw e;
  }
  const users = new Map((await prisma.user.findMany({ where: { id: { in: [me, reportedUserId] } }, select: { id: true, username: true } })).map((u) => [u.id, u.username]));
  const vars = { reporter: users.get(me) ?? "?", reported: users.get(reportedUserId) ?? "?" };
  const serious = SERIOUS.has(input.reason);
  void notifyReview({
    kind: "MESSAGE_REPORTED",
    section: "messages",
    subject: (t) => (serious ? t("Urgent message report against @{reported}", vars) : t("Message report against @{reported}", vars)),
    lines: (t) => [
      bodySnapshot !== null ? t("@{reporter} reported a message from @{reported}:", vars) : t("@{reporter} reported their conversation with @{reported}.", vars),
      bodySnapshot !== null ? `« ${bodySnapshot} »` : null,
      t("Reason: {reason}", { reason: t(MESSAGE_REASON_LABEL[input.reason]) }),
      details ? `« ${details} »` : null,
    ],
  });
  return { reported: true };
}

export async function blockUser(me: string, other: string) {
  if (me === other) throw new AppError("INVALID_INPUT", "You cannot block yourself.");
  await prisma.userBlock.upsert({ where: { blockerId_blockedId: { blockerId: me, blockedId: other } }, create: { blockerId: me, blockedId: other }, update: {} });
}

export async function unblockUser(me: string, other: string) {
  await prisma.userBlock.deleteMany({ where: { blockerId: me, blockedId: other } });
}

/* ---------- Moderation (admins only; the routes check the role) ---------- */

const MESSAGE_REASON_LABEL: Record<MessageReportReason, string> = {
  HARASSMENT: "Harassment or insults", SEXUAL_SOLICITATION: "Unwanted sexual content or requests", THREAT: "Threats",
  SPAM: "Spam or scam", MINOR: "Involves a minor", OTHER: "Something else",
};
const SERIOUS: ReadonlySet<MessageReportReason> = new Set(["THREAT", "MINOR"]);
const CONTEXT_MESSAGES = 5;

/** Queue of message reports. `open` = awaiting review (serious first, then oldest), `done` = already handled (latest first). */
export async function listMessageReports(view: "open" | "done" = "open") {
  const rows = await prisma.messageReport.findMany({
    where: { status: view === "open" ? "OPEN" : { not: "OPEN" } },
    orderBy: { createdAt: view === "open" ? "asc" : "desc" },
    take: 200,
    include: { reporter: { select: { username: true } }, reportedUser: { select: { id: true, username: true, bannedAt: true } } },
  });
  const open = await prisma.messageReport.groupBy({ by: ["reportedUserId"], where: { status: "OPEN", reportedUserId: { in: rows.map((r) => r.reportedUserId) } }, _count: { _all: true } });
  const openAgainst = new Map(open.map((o) => [o.reportedUserId, o._count._all]));
  const items = rows.map((r) => ({
    id: r.id, reason: r.reason, details: r.details, status: r.status, createdAt: r.createdAt.toISOString(),
    reporter: r.reporter.username, reported: { id: r.reportedUser.id, username: r.reportedUser.username, banned: r.reportedUser.bannedAt !== null },
    conversationId: r.conversationId, messageId: r.messageId, message: r.bodySnapshot, serious: SERIOUS.has(r.reason),
    /** How many reports about this person are still open (a pattern is worth more than one report). */
    openAgainstUser: openAgainst.get(r.reportedUserId) ?? 0,
  }));
  if (view === "open") items.sort((a, b) => Number(b.serious) - Number(a.serious));
  return items;
}

/**
 * The conversation behind a report, so a moderator can judge it: a few messages around the reported one,
 * or the latest ones for a conversation-level report. Private messages: each access is written to the journal.
 */
export async function getReportContext(adminId: string, reportId: string) {
  const r = await prisma.messageReport.findUnique({
    where: { id: reportId },
    include: { reporter: { select: { username: true } }, reportedUser: { select: { username: true } } },
  });
  if (!r) throw new AppError("NOT_FOUND");
  const target = r.messageId ? await prisma.message.findUnique({ where: { id: r.messageId }, select: { createdAt: true } }) : null;
  const at = (where: Prisma.MessageWhereInput, orderBy: "asc" | "desc", take: number) => prisma.message.findMany({ where: { conversationId: r.conversationId, ...where }, orderBy: { createdAt: orderBy }, take });
  const messages = target
    ? [...(await at({ createdAt: { lt: target.createdAt } }, "desc", CONTEXT_MESSAGES)).reverse(), ...(await at({ createdAt: { gte: target.createdAt } }, "asc", CONTEXT_MESSAGES + 1))]
    : (await at({}, "desc", 15)).reverse();
  await log(prisma, adminId, "VIEW_CONVERSATION", "conversation", r.conversationId, `${r.reporter.username} ↔ ${r.reportedUser.username}`);
  return {
    reporter: r.reporter.username, reported: r.reportedUser.username,
    messages: messages.map((m) => ({ id: m.id, from: m.senderId === r.reportedUserId ? ("reported" as const) : ("reporter" as const), body: m.body, createdAt: m.createdAt.toISOString(), flagged: m.id === r.messageId })),
  };
}

export type MessageDecision = "dismiss" | "resolve" | "ban_user";

/**
 * Settles a message report.
 *  - dismiss: nothing wrong;
 *  - resolve: justified and dealt with (no further action on the account);
 *  - ban_user: justified, the reported account is banned and every open report about it is settled.
 */
export async function decideOnMessageReport(adminId: string, reportId: string, decision: MessageDecision, rawNote?: string | null, facts?: string | null) {
  const r = await prisma.messageReport.findUnique({
    where: { id: reportId },
    include: { reporter: { select: { username: true } }, reportedUser: { select: { username: true } } },
  });
  if (!r) throw new AppError("NOT_FOUND");
  const label = `${r.reporter.username} → ${r.reportedUser.username}`;
  const statement = await prisma.$transaction(async (tx) => {
    const reasons = decision === "ban_user"
      ? (await tx.messageReport.findMany({ where: { reportedUserId: r.reportedUserId, status: "OPEN" }, select: { reason: true } })).map((x) => MESSAGE_REASON_LABEL[x.reason])
      : [];
    const settled = await tx.messageReport.updateMany({
      where: decision === "ban_user" ? { reportedUserId: r.reportedUserId, status: "OPEN" } : { id: reportId, status: "OPEN" },
      data: { status: decision === "dismiss" ? "DISMISSED" : "ACTIONED", resolvedById: adminId, resolvedAt: new Date() },
    });
    if (settled.count === 0) throw new AppError("NOT_FOUND", "This report was already handled.");
    if (decision === "dismiss") {
      await log(tx, adminId, "DISMISS_REPORTS", "conversation", r.conversationId, label, rawNote);
      return null;
    }
    await log(tx, adminId, "ACTION_MESSAGE_REPORT", "conversation", r.conversationId, label, rawNote);
    if (decision !== "ban_user") return null;
    const effects = addBan(noEffects(), await banUserTx(tx, adminId, r.reportedUserId, rawNote));
    return reportStatementTx(tx, adminId, {
      userId: r.reportedUserId, decision: "ACCOUNT_SUSPENDED", targetType: "user", targetId: r.reportedUserId, targetLabel: `@${r.reportedUser.username}`,
      reasons, clause: CONDUCT_CLAUSE, facts, effects,
    });
  });
  // Art. 17 DSA: the banned member gets the statement of reasons.
  await sendStatements([statement]);
}
