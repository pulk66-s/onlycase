import type { MessageReportReason } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";
import { AppError } from "./errors";
import { rateLimit } from "./ratelimit";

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
  rateLimit(`msgreport:${me}`, 10, 3_600_000);

  try {
    await prisma.messageReport.create({ data: { reporterId: me, reportedUserId, conversationId: conv.id, messageId: input.messageId ?? null, bodySnapshot, reason: input.reason, details } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError("INVALID_INPUT", "You already reported this message.");
    throw e;
  }
  return { reported: true };
}

export async function blockUser(me: string, other: string) {
  if (me === other) throw new AppError("INVALID_INPUT", "You cannot block yourself.");
  await prisma.userBlock.upsert({ where: { blockerId_blockedId: { blockerId: me, blockedId: other } }, create: { blockerId: me, blockedId: other }, update: {} });
}

export async function unblockUser(me: string, other: string) {
  await prisma.userBlock.deleteMany({ where: { blockerId: me, blockedId: other } });
}

/** Open message reports, most serious reasons first then oldest first (for the moderation queue). */
export async function listMessageReports(status: "OPEN" | "ACTIONED" | "DISMISSED" = "OPEN") {
  const serious: ReadonlySet<MessageReportReason> = new Set(["THREAT", "MINOR"]);
  const rows = await prisma.messageReport.findMany({
    where: { status },
    orderBy: { createdAt: "asc" },
    take: 200,
    include: { reporter: { select: { username: true } }, reportedUser: { select: { id: true, username: true } } },
  });
  return rows
    .map((r) => ({
      id: r.id, reason: r.reason, details: r.details, status: r.status, createdAt: r.createdAt.toISOString(),
      reporter: r.reporter.username, reported: { id: r.reportedUser.id, username: r.reportedUser.username },
      conversationId: r.conversationId, messageId: r.messageId, message: r.bodySnapshot, serious: serious.has(r.reason),
    }))
    .sort((a, b) => Number(b.serious) - Number(a.serious));
}
