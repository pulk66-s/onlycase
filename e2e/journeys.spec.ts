import { expect, test, type Page } from "@playwright/test";
import { runData } from "./run";

/**
 * Critical member journeys, in the browser, against the production build. Data: e2e/seed.ts (fresh accounts every run).
 * Selectors are roles and labels, in English (the interface's keys); no fixed waits, only Playwright's auto-waiting.
 */

type Who = "buyer" | "decrafter" | "trader" | "partner";

/** Signs in through the API (the login form itself is covered by the sign-up journey), then opens the app. */
async function signIn(page: Page, who: Who) {
  const run = runData();
  const res = await page.request.post("/api/auth/login", { data: { email: run[who].email, password: run.password } });
  expect(res.ok(), `login of ${who}: ${res.status()}`).toBe(true);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Explore" })).toBeVisible();
}

/** A tab of the app's side menu. */
const tab = (page: Page, name: string) => page.getByRole("complementary").getByRole("navigation").getByRole("button", { name, exact: true });

/** From Explore, finds the e2e case with the search box and opens its page. */
async function openCase(page: Page) {
  const { caseName } = runData();
  await page.getByRole("searchbox", { name: "Search for a creator, a series or a case" }).fill(caseName);
  await page.getByRole("button", { name: `View ${caseName}` }).first().click();
  await expect(page.getByRole("main").getByRole("heading", { level: 1, name: caseName })).toBeVisible();
}

test("sign up from a beta invitation, log out, log back in", async ({ page }) => {
  // Closed beta (the `beta` flag's default): sign-up goes through an approved access request's invitation link. The seed
  // approved one as the moderator would; the link is the one the approval email carries.
  const { invite, password } = runData();
  await page.goto(`/?invite=${invite.token}`);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await expect(page.getByLabel("Email address")).toHaveValue(invite.email);
  await expect(page.getByLabel("Username")).toHaveValue(invite.username);
  await page.getByLabel("Password").fill(password);
  const create = page.getByRole("button", { name: "Create my account" });
  await expect(create).toBeDisabled(); // both consents are required
  await page.getByRole("checkbox", { name: "I certify that I am 18 or older." }).check();
  await page.getByRole("checkbox", { name: /I accept the terms of use/ }).check();
  await create.click();

  // Signed in right away (the invitation proved the address).
  const profile = page.getByRole("button", { name: `@${invite.username}`, exact: false });
  await expect(profile).toBeVisible();
  await profile.click();
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByText("You have been logged out.")).toBeVisible();

  await page.getByLabel("Email address").fill(invite.email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page.getByRole("button", { name: `@${invite.username}`, exact: false })).toBeVisible();
});

test("explore: the case is listed, its page shows the odds", async ({ page }) => {
  const { caseName, seriesTitle } = runData();
  await signIn(page, "buyer");
  const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: caseName }) }).last();
  await expect(card).toContainText(`${seriesTitle} · 6 photos`);
  await expect(card).toContainText("€1.99 per case");
  await openCase(page);

  const odds = page.locator("section").filter({ has: page.getByRole("heading", { name: "Your odds" }) });
  for (const rarity of ["Common", "Uncommon", "Rare", "Epic", "Legendary"]) {
    await expect(odds).toContainText(new RegExp(`${rarity}\\s*\\d+(\\.\\d+)?%`));
  }
  await expect(page.getByRole("button", { name: /^Open · €1\.99/ })).toBeEnabled();
});

test("buy ×1 (mock payment) after the withdrawal waiver: the drawn photo is shown, then in the collection", async ({ page }) => {
  await signIn(page, "buyer");
  await openCase(page);
  await page.getByRole("button", { name: /^Open · €1\.99/ }).click();

  // First paid opening: the immediate-delivery / waiver-of-withdrawal consent (Code de la consommation L.221-28 13°).
  const waiver = page.getByRole("alertdialog", { name: "Before your first opening" });
  const proceed = waiver.getByRole("button", { name: "Continue" });
  await expect(proceed).toBeDisabled();
  await waiver.getByRole("checkbox", { name: /I request immediate delivery/ }).check();
  await proceed.click();
  await expect(waiver).toBeHidden();

  const stage = page.getByRole("dialog");
  await stage.getByRole("button", { name: "Tap to open the pack" }).click();
  const card = stage.getByRole("button", { name: "View full size" });
  await expect(card).toBeVisible({ timeout: 30_000 });
  // The card shows the drawn photo itself, served from the private storage (a real, decoded image).
  const photo = card.getByRole("img", { name: /\S/ });
  const title = (await photo.getAttribute("alt"))!;
  expect(title).toBeTruthy();
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await stage.getByRole("button", { name: "Close" }).first().click();
  await expect(stage).toBeHidden();

  await tab(page, "Collection").click();
  await expect(page.getByRole("main").getByRole("button", { name: new RegExp(`^#\\d+ ${title}, `) })).toBeVisible();
  await expect(page.getByRole("main").getByRole("img", { name: "Progress: 1 photos of 6" })).toBeVisible();
});

test("decraft the spare copies: the éclats (shards) balance goes up", async ({ page }) => {
  const { decrafter } = runData();
  await signIn(page, "decrafter");
  await tab(page, "Collection").click();
  const panel = page.getByRole("complementary", { name: "Complete the collection" });
  const shards = panel.getByRole("progressbar", { name: "Shards" });
  await expect(shards).toHaveAttribute("aria-valuenow", "0");

  page.once("dialog", (d) => void d.accept()); // « Turn your 2 duplicates into 6 ✦ shards? »
  await panel.getByRole("button", { name: "Turn all into shards" }).click();
  // Two spare uncommon copies, 3 shards each; the member keeps one copy.
  await expect(shards).toHaveAttribute("aria-valuenow", String(decrafter.spares * 3));
  await expect(panel.getByRole("status")).toHaveText("+6 ✦ shards");
  await expect(panel.getByText("No duplicate to turn into shards.")).toBeVisible();
  await expect(page.getByRole("main").getByRole("button", { name: new RegExp(`^#\\d+ ${decrafter.photoTitle}, `) })).toBeVisible();
});

test("trade: a spare copy for a missing photo, accepted by the other member", async ({ page, browser }) => {
  // `trading` is on by default (src/lib/flags.ts) and the seed leaves every flag at its default.
  const { trader, partner } = runData();
  await signIn(page, "trader");
  await tab(page, "Trades").click();
  await page.getByRole("button", { name: "Start trading" }).click();
  await expect(page.getByRole("heading", { name: "Find a trade" })).toBeVisible();
  await expect(page.getByText(`@${partner.username}`, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Propose" }).click();
  await page.getByRole("button", { name: new RegExp(`#\\d+ ${partner.giveTitle}\\b`) }).click();
  await page.getByRole("button", { name: new RegExp(`^#\\d+ ${trader.giveTitle}\\b`) }).click();
  await page.getByRole("button", { name: "Send the offer · 1 ⇄ 1" }).click();
  await expect(page.getByRole("heading", { name: "Your offers" })).toBeVisible();
  await expect(page.getByText(`To @${partner.username}`, { exact: true })).toBeVisible();

  // The other member accepts, in their own browser session.
  const other = await browser.newContext();
  try {
    const partnerPage = await other.newPage();
    await signIn(partnerPage, "partner");
    await tab(partnerPage, "Trades").click();
    await expect(partnerPage.getByRole("heading", { name: "Offers for you" })).toBeVisible();
    await expect(partnerPage.getByText(`From @${trader.username}`, { exact: true })).toBeVisible();
    await partnerPage.getByRole("button", { name: "Accept" }).click();
    await expect(partnerPage.getByRole("heading", { name: "Offers for you" })).toBeHidden();
  } finally {
    await other.close();
  }

  // The trader now owns the photo they were missing.
  await page.reload();
  await tab(page, "Collection").click();
  await expect(page.getByRole("main").getByRole("button", { name: new RegExp(`^#\\d+ ${partner.giveTitle}, `) })).toBeVisible();
});

test("legal pages render (French text, which prevails, and English)", async ({ page }) => {
  await page.goto("/fr/legal/cgu");
  await expect(page.getByRole("heading", { level: 1, name: "Conditions générales d'utilisation" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
  await page.goto("/legal/cgu");
  await expect(page.getByRole("heading", { level: 1, name: "Terms of Use" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "2. Adults only" })).toBeVisible();
});
