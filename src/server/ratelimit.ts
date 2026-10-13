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

export const clientIp = (req: Request) =>
  req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "local";
