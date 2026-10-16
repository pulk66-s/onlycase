import { prisma } from "./db";
import { AppError } from "./errors";

/**
 * Sliding-window rate limiter against brute force and spam, stored in the database so the limits are shared between
 * instances and survive restarts. A per-key advisory lock makes the count-then-insert atomic.
 */
export async function rateLimit(key: string, max: number, windowMs: number) {
  const since = new Date(Date.now() - windowMs);
  const allowed = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    const recent = await tx.rateLimitHit.count({ where: { key, at: { gt: since } } });
    if (recent >= max) return false;
    await tx.rateLimitHit.create({ data: { key } });
    return true;
  });
  if (!allowed) throw new AppError("RATE_LIMITED", "Too many attempts. Try again in a few minutes.");
  // Housekeeping: nothing is ever counted beyond a day, so older rows are dropped (on ~1% of calls).
  if (Math.random() < 0.01) await prisma.rateLimitHit.deleteMany({ where: { at: { lt: new Date(Date.now() - 86_400_000) } } }).catch(() => {});
}

/**
 * Address of the client, as seen by the reverse proxy in front of the app (nginx, one hop). The proxy appends the address it
 * received the connection from to X-Forwarded-For, so only the LAST entry can be trusted: everything before it was sent by the
 * client and can be anything (a forged first entry would otherwise give every request a fresh rate-limit key).
 */
export const clientIp = (req: Request) =>
  req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || req.headers.get("x-real-ip")?.trim() || "local";

/**
 * Openings of any kind (purchase, craft, subscription, streak reward, referral credits), per member: far above what anyone
 * opens by hand, low enough that a script can't empty every collection or hold the database locks in a loop.
 */
export const OPENINGS_PER_MINUTE = 30;
export const OPENINGS_PER_HOUR = 500;

export async function limitOpenings(userId: string) {
  await rateLimit(`opening-h:${userId}`, OPENINGS_PER_HOUR, 3_600_000);
  await rateLimit(`opening-m:${userId}`, OPENINGS_PER_MINUTE, 60_000);
}
