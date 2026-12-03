/**
 * Browser error reports (flag `clientErrors`): what the page sends to `POST /api/client-errors` and how both ends reduce it
 * so that no personal data is ever sent, logged or stored. The browser reduces before sending (src/lib/client-error-report.ts),
 * the server reduces again whatever it receives (src/server/client-errors.ts): neither trusts the other.
 *
 * - message: one line, URLs → `<url>`, e-mail addresses → `<email>`, tokens and identifiers (16+ letters/digits/-/_ with a
 *   digit) → `<token>`, numbers of 4+ digits and decimals → `<n>`, cut at MESSAGE_MAX characters;
 * - frames: only `file:line:col` of the site's own `/_next/static/` chunks (never a query string, a function name, another
 *   origin or an extension's script), at most MAX_FRAMES;
 * - path: the page's path without query or fragment, token-like segments as `:id` (as the CSP reports do);
 * - browser: family and major version, from the User-Agent (server side);
 * - no user, no address, no input contents: at most whether a session cookie was valid (server side).
 */

export const CLIENT_ERRORS_PATH = "/api/client-errors";
/** Bigger bodies are refused unread (413): a report is a few hundred bytes. */
export const CLIENT_ERROR_MAX_BYTES = 8 * 1024;
export const MESSAGE_MAX = 200;
export const MAX_FRAMES = 8;
/** Reports a page load sends at most (after sampling and per-tab dedup). */
export const MAX_REPORTS_PER_PAGE = 5;
/** Fingerprints a tab remembers (sessionStorage) to send each distinct error once. */
export const DEDUP_MEMORY = 50;

export const CLIENT_ERROR_KINDS = ["error", "rejection"] as const;
export type ClientErrorKind = (typeof CLIENT_ERROR_KINDS)[number];

/** The JSON body of a report. */
export type ClientErrorBody = { kind: ClientErrorKind; message: string; frames: string[]; path: string };

/** At most `n` characters (code points, like Rust's `chars()`), then `…`. */
const clip = (s: string, n: number) => {
  const cps = [...s];
  return cps.length > n ? `${cps.slice(0, n).join("")}…` : s;
};

/** A message with nothing personal left in it (idempotent: scrubbing twice changes nothing). */
export function scrubMessage(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const s = [...raw].slice(0, 2000).join("")
    // Control characters; the line and paragraph separators are \s, folded below.
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()]*/gi, "<url>")
    .replace(/[^\s@<>"'()]+@[^\s@<>"'()]+\.[^\s@<>"'()]+/g, "<email>")
    .replace(/[A-Za-z0-9_\-+/=.]{16,}/g, (m) => (/\d/.test(m) ? "<token>" : m))
    // Numbers: every one of 4+ digits and every decimal (amounts, phone and card numbers, ids, timestamps); 1 to 3 digits
    // stay, so React's error codes (« Minified React error #418 ») still tell the errors apart.
    .replace(/\d+(?:[.,:]\d+)+|\d{4,}/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
  // At most MESSAGE_MAX characters, the ellipsis included (so the server's second pass keeps it as is).
  const cps = [...s];
  return cps.length > MESSAGE_MAX ? `${cps.slice(0, MESSAGE_MAX - 1).join("")}…` : s;
}

/** One reduced frame: `/_next/static/<path>.js:<line>:<col>`. */
export const FRAME_RE = /^\/_next\/static\/[A-Za-z0-9._~\-/%]{1,160}\.(?:m?js):\d{1,7}:\d{1,7}$/;

/**
 * The site's own frames of a stack (Chrome `at f (url:l:c)`, Firefox/Safari `f@url:l:c`): `isOwnHost(host)` says which
 * hosts are the site's. The query string of a frame's URL is dropped; anything not under `/_next/static/` is dropped.
 */
export function reduceFrames(stack: unknown, isOwnHost: (host: string) => boolean): string[] {
  if (typeof stack !== "string") return [];
  const out: string[] = [];
  const re = /(https?):\/\/([^/\s)]+)(\/[^\s?#):]*)(?:[?#][^\s):]*)?:(\d+):(\d+)/g;
  for (const m of stack.slice(0, 8000).matchAll(re)) {
    const [, , host, path, line, col] = m;
    const frame = `${path}:${line}:${col}`;
    if (isOwnHost(host) && FRAME_RE.test(frame)) out.push(frame);
    if (out.length >= MAX_FRAMES) break;
  }
  return out;
}

/** Frames received from a browser: only those of the reduced form, at most MAX_FRAMES. */
export const checkFrames = (frames: unknown): string[] =>
  Array.isArray(frames) ? frames.filter((f): f is string => typeof f === "string" && FRAME_RE.test(f)).slice(0, MAX_FRAMES) : [];

/**
 * A page path without query or fragment. A segment that looks like a token or an identifier (16+ characters of letters,
 * digits, `-` and `_`, with a digit) becomes `:id`. Same rule as the CSP reports' document path.
 */
export function reducePath(raw: unknown): string {
  if (typeof raw !== "string" || !raw.startsWith("/")) return "none";
  const bare = raw.split(/[?#]/)[0];
  const path = bare.split("/").map((seg) => (seg.length >= 16 && /^[A-Za-z0-9_-]+$/.test(seg) && /\d/.test(seg) ? ":id" : seg)).join("/");
  return clip(path.replace(/[^A-Za-z0-9._~:/@+%-]/g, ""), 120) || "/";
}

/** `Chrome 131`, `Firefox 133`, `Safari 18`, `Edge 131`, `Opera 115`, `Samsung 27`, or `other`. */
export function browserOf(ua: unknown): string {
  if (typeof ua !== "string") return "other";
  const rules: [RegExp, string][] = [
    [/\bEdg(?:e|A|iOS)?\/(\d+)/, "Edge"],
    [/\bOPR\/(\d+)/, "Opera"],
    [/\bSamsungBrowser\/(\d+)/, "Samsung"],
    [/\b(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
    [/\b(?:Chrome|CriOS|Chromium)\/(\d+)/, "Chrome"],
    [/\bVersion\/(\d+)[\d.]* (?:Mobile\/\S+ )?Safari\//, "Safari"],
  ];
  for (const [re, name] of rules) {
    const m = ua.match(re);
    if (m) return `${name} ${m[1].slice(0, 4)}`;
  }
  return "other";
}

/** The body a browser sent, reduced again; null when it isn't a report. */
export function parseClientError(text: string): ClientErrorBody | null {
  let json: unknown;
  try { json = JSON.parse(text); } catch { return null; }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const r = json as Record<string, unknown>;
  const message = scrubMessage(r.message);
  if (!message) return null;
  const kind: ClientErrorKind = r.kind === "rejection" ? "rejection" : "error";
  return { kind, message, frames: checkFrames(r.frames), path: reducePath(r.path) };
}

/** The compact journal line the monitor counts (deploy/monitor/onlycase-monitor.sh, check client_errors). */
export const clientErrorLogLine = (fp: string, count: number, e: Pick<ClientErrorBody, "path" | "message">) =>
  `[client-error] fp=${fp.slice(0, 8)} n=${count} path=${e.path} msg=${clip(e.message, 120)}`;

/** A line is logged when an error is new for the day (n=1) and again at 10, 100, 1000… of the same day. */
export const logsAt = (count: number) => count >= 1 && /^10*$/.test(String(count));
