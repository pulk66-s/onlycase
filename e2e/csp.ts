import { test as base, type Page } from "@playwright/test";

/**
 * Violations of the report-only CSP (src/lib/csp.ts) seen by the page, from the browser's `securitypolicyviolation`
 * events: "<directive> <blocked> on <path>". Chromium sends the reports themselves in batches up to a minute later,
 * often after a test's browser is gone, so the page's own events are what a test can read.
 */
export async function watchCsp(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.exposeBinding("__cspViolation", (_source, v: string) => { seen.push(v); });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      const report = (window as unknown as { __cspViolation: (v: string) => void }).__cspViolation;
      report(`${e.effectiveDirective} ${e.blockedURI || "?"} on ${location.pathname}${e.sample ? ` « ${e.sample.slice(0, 60)} »` : ""}`);
    });
  });
  return seen;
}

/** `test` whose page records CSP violations: at the end of each test they go to its annotations and the log. */
export const test = base.extend<{ cspViolations: string[] }>({
  cspViolations: [
    async ({ page }, use, info) => {
      const seen = await watchCsp(page);
      await use(seen);
      const distinct = [...new Set(seen)];
      for (const v of distinct) info.annotations.push({ type: "csp-violation", description: v });
      if (distinct.length) console.warn(`[csp] ${info.title}: ${seen.length} report-only violation(s)\n  ${distinct.join("\n  ")}`);
    },
    { auto: true },
  ],
});
export { expect } from "@playwright/test";
