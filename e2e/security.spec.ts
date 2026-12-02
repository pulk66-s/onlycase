import { expect, test } from "./csp";
import { KNOWN_SHELL_SCRIPT_STARTS } from "../src/lib/csp-report";
import { signIn, tab } from "./helpers";

/**
 * Security headers (next.config.ts) and the strict report-only CSP (src/lib/csp.ts, sent by src/proxy.ts with a fresh
 * nonce on every page): present, and silent on the public pages, so that a report from production means something.
 */

/** The enforced policy, unchanged: the report-only one is measured next to it, never instead of it. */
const ENFORCED = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

test("pages and the API carry the security headers; pages also the report-only CSP with a fresh nonce", async ({ request }) => {
  const nonces = new Set<string>();
  for (const path of ["/", "/aide", "/fr/aide", "/demo", "/api/flags"]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    const h = res.headers();
    expect([path, h["content-security-policy"]]).toEqual([path, ENFORCED]);
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["reporting-endpoints"]).toBe('csp-endpoint="/api/csp-report"');
    expect(h["x-powered-by"]).toBeUndefined();
    const ro = h["content-security-policy-report-only"];
    if (path.startsWith("/api/")) {
      expect(ro).toBeUndefined();
      continue;
    }
    expect(ro).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'sha256-/);
    expect(ro).toContain("report-uri /api/csp-report; report-to csp-endpoint");
    nonces.add(ro.match(/'nonce-([^']+)'/)![1]);
  }
  expect(nonces.size).toBe(4);
});

test("the CSP report endpoint takes both formats", async ({ request }) => {
  const one = await request.post("/api/csp-report", {
    headers: { "content-type": "application/csp-report" },
    data: JSON.stringify({ "csp-report": { "document-uri": "https://onlycase.fr/e2e", "effective-directive": "img-src", "blocked-uri": "https://e2e.example/x.png" } }),
  });
  expect(one.status()).toBe(204);
  const batch = await request.post("/api/csp-report", {
    headers: { "content-type": "application/reports+json" },
    data: JSON.stringify([{ type: "csp-violation", body: { documentURL: "https://onlycase.fr/e2e", effectiveDirective: "img-src", blockedURL: "data" } }]),
  });
  expect(batch.status()).toBe(204);
});

test("the public pages and the app break no rule of the report-only CSP", async ({ page, cspViolations }) => {
  for (const path of ["/", "/aide", "/legal/cgu", "/creators", "/demo", "/demo/gacha", "/fr/aide", "/fr"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
  }
  // Signed in: the app on the home page, then a client-side navigation.
  await signIn(page, "viewer");
  await tab(page, "Collection").click();
  await page.waitForLoadState("networkidle");
  // Known and accepted: the static shells' scripts the report endpoint drops as noise (src/lib/csp-report.ts
  // KNOWN_SHELL_SCRIPT_STARTS: React's boundary script, Next's scripts under a missing or stale nonce).
  const noise = (v: string) => v.startsWith("script-src-elem inline ") && KNOWN_SHELL_SCRIPT_STARTS.some((k) => v.includes(`« ${k.start}`));
  expect(cspViolations.filter((v) => !noise(v))).toEqual([]);
});
