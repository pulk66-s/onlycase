import type { EmailStatus, Prisma } from "@/generated/prisma/client";
import { RETENTION_DAYS } from "@/lib/retention";
import { prisma } from "./db";

/** How long a sent email stays in the log (also purged by the daily retention job). */
export const EMAIL_LOG_DAYS = RETENTION_DAYS.emailLog;
const PAGE = 100;

/** Records one send attempt. Never throws: a broken log must not stop an email (or its caller). */
export async function recordEmail(entry: { to: string; kind: string; subject: string; status: EmailStatus; error?: string }) {
  try {
    await prisma.emailLog.create({ data: { ...entry, to: entry.to.trim().toLowerCase(), subject: entry.subject.slice(0, 300), error: entry.error?.slice(0, 500) } });
  } catch (e) {
    console.error("[email log]", (e as Error).message);
  }
}

/**
 * The latest emails for the admin panel, newest first, filtered by recipient (address or username) and status.
 * Old rows are dropped on the way, so the log never outlives EMAIL_LOG_DAYS for long.
 */
export async function listEmailLog(filter: { q?: string; status?: EmailStatus; before?: string }) {
  await prisma.emailLog.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - EMAIL_LOG_DAYS * 86_400_000) } } });
  const q = filter.q?.trim().slice(0, 100) ?? "";
  let to: Prisma.EmailLogWhereInput = {};
  if (q) {
    const users = await prisma.user.findMany({ where: { username: { contains: q, mode: "insensitive" } }, select: { email: true }, take: 50 });
    to = { OR: [{ to: { contains: q.toLowerCase() } }, { to: { in: users.map((u) => u.email.toLowerCase()) } }] };
  }
  const before = filter.before ? new Date(filter.before) : null;
  const rows = await prisma.emailLog.findMany({
    where: { ...to, ...(filter.status ? { status: filter.status } : {}), ...(before && !isNaN(+before) ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: "desc" },
    take: PAGE + 1,
  });
  const page = rows.slice(0, PAGE);
  const owners = await prisma.user.findMany({ where: { email: { in: [...new Set(page.map((r) => r.to))], mode: "insensitive" } }, select: { email: true, username: true } });
  const usernames = new Map(owners.map((u) => [u.email.toLowerCase(), u.username]));
  const [sent, failed] = await Promise.all([
    prisma.emailLog.count({ where: { status: "SENT", createdAt: { gt: new Date(Date.now() - 7 * 86_400_000) } } }),
    prisma.emailLog.count({ where: { status: "FAILED", createdAt: { gt: new Date(Date.now() - 7 * 86_400_000) } } }),
  ]);
  return {
    emails: page.map((r) => ({ id: r.id, to: r.to, username: usernames.get(r.to) ?? null, kind: r.kind, subject: r.subject, status: r.status, error: r.error, createdAt: r.createdAt })),
    more: rows.length > PAGE,
    last7Days: { sent, failed },
  };
}
