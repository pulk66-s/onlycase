import { prisma } from "./db";
import { AppError } from "./errors";
import { countryOf } from "./geo";
import { rememberCountry } from "./jurisdiction";
import { clientIp } from "./ratelimit";

/**
 * Connection log (LCEN art. 6-II, décret 2021-1362): every sign-in attempt, successful or not, with the address it came from,
 * kept 1 year (RETENTION_DAYS.connectionLog) for legal requisitions and account security. Only admins read it, on a request
 * from the authorities. Never a password, a token or the address typed in: just the account it matched, if any.
 *
 * Attempts turned away before any credential is checked (rate-limited, malformed body, Google sign-in cancelled or with a bad
 * state) are not logged, so a flood of junk requests can't grow the table.
 */
export type ConnectionMethod = "password" | "google" | "register" | "token";
/** `country`: where the address is (src/server/geo.ts), not logged here but remembered on the account for the rules by country. */
export type Client = { ip: string; userAgent: string | null; country?: string | null };

export const MAX_USER_AGENT = 300;
/** API tokens are used by pollers: one row per token owner, address and outcome per hour is enough. */
export const TOKEN_LOG_EVERY_MS = 3_600_000;

export const clientOf = (req: Request): Client => {
  const ip = clientIp(req);
  return { ip, userAgent: req.headers.get("user-agent"), country: countryOf(req, ip) };
};

/** The error code of a failed attempt (the message is not kept). */
export const failureReason = (e: unknown) => (e instanceof AppError ? e.code : "ERROR");

type Entry = { method: ConnectionMethod; success: boolean; userId?: string | null; reason?: string | null };

/**
 * Records one attempt and gives its row id (null when it could not be written). Never throws: a broken log must not stop a sign-in.
 * A successful one also remembers the country it came from on the account (src/server/jurisdiction.ts).
 */
export async function recordConnection(client: Client, entry: Entry): Promise<string | null> {
  if (entry.success && entry.userId && client.country) await rememberCountry(entry.userId, client.country);
  try {
    const row = await prisma.connectionLog.create({
      data: {
        ip: client.ip.slice(0, 100),
        userAgent: client.userAgent?.slice(0, MAX_USER_AGENT) || null,
        method: entry.method,
        success: entry.success,
        userId: entry.userId ?? null,
        reason: entry.success ? null : (entry.reason ?? "ERROR").slice(0, 60),
      },
      select: { id: true },
    });
    return row.id;
  } catch (e) {
    console.error("[connection log]", (e as Error).message);
    return null;
  }
}

/** A failed password sign-in: the account whose address was typed in, if there is one (the address itself is not kept). */
export async function recordPasswordFailure(client: Client, email: string, e: unknown) {
  if (e instanceof AppError && e.code === "RATE_LIMITED") return;
  const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() }, select: { id: true } }).catch(() => null);
  await recordConnection(client, { method: "password", success: false, userId: user?.id, reason: failureReason(e) });
}

/** Same as recordConnection, unless the same account, address and outcome already has a row of this method within `everyMs`. */
export async function recordConnectionThrottled(client: Client, entry: Entry & { userId: string }, everyMs = TOKEN_LOG_EVERY_MS) {
  const recent = await prisma.connectionLog
    .findFirst({ where: { userId: entry.userId, ip: client.ip.slice(0, 100), method: entry.method, success: entry.success, createdAt: { gt: new Date(Date.now() - everyMs) } }, select: { id: true } })
    .catch(() => null);
  if (!recent) await recordConnection(client, entry);
}
