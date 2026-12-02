import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end journeys (e2e/), against an already running production server: in CI the standalone build the `smoke` job
 * starts on 127.0.0.1:3000 (.github/workflows/deploy.yml); locally E2E_BASE_URL=http://127.0.0.1:<port>.
 * The global setup seeds the server's database first (e2e/seed.ts), so the environment must point at that same database.
 */
export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  // One browser, one test at a time: the journeys share one small database and one server.
  workers: 1,
  fullyParallel: false,
  // No retry: every run seeds fresh accounts, and a journey that only passes the second time is a bug to look at.
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  projects: [
    // Flags at their defaults, as a fresh install (and production) has them.
    { name: "journeys", testMatch: "journeys.spec.ts" },
    // Then the features behind a flag that is off by default, each switched on for its own test (e2e/flags.ts).
    { name: "flags", testMatch: "flags.spec.ts", dependencies: ["journeys"] },
    // Security headers and the report-only CSP (no account needed).
    { name: "security", testMatch: "security.spec.ts" },
  ],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000",
    // The interface's own language (its keys): selectors read the English labels.
    locale: "en-US",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
