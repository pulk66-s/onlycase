import type { BroadcastAudience, Prisma } from "@/generated/prisma/client";
import { z } from "zod";
import { asLocale } from "@/i18n/config";
import { isStopping } from "@/lib/shutdown";
import { prisma } from "./db";
import { AppError } from "./errors";
import { mails, sendMail } from "./mail";
import { log } from "./moderation";
import { unsubscribeUrl } from "./newsletter-unsubscribe";

/**
 * Emails written by the super admin to the members: everyone, the creators, or a hand-picked list. Only reachable
 * addresses are mailed: verified, not banned, not deleted, and never the seeded demo accounts (@onlycase.local).
 * The broadcast and its recipients are recorded first, then the messages leave one by one after the response (see
 * `deliverBroadcast`). A delivery cut by a restart is picked up again by `resumeBroadcasts`, without sending any copy twice.
 */
export const MAX_SUBJECT = 200;
export const MAX_BODY = 20_000;
/** A weekly newsletter is rendered by us (src/server/newsletter-email.ts) and may be longer than a hand-written email. */
export const MAX_NEWSLETTER_BODY = 200_000;
export const MAX_SELECTED = 1_000;
/** A SENDING broadcast with no recipient row left (recorded before they existed) stops blocking a new one after this long. */
const STALE_MS = 3_600_000;
/** A copy claimed this long ago and still SENDING was cut by a crash mid-send: counted as failed, never resent. */
const CLAIM_STALE_MS = 5 * 60_000;
/** A SENDING broadcast that took no copy for this long has no delivery running: `resumeBroadcasts` picks it up. */
const RESUME_IDLE_MS = 60_000;
/** While a copy is being mailed its claim is refreshed this often, so a slow SMTP server never looks like an idle delivery. */
const HEARTBEAT_MS = 20_000;

/**
 * A broadcast blocks a new one while it is SENDING and still has recipient rows, however old (a large or resumed one can
 * take hours); one SENDING with no row left only for an hour (it is swept by `resumeBroadcasts`).
 */
const busyWhere = (): Prisma.BroadcastWhereInput => ({
  status: "SENDING",
  OR: [{ recipients: { some: {} } }, { createdAt: { gt: new Date(Date.now() - STALE_MS) } }],
});

const reachable: Prisma.UserWhereInput = {
  deletedAt: null, bannedAt: null, emailVerifiedAt: { not: null }, NOT: { email: { endsWith: "@onlycase.local" } },
};

/** A newsletter (`newsletter`) also leaves out the members who unsubscribed from it. */
const reachableFor = (newsletter: boolean): Prisma.UserWhereInput => (newsletter ? { ...reachable, newsletterOptOutAt: null } : reachable);

const audienceWhere = (audience: BroadcastAudience, userIds: string[], newsletter = false): Prisma.UserWhereInput =>
  audience === "ALL" ? reachableFor(newsletter)
  : audience === "CREATORS" ? { ...reachableFor(newsletter), creator: { is: { active: true } } }
  : { ...reachableFor(newsletter), id: { in: userIds } };

/** Request body of the send and test endpoints. */
export const broadcastBody = z.object({
  subject: z.string().max(MAX_SUBJECT),
  body: z.string().max(MAX_BODY),
  html: z.boolean().optional(),
  audience: z.enum(["ALL", "CREATORS", "SELECTED"]),
  userIds: z.array(z.string()).max(MAX_SELECTED).optional(),
});

export type BroadcastInput = { subject: string; body: string; html?: boolean; audience: BroadcastAudience; userIds?: string[] };
export type Recipient = { id: string; email: string; username: string; locale: string };

function clean(input: BroadcastInput, maxBody = MAX_BODY) {
  const subject = input.subject.trim();
  const body = input.body.trim();
  if (!subject) throw new AppError("INVALID_INPUT", "Write a subject.");
  if (!body) throw new AppError("INVALID_INPUT", "Write a message.");
  if (subject.length > MAX_SUBJECT || body.length > maxBody) throw new AppError("INVALID_INPUT", "This message is too long.");
  const userIds = [...new Set(input.userIds ?? [])];
  if (input.audience === "SELECTED" && userIds.length === 0) throw new AppError("INVALID_INPUT", "Select at least one member.");
  if (userIds.length > MAX_SELECTED) throw new AppError("INVALID_INPUT", "Too many members selected.");
  return { subject, body, html: input.html ?? false, audience: input.audience, userIds };
}

export const recipientsOf = (audience: BroadcastAudience, userIds: string[] = [], newsletter = false): Promise<Recipient[]> =>
  prisma.user.findMany({ where: audienceWhere(audience, userIds, newsletter), select: { id: true, email: true, username: true, locale: true }, orderBy: { createdAt: "asc" } });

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

/**
 * Records the broadcast and returns who it goes to; the caller then runs `deliverBroadcast` (after the response).
 * `newsletter`: sent from a weekly newsletter (src/server/newsletter.ts): the members who unsubscribed are left out and
 * each copy carries its unsubscribe link.
 */
export async function createBroadcast(adminId: string, input: BroadcastInput, opts: { newsletter?: boolean } = {}) {
  const newsletter = opts.newsletter ?? false;
  const msg = clean(input, newsletter ? MAX_NEWSLETTER_BODY : MAX_BODY);
  const busy = await prisma.broadcast.findFirst({ where: busyWhere(), select: { id: true } });
  if (busy) throw new AppError("BROADCAST_IN_PROGRESS", "Another email is still being sent. Wait until it's done.");
  const recipients = await recipientsOf(msg.audience, msg.userIds, newsletter);
  if (recipients.length === 0) throw new AppError("INVALID_INPUT", "No member can receive this email.");
  const broadcast = await prisma.$transaction(async (tx) => {
    const b = await tx.broadcast.create({ data: { adminId, subject: msg.subject, body: msg.body, html: msg.html, newsletter, audience: msg.audience, recipientCount: recipients.length } });
    await tx.broadcastRecipient.createMany({ data: recipients.map((r, position) => ({ broadcastId: b.id, userId: r.id, position })) });
    await log(tx, adminId, "SEND_BROADCAST", "broadcast", b.id, msg.subject, `${msg.audience.toLowerCase()}${msg.html ? " · html" : ""}${newsletter ? " · newsletter" : ""} · ${recipients.length}`);
    return b;
  });
  return { broadcast, recipients };
}

/** Sent and failed copies so far. */
async function progress(broadcastId: string) {
  const rows = await prisma.broadcastRecipient.groupBy({ by: ["status"], where: { broadcastId }, _count: true });
  const n = (status: string) => rows.find((r) => r.status === status)?._count ?? 0;
  return { sent: n("SENT"), failed: n("FAILED"), left: n("PENDING") + n("SENDING") };
}

/**
 * Sends the copies still pending, one at a time (gentle on the SMTP server), and keeps the counters up to date. Each
 * copy is claimed (PENDING → SENDING) before it is mailed, so two deliveries of the same broadcast never send one twice.
 * A newsletter's copy skips a member who unsubscribed since it was recorded (counted as failed, like an account removed).
 * Stops before the next copy once the server is stopping (`isStopping`); `resumeBroadcasts` finishes it after the
 * restart. A member no longer reachable when their turn comes (banned, deleted) is counted as failed and not mailed.
 * The last delivery to finish marks the broadcast SENT and drops its recipient rows.
 *
 * At most once, by design: a copy cut mid-send by a crash, or one that left but whose email-log write then threw, is
 * counted as FAILED and never resent. So `sentCount` can come out slightly low, never a member mailed twice.
 */
export async function deliverBroadcast(broadcastId: string, opts: { stopping?: () => boolean; heartbeatMs?: number } = {}) {
  const stopping = opts.stopping ?? isStopping;
  const b = await prisma.broadcast.findUnique({ where: { id: broadcastId }, select: { subject: true, body: true, html: true, newsletter: true } });
  if (!b) throw new AppError("NOT_FOUND");
  const msg = { subject: b.subject, body: b.body, html: b.html };
  await prisma.broadcastRecipient.updateMany({
    where: { broadcastId, status: "SENDING", claimedAt: { lt: new Date(Date.now() - CLAIM_STALE_MS) } },
    data: { status: "FAILED" },
  });
  // Only while still SENDING: a delivery that finished first may already have marked it SENT and dropped the rows.
  const flush = async () => {
    const { sent, failed } = await progress(broadcastId);
    await prisma.broadcast.updateMany({ where: { id: broadcastId, status: "SENDING" }, data: { sentCount: sent, failedCount: failed } });
  };
  let done = 0;
  while (!stopping()) {
    const next = await prisma.broadcastRecipient.findFirst({ where: { broadcastId, status: "PENDING" }, orderBy: { position: "asc" }, select: { userId: true } });
    if (!next) break;
    const key = { broadcastId, userId: next.userId };
    const claimed = await prisma.broadcastRecipient.updateMany({ where: { ...key, status: "PENDING" }, data: { status: "SENDING", claimedAt: new Date() } });
    if (claimed.count === 0) continue; // another delivery took it
    const r = await prisma.user.findFirst({ where: { ...reachableFor(b.newsletter), id: next.userId }, select: { email: true, username: true, locale: true } });
    let status: "SENT" | "FAILED" = "FAILED";
    if (r) {
      const heartbeat = setInterval(() => {
        prisma.broadcastRecipient.updateMany({ where: { ...key, status: "SENDING" }, data: { claimedAt: new Date() } }).catch(() => {});
      }, opts.heartbeatMs ?? HEARTBEAT_MS);
      try {
        await sendMail(mails.broadcast(r, msg, asLocale(r.locale), b.newsletter ? { unsubscribe: unsubscribeUrl(next.userId) } : {}));
        status = "SENT";
      } catch (e) {
        console.error(`[broadcast ${broadcastId}] ${r.email}:`, (e as Error).message);
      } finally {
        clearInterval(heartbeat);
      }
    }
    await prisma.broadcastRecipient.update({ where: { broadcastId_userId: key }, data: { status } });
    if (++done % 10 === 0) await flush();
  }
  const { sent, failed, left } = await progress(broadcastId);
  if (left > 0) {
    await flush();
    return { sent, failed, finished: false };
  }
  await prisma.$transaction(async (tx) => {
    const finished = await tx.broadcast.updateMany({
      where: { id: broadcastId, status: "SENDING" },
      data: { sentCount: sent, failedCount: failed, status: "SENT", finishedAt: new Date() },
    });
    if (finished.count === 1) await tx.broadcastRecipient.deleteMany({ where: { broadcastId } });
  });
  return { sent, failed, finished: true };
}

/**
 * A broadcast SENDING with no recipient row at all (recorded before the rows existed, or every recipient's account
 * removed since) has nothing left to deliver: it is closed as SENT, its counters read from the email log (copies of
 * kind BROADCAST between its creation and the next broadcast), never lowered. Returns how many were closed.
 */
async function closeStuckBroadcasts() {
  const stuck = await prisma.broadcast.findMany({ where: { status: "SENDING", recipients: { none: {} } }, orderBy: { createdAt: "asc" } });
  for (const b of stuck) {
    const next = await prisma.broadcast.findFirst({ where: { createdAt: { gt: b.createdAt } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
    const inWindow = { kind: "BROADCAST", createdAt: { gte: b.createdAt, ...(next ? { lt: next.createdAt } : {}) } };
    const [sent, failed] = await Promise.all([
      prisma.emailLog.count({ where: { ...inWindow, status: "SENT" } }),
      prisma.emailLog.count({ where: { ...inWindow, status: "FAILED" } }),
    ]);
    await prisma.broadcast.updateMany({
      where: { id: b.id, status: "SENDING" },
      data: { status: "SENT", finishedAt: new Date(), sentCount: Math.max(sent, b.sentCount), failedCount: Math.max(failed, b.failedCount) },
    });
    console.log(`[broadcast ${b.id}] nothing left to deliver: closed`);
  }
  return stuck.length;
}

/**
 * Background job: finishes the broadcasts a restart cut short. Picks those still SENDING that have recipient rows left
 * and that no delivery has touched for a minute (so it never races the delivery started by the send request; a copy
 * being mailed keeps its claim fresh). First closes the SENDING ones with no row left (`closeStuckBroadcasts`).
 */
export async function resumeBroadcasts(opts: { stopping?: () => boolean } = {}) {
  await closeStuckBroadcasts();
  const idle = new Date(Date.now() - RESUME_IDLE_MS);
  const cut = await prisma.broadcast.findMany({
    where: { status: "SENDING", createdAt: { lt: idle }, recipients: { some: {}, none: { claimedAt: { gte: idle } } } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  for (const { id } of cut) {
    console.log(`[broadcast ${id}] resuming the delivery`);
    await deliverBroadcast(id, opts);
  }
  return cut.length;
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
