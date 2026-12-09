import { createHash } from "node:crypto";
import { browserOf, CLIENT_ERROR_MAX_BYTES, clientErrorLogLine, logsAt, parseClientError, type ClientErrorBody } from "@/lib/client-errors";
import { SESSION_COOKIE } from "./auth";
import { prisma } from "./db";
import { isEnabled } from "./flags";
import { limitIp, rateLimit } from "./ratelimit";
import { sha256 } from "./session";

/** Reports accepted per address, and per session, in a window: a page sends 5 at most, each error once per tab. */
export const CLIENT_ERRORS_PER_IP = 30;
export const CLIENT_ERRORS_PER_SESSION = 20;
export const CLIENT_ERROR_WINDOW_MS = 600_000;

/** The body as text, or null past `max` bytes (stops reading there: never buffered whole). */
async function readCapped(req: Request, max: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const empty = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

/** The session cookie's token, if any (no lookup), read like Next's cookies(): the last pair of the name, URI-decoded. */
function sessionToken(req: Request): string | null {
  let found: string | null = null;
  for (const pair of (req.headers.get("cookie") ?? "").split(/;\s*/)) {
    const i = pair.indexOf("=");
    if (i < 0 || pair.slice(0, i) !== SESSION_COOKIE) continue;
    try { found = decodeURIComponent(pair.slice(i + 1)); } catch { /* skipped, as Next does */ }
  }
  return found || null;
}

/** sha256 of kind, message and frames: the same error on any page or browser is one fingerprint (16 hex). */
export const fingerprintOf = (e: ClientErrorBody) => createHash("sha256").update(`${e.kind}\n${e.message}\n${e.frames.join("\n")}`).digest("hex").slice(0, 16);

/**
 * Records one report: one row per fingerprint and UTC day (INSERT … ON CONFLICT DO UPDATE: a storm only raises `count`).
 * Logs `[client-error] fp=… n=1 …` for an error new today, and again at n=10, 100, 1000… Returns the day's count.
 */
export async function recordClientError(e: ClientErrorBody, browser: string, signedIn: boolean, now = new Date()): Promise<number> {
  const fp = fingerprintOf(e);
  const day = now.toISOString().slice(0, 10);
  const [{ count }] = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "ClientError" ("fingerprint", "day", "kind", "message", "frames", "path", "browser", "count", "signedInCount", "firstSeen", "lastSeen")
    VALUES (${fp}, ${day}::date, ${e.kind}, ${e.message}, ${e.frames}::text[], ${e.path}, ${browser}, 1, ${signedIn ? 1 : 0}, ${now.toISOString()}::timestamp, ${now.toISOString()}::timestamp)
    ON CONFLICT ("fingerprint", "day") DO UPDATE SET
      "count" = "ClientError"."count" + 1,
      "signedInCount" = "ClientError"."signedInCount" + EXCLUDED."signedInCount",
      "lastSeen" = EXCLUDED."lastSeen"
    RETURNING "count"`;
  if (logsAt(count)) console.warn(clientErrorLogLine(fp, count, e));
  return count;
}

/**
 * POST /api/client-errors (flag `clientErrors`): one browser error report (src/lib/client-error-report.ts). In order:
 * - a declared body over CLIENT_ERROR_MAX_BYTES: 413, unread;
 * - flag off: 204, nothing read, counted or stored. Not 404: the browser only sends while the flag is on, so a report
 *   arriving now comes from a tab that read the flag just before it was switched off; a 404 would put a red line in its
 *   console (and fail the e2e checks that pages log no error) for a report that is simply not wanted any more;
 * - rate limits, per address (IPv6 per /64) and per session cookie (429, the database-backed limiter shared by every instance);
 * - the body read up to the cap (413 past it), reduced again (src/lib/client-errors.ts); not a report: 204, nothing stored;
 * - stored (upsert by fingerprint and day), 204.
 * Wrapped in `handle()`: the Origin check applies (a report comes from our own pages; a beacon carries their Origin).
 */
export async function handleClientError(req: Request): Promise<Response> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > CLIENT_ERROR_MAX_BYTES) return empty(413);
  if (!(await isEnabled("clientErrors"))) return empty(204);
  await rateLimit(`client-errors:${limitIp(req)}`, CLIENT_ERRORS_PER_IP, CLIENT_ERROR_WINDOW_MS);
  const token = sessionToken(req);
  const tokenHash = token ? sha256(token) : null;
  if (tokenHash) await rateLimit(`client-errors-s:${tokenHash.slice(0, 32)}`, CLIENT_ERRORS_PER_SESSION, CLIENT_ERROR_WINDOW_MS);
  const text = await readCapped(req, CLIENT_ERROR_MAX_BYTES);
  if (text === null) return empty(413);
  const report = parseClientError(text);
  if (!report) return empty(204);
  const signedIn = tokenHash ? (await prisma.session.count({ where: { tokenHash, expiresAt: { gt: new Date() } } })) > 0 : false;
  await recordClientError(report, browserOf(req.headers.get("user-agent")), signedIn);
  return empty(204);
}
