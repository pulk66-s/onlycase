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
export const clientIp = (req: Request) => clientIpOf(req.headers);
export const clientIpOf = (h: Pick<Headers, "get">) =>
  h.get("x-forwarded-for")?.split(",").at(-1)?.trim() || h.get("x-real-ip")?.trim() || "local";

/**
 * Rate-limit bucket of an address: an IPv4 address as is, an IPv6 address cut to its /64 network (an ISP hands a whole /64, often
 * more, to every subscriber: one key per full IPv6 address would give a script 2^64 fresh keys). An IPv4-mapped IPv6 address
 * counts as its IPv4 address. Anything else (the "local" fallback, a malformed header) is kept as it is. The connection log keeps
 * the full address (clientIp); only rate-limit keys use the bucket.
 */
export function ipBucket(ip: string): string {
  if (!ip.includes(":")) return ip;
  const groups = ipv6Groups(ip.split("%")[0].toLowerCase());
  if (!groups) return ip;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

/** The 8 groups of an IPv6 address (with "::" and a dotted IPv4 tail), or null when it isn't one. */
function ipv6Groups(s: string): number[] | null {
  let tail: number[] = [];
  const v4 = s.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const bytes = v4.slice(2).map(Number);
    if (bytes.some((b) => b > 255)) return null;
    tail = [(bytes[0] << 8) | bytes[1], (bytes[2] << 8) | bytes[3]];
    s = v4[1].endsWith("::") ? v4[1] : v4[1].slice(0, -1);
  }
  const parse = (part: string) => (part === "" ? [] : part.split(":").map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)));
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = parse(halves[0]), rest = halves.length === 2 ? parse(halves[1]) : [];
  if ([...head, ...rest].some(Number.isNaN)) return null;
  const known = head.length + rest.length + tail.length;
  if (halves.length === 1 ? known !== 8 : known > 7) return null;
  return [...head, ...Array<number>(8 - known).fill(0), ...rest, ...tail];
}

/** The address part of an IP rate-limit key: the client's address bucket (see ipBucket). */
export const limitIp = (req: Request) => ipBucket(clientIp(req));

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
