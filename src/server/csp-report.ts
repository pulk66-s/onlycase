import { cspLogLine, CSP_REPORT_MAX_BYTES, CSP_REPORT_MAX_LINES, isKnownNoise, parseCspReports, type CspViolation } from "@/lib/csp-report";
import { AppError } from "./errors";
import { errorResponse } from "./http";
import { clientIp, rateLimit } from "./ratelimit";

/** Reports logged per address and window: enough to see a page's problems, too few to flood the log. */
export const CSP_REPORTS_PER_WINDOW = 60;
export const CSP_REPORT_WINDOW_MS = 600_000;

/** The body as text; null past `max` bytes (stops reading there); undefined if the client went away mid-body. */
async function readCapped(req: Request, max: number): Promise<string | null | undefined> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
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
  } catch {
    return undefined;
  }
  return Buffer.concat(chunks).toString("utf8");
}

const empty = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

/** The log lines of these violations: at most `CSP_REPORT_MAX_LINES`, then a count of the rest. */
export function cspLogLines(violations: CspViolation[]): string[] {
  const lines = violations.slice(0, CSP_REPORT_MAX_LINES).map(cspLogLine);
  if (violations.length > CSP_REPORT_MAX_LINES) lines.push(`[csp] ${violations.length - CSP_REPORT_MAX_LINES} more in the same batch`);
  return lines;
}

/**
 * POST /api/csp-report: Content Security Policy violation reports (`report-uri` and `report-to` formats, src/lib/csp.ts).
 * Logs one compact line per violation (src/lib/csp-report.ts), stores nothing. Not wrapped in `handle()`: browsers send
 * reports with whatever Origin they like (none, `null`), and nothing here changes any state.
 *
 * Order, so that noise costs no database work: body capped (413) and read (400 if the client goes away), parsed; nothing
 * to log (no violation, or only the known noise of the static shells) → 204 without touching the database; only then
 * the per-address rate limit (429, the database-backed limiter shared by every instance), and the log.
 */
export async function handleCspReport(req: Request): Promise<Response> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > CSP_REPORT_MAX_BYTES) return empty(413);
  const body = await readCapped(req, CSP_REPORT_MAX_BYTES);
  if (body === null) return empty(413);
  if (body === undefined) return empty(400);
  const violations = parseCspReports(body).filter((v) => !isKnownNoise(v));
  if (violations.length === 0) return empty(204);
  try {
    await rateLimit(`csp-report:${clientIp(req)}`, CSP_REPORTS_PER_WINDOW, CSP_REPORT_WINDOW_MS);
  } catch (e) {
    if (e instanceof AppError && e.code === "RATE_LIMITED") return empty(429);
    return errorResponse(e);
  }
  for (const line of cspLogLines(violations)) console.warn(line);
  return empty(204);
}
