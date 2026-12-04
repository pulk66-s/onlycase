import {
  CLIENT_ERRORS_PATH,
  DEDUP_MEMORY,
  MAX_REPORTS_PER_PAGE,
  reduceFrames,
  reducePath,
  scrubMessage,
  type ClientErrorBody,
  type ClientErrorKind,
} from "./client-errors";

/**
 * The browser side of the error reports (flag `clientErrors`), installed by src/instrumentation-client.ts on every page:
 * window `error` events (uncaught errors, and what React and Next report through `reportError`: render errors reaching
 * the built-in global error boundary, recoverable hydration errors) and `unhandledrejection`.
 *
 * Costs nothing until an error happens: no request, no flag read. On an error, in order:
 * 1. sampling, decided once per page load (1 in `sampleRate`, NEXT_PUBLIC_CLIENT_ERRORS_SAMPLE at build time);
 * 2. reduction (src/lib/client-errors.ts): scrubbed message, the site's own frames, the path without query;
 * 3. per-tab dedup by fingerprint (sessionStorage, the last DEDUP_MEMORY), and at most MAX_REPORTS_PER_PAGE per page load;
 * 4. the flag, read once per page load from GET /api/flags (only then, and only once): off, nothing is sent;
 * 5. sent with navigator.sendBeacon (text/plain, no preflight), or a keepalive fetch where there is no beacon.
 */

export type ReporterDeps = {
  /** 1 in `sampleRate` page loads reports (1: every one). */
  sampleRate: number;
  random: () => number;
  /** sessionStorage, or null where it is unavailable (the in-memory set still dedups within the page). */
  storage: Pick<Storage, "getItem" | "setItem"> | null;
  /** The page's own host (`location.host`): only its frames are kept. */
  host: string;
  path: () => string;
  /** Whether the flag is on (read at most once per reporter). */
  flagOn: () => Promise<boolean>;
  send: (body: string) => void;
  maxPerPage?: number;
};

const STORAGE_KEY = "oc_client_errors";

/** A short stable hash (FNV-1a, 32 bits, hex) for the per-tab dedup; the server computes its own fingerprint. */
export function quickHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** What a thrown value says: `TypeError: x is undefined`, the string thrown, or its type. */
export function describe(value: unknown): { message: string; stack: string | undefined; name: string | undefined } {
  if (value instanceof Error) return { message: `${value.name}: ${value.message}`, stack: value.stack, name: value.name };
  if (typeof value === "string") return { message: value, stack: undefined, name: undefined };
  return { message: `Non-Error ${value === null ? "null" : typeof value} thrown`, stack: undefined, name: undefined };
}

/** Errors that say nothing or that are not ours: opaque cross-origin scripts, aborted requests, ResizeObserver's warning. */
export function isNoise(message: string, name: string | undefined): boolean {
  return name === "AbortError" || /^Script error\.?$/.test(message) || /ResizeObserver loop/.test(message);
}

/**
 * The error comes from scripts of other origins only: the event's file is on another host (`chrome-extension://…`,
 * a CDN), or the stack names URLs and none is on this host.
 */
export function isForeign(filename: string | undefined, stack: string | undefined, host: string): boolean {
  const hostOf = (url: string) => url.match(/^[a-z][a-z0-9+.-]*:\/\/([^/\s)]+)/i)?.[1];
  if (filename && hostOf(filename) !== undefined && hostOf(filename) !== host) return true;
  const hosts = [...(stack ?? "").matchAll(/\b[a-z][a-z0-9+.-]*:\/\/([^/\s)]+)/gi)].map((m) => m[1]);
  return hosts.length > 0 && !hosts.includes(host);
}

export function createReporter(deps: ReporterDeps) {
  const sampled = deps.sampleRate <= 1 || deps.random() < 1 / deps.sampleRate;
  const max = deps.maxPerPage ?? MAX_REPORTS_PER_PAGE;
  const seen = new Set<string>();
  let sent = 0;
  let flag: Promise<boolean> | null = null;

  const remembered = (): string[] => {
    try {
      const v = JSON.parse(deps.storage?.getItem(STORAGE_KEY) ?? "[]");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch { return []; }
  };
  const remember = (fp: string) => {
    seen.add(fp);
    try { deps.storage?.setItem(STORAGE_KEY, JSON.stringify([...remembered().filter((x) => x !== fp), fp].slice(-DEDUP_MEMORY))); } catch { /* full or blocked */ }
  };

  /** Returns the body it queued, or null when it dropped the error (for the tests). */
  function report(kind: ClientErrorKind, value: unknown, filename?: string): ClientErrorBody | null {
    if (!sampled || sent >= max) return null;
    const { message: raw, stack, name } = describe(value);
    if (isNoise(raw, name)) return null;
    // Raised by another origin's script only (an extension, a third-party script): not ours to report.
    if (isForeign(filename, stack, deps.host)) return null;
    const frames = reduceFrames(stack, (h) => h === deps.host);
    const message = scrubMessage(raw);
    if (!message) return null;
    const body: ClientErrorBody = { kind, message, frames, path: reducePath(deps.path()) };
    const fp = quickHash(`${kind}\n${message}\n${frames.slice(0, 3).join("\n")}`);
    if (seen.has(fp) || remembered().includes(fp)) return null;
    remember(fp);
    sent++;
    flag ??= deps.flagOn().catch(() => false);
    void flag.then((on) => { if (on) deps.send(JSON.stringify(body)); });
    return body;
  }

  return { report, get sampled() { return sampled; } };
}

/** The sample rate built in: NEXT_PUBLIC_CLIENT_ERRORS_SAMPLE (1 in N page loads), 1 when unset or invalid. */
export function sampleRateOf(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/** Wires the reporter to the window (src/instrumentation-client.ts). Never throws. */
export function installClientErrorReporting(win: Window = window) {
  const reporter = createReporter({
    sampleRate: sampleRateOf(process.env.NEXT_PUBLIC_CLIENT_ERRORS_SAMPLE),
    random: Math.random,
    storage: (() => { try { return win.sessionStorage; } catch { return null; } })(),
    host: win.location.host,
    path: () => win.location.pathname,
    flagOn: () => fetch("/api/flags", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((f) => f?.clientErrors === true),
    send: (body) => {
      try {
        if (win.navigator.sendBeacon?.(CLIENT_ERRORS_PATH, new Blob([body], { type: "text/plain;charset=UTF-8" }))) return;
      } catch { /* fall back to fetch */ }
      fetch(CLIENT_ERRORS_PATH, { method: "POST", body, keepalive: true, headers: { "Content-Type": "text/plain;charset=UTF-8" } }).catch(() => {});
    },
  });
  win.addEventListener("error", (e: ErrorEvent) => {
    try { reporter.report("error", e.error ?? e.message, e.filename); } catch { /* never break the page */ }
  });
  win.addEventListener("unhandledrejection", (e: PromiseRejectionEvent) => {
    try { reporter.report("rejection", e.reason); } catch { /* never break the page */ }
  });
  return reporter;
}
