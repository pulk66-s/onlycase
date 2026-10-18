import type { BroadcastAudience, Prisma } from "@/generated/prisma/client";
import { z } from "zod";
import { asLocale } from "@/i18n/config";
import { prisma } from "./db";
import { AppError } from "./errors";
import { mails, sendMail } from "./mail";
import { log } from "./moderation";

/**
 * Emails written by the super admin to the members: everyone, the creators, or a hand-picked list. Only reachable
 * addresses are mailed: verified, not banned, not deleted, and never the seeded demo accounts (@onlycase.local).
 * The broadcast is recorded first, then the messages leave one by one after the response (see `deliverBroadcast`).
 */
export const MAX_SUBJECT = 200;
export const MAX_BODY = 20_000;
export const MAX_SELECTED = 1_000;
/** A broadcast still "sending" after this long was cut short (server restart): it no longer blocks a new one. */
const STALE_MS = 3_600_000;

const reachable: Prisma.UserWhereInput = {
  deletedAt: null, bannedAt: null, emailVerifiedAt: { not: null }, NOT: { email: { endsWith: "@onlycase.local" } },
};

const audienceWhere = (audience: BroadcastAudience, userIds: string[]): Prisma.UserWhereInput =>
  audience === "ALL" ? reachable
  : audience === "CREATORS" ? { ...reachable, creator: { is: { active: true } } }
  : { ...reachable, id: { in: userIds } };

/** Request body of the send and test endpoints. */
export const broadcastBody = z.object({
  subject: z.string().max(MAX_SUBJECT),
  body: z.string().max(MAX_BODY),
  html: z.boolean().optional(),
  audience: z.enum(["ALL", "CREATORS", "SELECTED"]),
  userIds: z.array(z.string()).max(MAX_SELECTED).optional(),
});

export type BroadcastInput = { subject: string; body: string; html?: boolean; audience: BroadcastAudience; userIds?: string[] };
export type Recipient = { email: string; username: string; locale: string };

function clean(input: BroadcastInput) {
  const subject = input.subject.trim();
  const body = input.body.trim();
  if (!subject) throw new AppError("INVALID_INPUT", "Write a subject.");
  if (!body) throw new AppError("INVALID_INPUT", "Write a message.");
  if (subject.length > MAX_SUBJECT || body.length > MAX_BODY) throw new AppError("INVALID_INPUT", "This message is too long.");
  const userIds = [...new Set(input.userIds ?? [])];
  if (input.audience === "SELECTED" && userIds.length === 0) throw new AppError("INVALID_INPUT", "Select at least one member.");
  if (userIds.length > MAX_SELECTED) throw new AppError("INVALID_INPUT", "Too many members selected.");
  return { subject, body, html: input.html ?? false, audience: input.audience, userIds };
}

export const recipientsOf = (audience: BroadcastAudience, userIds: string[] = []): Promise<Recipient[]> =>
  prisma.user.findMany({ where: audienceWhere(audience, userIds), select: { email: true, username: true, locale: true }, orderBy: { createdAt: "asc" } });

/** How many members each audience reaches right now (shown before sending). */
export async function audienceCounts() {
  const [all, creators] = await Promise.all([
    prisma.user.count({ where: audienceWhere("ALL", []) }),
    prisma.user.count({ where: audienceWhere("CREATORS", []) }),
  ]);
  return { all, creators };
}

/** Members that can be picked for a SELECTED broadcast, by username or email. */
export async function searchRecipients(query: string) {
  const q = query.trim().slice(0, 60);
  return prisma.user.findMany({
    where: { ...reachable, ...(q ? { OR: [{ username: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] } : {}) },
    orderBy: q ? { username: "asc" } : { createdAt: "desc" },
    take: 30,
    select: { id: true, username: true, email: true, role: true },
  });
}

/** Sends the message to the super admin only, personalized as they would see it. Nothing is recorded. */
export async function sendBroadcastTest(admin: { email: string; username: string; locale: string }, input: BroadcastInput) {
  const msg = clean({ ...input, audience: "ALL" });
  await sendMail({ ...mails.broadcast(admin, msg, asLocale(admin.locale)), kind: "BROADCAST_TEST" });
}

/** Records the broadcast and returns who it goes to; the caller then runs `deliverBroadcast` (after the response). */
export async function createBroadcast(adminId: string, input: BroadcastInput) {
  const msg = clean(input);
  const busy = await prisma.broadcast.findFirst({ where: { status: "SENDING", createdAt: { gt: new Date(Date.now() - STALE_MS) } }, select: { id: true } });
  if (busy) throw new AppError("BROADCAST_IN_PROGRESS", "Another email is still being sent. Wait until it's done.");
  const recipients = await recipientsOf(msg.audience, msg.userIds);
  if (recipients.length === 0) throw new AppError("INVALID_INPUT", "No member can receive this email.");
  const broadcast = await prisma.$transaction(async (tx) => {
    const b = await tx.broadcast.create({ data: { adminId, subject: msg.subject, body: msg.body, html: msg.html, audience: msg.audience, recipientCount: recipients.length } });
    await log(tx, adminId, "SEND_BROADCAST", "broadcast", b.id, msg.subject, `${msg.audience.toLowerCase()}${msg.html ? " · html" : ""} · ${recipients.length}`);
    return b;
  });
  return { broadcast, recipients };
}

/** Sends one message per recipient (one at a time, gentle on the SMTP server) and keeps the counters up to date. */
export async function deliverBroadcast(broadcastId: string, msg: { subject: string; body: string; html?: boolean }, recipients: Recipient[]) {
  let sent = 0, failed = 0;
  const flush = () => prisma.broadcast.update({ where: { id: broadcastId }, data: { sentCount: sent, failedCount: failed } });
  for (const [i, r] of recipients.entries()) {
    try {
      await sendMail(mails.broadcast(r, msg, asLocale(r.locale)));
      sent++;
    } catch (e) {
      failed++;
      console.error(`[broadcast ${broadcastId}] ${r.email}:`, (e as Error).message);
    }
    if ((i + 1) % 10 === 0) await flush();
  }
  await prisma.broadcast.update({ where: { id: broadcastId }, data: { sentCount: sent, failedCount: failed, status: "SENT", finishedAt: new Date() } });
  return { sent, failed };
}

/**
 * Who a broadcast went to, and whether each copy left: read from the email log (kind BROADCAST) between the moment it
 * was recorded and the moment it finished, never past the next broadcast (only one is ever sending at a time).
 * Gone once the log rows are dropped (EMAIL_LOG_DAYS).
 */
export async function broadcastRecipients(broadcastId: string) {
  const b = await prisma.broadcast.findUnique({ where: { id: broadcastId }, select: { createdAt: true, finishedAt: true } });
  if (!b) throw new AppError("NOT_FOUND");
  const next = await prisma.broadcast.findFirst({ where: { createdAt: { gt: b.createdAt } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
  const end = Math.min(+(b.finishedAt ?? new Date()) + 1000, +(next?.createdAt ?? Infinity));
  const rows = await prisma.emailLog.findMany({
    where: { kind: "BROADCAST", createdAt: { gte: b.createdAt, lte: new Date(end) } },
    orderBy: { createdAt: "asc" },
    select: { id: true, to: true, status: true, error: true, createdAt: true },
  });
  const owners = await prisma.user.findMany({ where: { email: { in: [...new Set(rows.map((r) => r.to))], mode: "insensitive" } }, select: { email: true, username: true } });
  const usernames = new Map(owners.map((u) => [u.email.toLowerCase(), u.username]));
  return rows.map((r) => ({ ...r, username: usernames.get(r.to) ?? null }));
}

/** History for the admin panel, newest first. */
export async function listBroadcasts() {
  const rows = await prisma.broadcast.findMany({ orderBy: { createdAt: "desc" }, take: 50, include: { admin: { select: { username: true } } } });
  return rows.map((b) => ({
    id: b.id, subject: b.subject, body: b.body, html: b.html, audience: b.audience, status: b.status, recipientCount: b.recipientCount,
    sentCount: b.sentCount, failedCount: b.failedCount, createdAt: b.createdAt, finishedAt: b.finishedAt, by: b.admin?.username ?? null,
  }));
}
