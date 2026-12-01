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
 * Rate-limit bucket of a client address: an IPv4 address as is, an IPv6 address cut to its /64 (one subscriber usually gets a
 * whole /64, so per-address keys would give a spammer billions of buckets). Used by the public DSA forms. `clientIp` itself
 * stays the full address: the connection log must keep it (LCEN), and the other limits keep their keys.
 */
export function ipBucket(ip: string) {
  const raw = ip.trim().replace(/%.*$/, "").replace(/^\[|\]$/g, "");
  const v4 = raw.match(/^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (v4) return v4[1];
  if (!raw.includes(":")) return raw;
  const halves = raw.toLowerCase().split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const groups = halves.length > 1 ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  return `${groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(":")}::/64`;
}

/** The Origin of a request matches the site (APP_URL, or the Host header when APP_URL is unset). Required, not only checked when present. */
export function isAppOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    const got = new URL(origin);
    if (process.env.APP_URL) return got.origin === new URL(process.env.APP_URL).origin;
    return got.host === req.headers.get("host");
  } catch {
    return false;
  }
}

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
