import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { runData } from "./run";

/** Shared steps of the journeys (e2e/journeys.spec.ts, e2e/flags.spec.ts). */

export type Who = "buyer" | "decrafter" | "trader" | "partner" | "tipster" | "viewer" | "fighter" | "guardian";

/** Signs in through the API (the login form itself is covered by the sign-up journey), then opens the app. */
export async function signIn(page: Page, who: Who) {
  const run = runData();
  const res = await page.request.post("/api/auth/login", { data: { email: run[who].email, password: run.password } });
  expect(res.ok(), `login of ${who}: ${res.status()}`).toBe(true);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Explore" })).toBeVisible();
}

/** A tab of the app's side menu. */
export const tab = (page: Page, name: string) => page.getByRole("complementary").getByRole("navigation").getByRole("button", { name, exact: true });

/** From Explore, finds the e2e case with the search box and opens its page. */
export async function openCase(page: Page) {
  const { caseName } = runData();
  await page.getByRole("searchbox", { name: "Search for a creator, a series or a case" }).fill(caseName);
  await page.getByRole("button", { name: `View ${caseName}` }).first().click();
  await expect(page.getByRole("main").getByRole("heading", { level: 1, name: caseName })).toBeVisible();
}

/** WCAG 2.0 and 2.1, levels A and AA. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/**
 * Accessibility scan (axe-core) of the page as it stands, inside a journey (no navigation of its own). The full results are
 * attached to the test (`axe-<name>.json`) and a one-line summary per impact is logged. Only « critical » violations fail the
 * test (soft: the journey goes on); « serious » and lower are reported, not enforced, so a known issue (colour contrast,
 * left to a design decision) never blocks a deploy.
 */
export async function checkA11y(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  await test.info().attach(`axe-${name}.json`, { body: JSON.stringify(violations, null, 2), contentType: "application/json" });
  const byImpact = (impact: string) => violations.filter((v) => v.impact === impact);
  const line = (["critical", "serious", "moderate", "minor"] as const)
    .map((i) => `${i} ${byImpact(i).map((v) => `${v.id}×${v.nodes.length}`).join(",") || "0"}`).join(" | ");
  console.log(`[axe] ${name}: ${line}`);
  const critical = byImpact("critical").map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join("; ")})`);
  expect.soft(critical, `critical accessibility violations on ${name}`).toEqual([]);
}
