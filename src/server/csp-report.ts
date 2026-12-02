import { cspLogLine, CSP_REPORT_MAX_BYTES, CSP_REPORT_MAX_LINES, parseCspReports } from "@/lib/csp-report";
import { AppError } from "./errors";
import { errorResponse } from "./http";
import { clientIp, rateLimit } from "./ratelimit";

/** Reports accepted per address and window: enough to see a page's problems, too few to flood the log. */
export const CSP_REPORTS_PER_WINDOW = 60;
export const CSP_REPORT_WINDOW_MS = 600_000;

/** The body as text, or null past `max` bytes (stops reading there). */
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

/**
 * POST /api/csp-report: Content Security Policy violation reports (`report-uri` and `report-to` formats, src/lib/csp.ts).
 * Logs one compact line per violation (src/lib/csp-report.ts), stores nothing. Not wrapped in `handle()`: browsers send
 * reports with whatever Origin they like (none, `null`), and nothing here changes any state. Body capped (413),
 * rate-limited per address (429, the database-backed limiter shared by every instance).
 */
export async function handleCspReport(req: Request): Promise<Response> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > CSP_REPORT_MAX_BYTES) return empty(413);
  try {
    await rateLimit(`csp-report:${clientIp(req)}`, CSP_REPORTS_PER_WINDOW, CSP_REPORT_WINDOW_MS);
  } catch (e) {
    if (e instanceof AppError && e.code === "RATE_LIMITED") return empty(429);
    return errorResponse(e);
  }
  const body = await readCapped(req, CSP_REPORT_MAX_BYTES);
  if (body === null) return empty(413);
  const violations = parseCspReports(body);
  for (const v of violations.slice(0, CSP_REPORT_MAX_LINES)) console.warn(cspLogLine(v));
  if (violations.length > CSP_REPORT_MAX_LINES) console.warn(`[csp] ${violations.length - CSP_REPORT_MAX_LINES} more in the same batch`);
  return empty(204);
}
