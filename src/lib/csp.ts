import { createHash, randomBytes } from "node:crypto";
import { CSP_REPORT_GROUP, CSP_REPORT_PATH } from "./csp-report";
import { themeBootScript } from "./theme";
import { uiBootScript } from "./ui-version";

/**
 * The strict Content Security Policy, sent as `Content-Security-Policy-Report-Only` next to the enforced one of
 * next.config.ts (which stays as it is: 'unsafe-inline' scripts). Nothing is blocked by it: browsers only report what it
 * would block to `/api/csp-report`, to measure what enforcing it would break.
 *
 * Scripts: no 'unsafe-inline'. An inline script runs only with
 * - the per-request nonce: src/proxy.ts puts it in the request's headers, where Next reads it and adds it to the scripts
 *   it renders for that request (the dynamic part of every page);
 * - or its hash, for the constant inline scripts of the prerendered static shells, which no nonce can reach (they are
 *   rendered at build time): our boot scripts (theme, interface version) and React's own timing script.
 * Script files: 'self'. Not 'strict-dynamic': it would ignore 'self', and the static shells' `<script src>` tags carry
 * no nonce either (every page is a partial prerender), so each page view would report a dozen false violations.
 *
 * Known limit, which rules out enforcing this policy as it is: a shell regenerated in the background (pages revalidate,
 * e.g. the language list's cacheLife of 60 s) is rendered with the nonce of the request that triggered the
 * regeneration, and that stale nonce stays in the shell's inline scripts served to everyone after, whose policy names
 * their own nonce. Reports of such scripts (Next's Flight data and Turbopack bootstrap) are recognised by their sample
 * and dropped as known noise (`KNOWN_SHELL_SCRIPT_STARTS`, src/lib/csp-report.ts).
 */

/** 128 random bits, base64: Next only reads nonces made of `[A-Za-z0-9+/_-]` (and `=` padding). */
export const newNonce = () => randomBytes(16).toString("base64");

const sha256 = (s: string) => `'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`;

/** The inline scripts of our own layouts, verbatim: app/[lang]/layout.tsx and app/global-not-found.tsx. */
export const bootScripts = () => [`${themeBootScript()};${uiBootScript()}`, themeBootScript()];

/**
 * Inline scripts React itself writes into a static shell without a nonce (react-dom-server, used by Next's
 * cacheComponents prerenders; a test checks they are still in Next's bundled react-dom).
 */
export const REACT_SHELL_SCRIPTS = ["requestAnimationFrame(function(){$RT=performance.now()});"];

let hashes: string[] | null = null;
export const inlineScriptHashes = () => (hashes ??= [...bootScripts(), ...REACT_SHELL_SCRIPTS].map(sha256));

export function reportOnlyPolicy(nonce: string, dev = process.env.NODE_ENV === "development") {
  return [
    "default-src 'self'",
    // 'report-sample': a report carries the script's first 40 characters, so /api/csp-report can tell React's known
    // shell scripts from anything else (the sample is never logged).
    `script-src 'self' 'nonce-${nonce}' ${inlineScriptHashes().join(" ")} 'report-sample'${dev ? " 'unsafe-eval'" : ""}`,
    // Inline event handlers (onclick="…"): React never writes them.
    "script-src-attr 'none'",
    // React writes style attributes and Next inline <style> tags: 'unsafe-inline' stays (see the enforce-mode notes).
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `report-uri ${CSP_REPORT_PATH}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ].join("; ");
}
