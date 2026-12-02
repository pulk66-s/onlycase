import { expect, type Page } from "@playwright/test";
import { runData } from "./run";

/** Shared steps of the journeys (e2e/journeys.spec.ts, e2e/flags.spec.ts). */

export type Who = "buyer" | "decrafter" | "trader" | "partner" | "tipster" | "viewer" | "fighter";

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
