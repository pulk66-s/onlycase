/**
 * Reading the violation reports browsers send to `/api/csp-report`, in both formats:
 * - `report-uri` (CSP level 2): one violation per request, `Content-Type: application/csp-report`,
 *   `{"csp-report": {"document-uri", "effective-directive" | "violated-directive", "blocked-uri", "disposition", …}}`;
 * - `report-to` (Reporting API): a batch, `Content-Type: application/reports+json`,
 *   `[{"type": "csp-violation", "url", "body": {"documentURL", "effectiveDirective", "blockedURL", "disposition", …}}]`.
 *
 * Each violation becomes one compact log line: directive, blocked origin, document path. Never a full URL (queries
 * carry sign-in, reset and media tokens), never the script sample, never anything else the browser sent.
 */

export const CSP_REPORT_PATH = "/api/csp-report";
/** The `Reporting-Endpoints` name that `report-to` refers to (next.config.ts sends the header). */
export const CSP_REPORT_GROUP = "csp-endpoint";

/** Bigger bodies are refused unread (413): a report is a few hundred bytes, a browser batch a few kilobytes. */
export const CSP_REPORT_MAX_BYTES = 16 * 1024;
/** Lines logged per request at most: the rest of a batch is counted, not logged. */
export const CSP_REPORT_MAX_LINES = 10;

export type CspViolation = { directive: string; blocked: string; path: string; disposition: string };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
/** Only the characters a directive, keyword, scheme, origin or path segment can hold: no spaces, quotes or controls. */
const clean = (s: string) => s.replace(/[^A-Za-z0-9._~:/@+%-]/g, "");

/**
 * The blocked resource, reduced to what says where it came from: a keyword as is (`inline`, `eval`, `wasm-eval`,
 * `trusted-types-sink`…), a scheme for `data:`/`blob:`/… URLs, the origin of an http(s) URL. Never its path or query.
 */
export function blockedSource(raw: unknown): string {
  if (typeof raw !== "string" || raw === "") return "none";
  if (/^[a-z-]+$/i.test(raw)) return clip(raw.toLowerCase(), 40);
  let url: URL;
  try { url = new URL(raw); } catch { return "invalid"; }
  if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "ws:" || url.protocol === "wss:") return clip(clean(url.origin), 100);
  return clip(clean(url.protocol), 20);
}

/** A path segment that may be a token: 16+ characters of anything, or dotted like a JWT (`xxx.yyy.zzz`). */
const tokenLike = (seg: string) => seg.length >= 16 || /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(seg);

/** The page's path, without query or fragment; a segment that may be a token (`tokenLike`) becomes `:id`. */
export function documentPath(raw: unknown): string {
  if (typeof raw !== "string" || raw === "") return "none";
  let url: URL;
  try { url = new URL(raw); } catch { return "invalid"; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return clip(clean(url.protocol), 20);
  const path = url.pathname.split("/").map((seg) => (tokenLike(seg) ? ":id" : seg)).join("/");
  return clip(clean(path), 120) || "/";
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/**
 * Inline scripts of prerendered static shells that the report-only policy refuses although nothing is wrong, recognised
 * by the start of the report's sample ('report-sample'; the sample itself is never logged):
 * - `react-shell`: React's boundary script, written without a nonce and with varying ids (no hash can allow it);
 * - `next-shell`: Next's Flight data and Turbopack bootstrap scripts of a shell that carries no nonce (the fully static
 *   404 page) or a stale one: a shell regenerated in the background is rendered with the nonce of the request that
 *   triggered the regeneration, then served to everyone else under their own nonce (see src/lib/csp.ts).
 * Known noise: answered without touching the database and not logged (src/server/csp-report.ts). An injected script
 * that starts exactly like one of these would go unseen: accepted, the policy only reports.
 */
export const KNOWN_SHELL_SCRIPT_STARTS = [
  { start: "$RB=[];$RV=function", name: "react-shell" },
  { start: "self.__next_f.push(", name: "next-shell" },
  { start: "(self.__next_f=self.__next_f||[]).push(", name: "next-shell" },
  { start: '(globalThis["TURBOPACK"] || (globalThis', name: "next-shell" },
];
// Browsers send the first 40 characters of a script as its sample: a longer start could never match.
if (KNOWN_SHELL_SCRIPT_STARTS.some((k) => k.start.length > 40)) throw new Error("KNOWN_SHELL_SCRIPT_STARTS: 40 characters at most");

/** A violation that is known noise of the static shells (`KNOWN_SHELL_SCRIPT_STARTS`). */
export const isKnownNoise = (v: CspViolation) => v.blocked.startsWith("inline:");

function violation(r: Record<string, unknown>, documentKey: string, directiveKeys: string[], blockedKey: string, sampleKey: string): CspViolation {
  const directive = directiveKeys.map((k) => str(r[k])).find((v) => v)?.split(" ")[0] ?? "unknown";
  let blocked = blockedSource(r[blockedKey]);
  const known = blocked === "inline" && KNOWN_SHELL_SCRIPT_STARTS.find((k) => str(r[sampleKey])?.startsWith(k.start));
  if (known) blocked = `inline:${known.name}`;
  return {
    directive: clip(clean(directive), 40) || "unknown",
    blocked,
    path: documentPath(r[documentKey]),
    disposition: str(r.disposition) === "enforce" ? "enforce" : "report",
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The CSP violations of a report body (either format). Anything else (other report types, malformed JSON): none. */
export function parseCspReports(body: string): CspViolation[] {
  let json: unknown;
  try { json = JSON.parse(body); } catch { return []; }
  if (isObject(json) && isObject(json["csp-report"])) {
    return [violation(json["csp-report"], "document-uri", ["effective-directive", "violated-directive"], "blocked-uri", "script-sample")];
  }
  if (Array.isArray(json)) {
    return json
      .filter((r): r is Record<string, unknown> => isObject(r) && r.type === "csp-violation" && isObject(r.body))
      .map((r) => violation(r.body as Record<string, unknown>, "documentURL", ["effectiveDirective"], "blockedURL", "sample"));
  }
  return [];
}

/** One log line per violation: `[csp] report script-src-elem blocked=inline path=/aide`. */
export const cspLogLine = (v: CspViolation) => `[csp] ${v.disposition} ${v.directive} blocked=${v.blocked} path=${v.path}`;
