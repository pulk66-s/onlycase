import { expect, test, type Page } from "@playwright/test";
import { deriveMediaKey, MEDIA_URL_BUCKET_S, mediaSignature, mediaUrlExpiry } from "../src/lib/media-signature";
import { CLIENT_ERRORS_PATH } from "../src/lib/client-errors";
import { base32Decode, hotp, timeStep, totp } from "../src/lib/totp";
import { clientErrorRows, enableFlag, resetFlags, waitForFlags } from "./flags";
import { checkA11y, signIn, tab } from "./helpers";
import { E2E_FLAGS, runData, type E2EFlag } from "./run";

/**
 * Features behind a flag that is off by default, each switched on for its own journey in the test database only (e2e/flags.ts)
 * and switched back off right after, so Hugo can turn them on in production knowing they work end to end. This project runs
 * after the default-flag journeys (playwright.config.ts), which therefore always see a fresh install's switches.
 */
test.describe.configure({ mode: "serial" });

/** Switches `key` on and waits until the server serves it everywhere; the afterEach puts it back. */
async function withFlag(page: Page, key: E2EFlag) {
  await enableFlag(key);
  await waitForFlags(page.request, { [key]: true });
}

test.afterEach(async () => {
  await resetFlags();
});

test.afterAll(async ({ playwright }, testInfo) => {
  // Leave the server on the defaults (all of them are off by default), whatever runs next.
  const request = await playwright.request.newContext({ baseURL: testInfo.project.use.baseURL });
  try {
    await waitForFlags(request, Object.fromEntries(E2E_FLAGS.map((k) => [k, false])));
  } finally {
    await request.dispose();
  }
});

test("onboardingTips: the welcome card, then the Explore tip, remembered on the account", async ({ page }) => {
  const { tipster } = runData();
  await withFlag(page, "onboardingTips");
  await signIn(page, "tipster");

  const welcome = page.getByRole("status", { name: `Welcome ${tipster.username}!` });
  await expect(welcome).toBeVisible();
  await expect(welcome).toContainText("No tutorial: a short tip will show the first time you open each screen.");
  // Each click stores the tip on the account (PUT /api/me/tips): wait for it, or the reload below may cancel it.
  const tipsStored = () => page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === "/api/me/tips" && r.ok());
  let stored = tipsStored();
  await welcome.getByRole("button", { name: "OK" }).click();
  await stored;
  await expect(welcome).toBeHidden();

  const tip = page.getByRole("dialog", { name: "Creators, series and cases" });
  await expect(tip).toBeVisible();
  await expect(tip).toContainText("A case gives you one photo of the series, drawn at random.");
  stored = tipsStored();
  await tip.getByRole("button", { name: "Got it" }).click();
  await stored;
  await expect(tip).toBeHidden();

  // Seen tips are stored on the account: a reload (account read again) shows neither.
  await page.reload();
  await expect(page.getByRole("button", { name: `@${tipster.username}`, exact: false })).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search for a creator, a series or a case" })).toBeVisible();
  await expect(welcome).toBeHidden();
  await expect(tip).toBeHidden();
});

test("ageGate: a visitor meets the 18+ wall, then gets in after « I am 18 or older »", async ({ page, context }) => {
  await withFlag(page, "ageGate");
  await page.goto("/creators");
  // The page is rendered under the gate (search engines), but out of reach until the visitor answers.
  await expect(page.getByRole("heading", { level: 1, name: "OnlyCase creators", includeHidden: true })).toBeAttached();
  const gate = page.getByRole("dialog", { name: "Adults only" });
  await expect(gate).toBeVisible();
  await expect(gate).toContainText("Confirm that you are 18 or older to continue.");
  await expect(gate.getByRole("link", { name: "I am under 18" })).toHaveAttribute("href", "https://www.google.com/");
  await gate.getByRole("button", { name: "I am 18 or older" }).click();
  await expect(gate).toBeHidden();
  expect((await context.cookies()).find((c) => c.name === "oc_age")?.value).toBe("18");

  // Remembered: the server no longer sends the gate, on this page or on the home page.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "OnlyCase creators" })).toBeVisible();
  await expect(page.getByRole("link", { name: /E2E Studio/ }).first()).toBeVisible();
  await expect(gate).toBeHidden();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Log in", exact: true })).toBeVisible();
  await expect(gate).toBeHidden();
});

test("privateMedia: the signed photo URL loads, an expired or unsigned one is refused", async ({ page }) => {
  const { viewer } = runData();
  await withFlag(page, "privateMedia");
  await signIn(page, "viewer");
  await tab(page, "Collection").click();

  // The collection hands out signed URLs, and the photo shows.
  const img = page.getByRole("main").getByRole("button", { name: new RegExp(`^#\\d+ ${viewer.photoTitle}, `) }).locator("img");
  await expect(img).toHaveAttribute("src", new RegExp(`^/api/photos/${viewer.photoId}/image\\?size=thumb&exp=\\d+&sig=[\\w-]+$`));
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  const signed = (await img.getAttribute("src"))!;
  expect((await page.request.get(signed)).status()).toBe(200);

  // Signed by the server's own code (src/lib/media-signature.ts) with its key: valid now, and two hours in the past.
  const key = deriveMediaKey(process.env.SEED_MASTER_KEY!);
  const url = (expMs: number) => {
    const exp = mediaUrlExpiry(expMs);
    return `/api/photos/${viewer.photoId}/image?size=thumb&exp=${exp}&sig=${mediaSignature(key, "photo", viewer.photoId, "thumb", viewer.id, exp)}`;
  };
  expect((await page.request.get(url(Date.now()))).status(), "same signing code and key as the server").toBe(200);
  const expired = await page.request.get(url(Date.now() - 2 * MEDIA_URL_BUCKET_S * 1000));
  expect(expired.status()).toBe(403);
  expect(await expired.text()).toContain("This media link has expired. Reload the page.");
  // No signature at all (no grace period set): refused too.
  expect((await page.request.get(`/api/photos/${viewer.photoId}/image?size=thumb`)).status()).toBe(403);
});

test("combat: a solo game with training cards, played to the result", async ({ page }) => {
  await withFlag(page, "combat");
  await signIn(page, "fighter");
  await tab(page, "Card combat").click();
  await page.getByRole("button", { name: "Complete with training cards" }).click();
  await expect(page.getByText("5/5 different cards")).toBeVisible();
  await page.getByRole("button", { name: /^Face / }).click();

  const main = page.getByRole("main");
  const result = main.getByRole("heading", { level: 2, name: /^(Victory|Defeat|Draw)$/ });
  const yourMove = main.getByText(/^Pick one of your cards, then a target\./);
  await expect(yourMove).toBeVisible();
  // Every move: the first card still in play strikes the trainer's first card still in play. A game lasts 12 turns at most.
  for (let move = 0; move < 12; move++) {
    await main.getByRole("button", { name: /^(?!Trainer card).+: ATK \d+, PV \d+$/, disabled: false }).first().click();
    await main.getByRole("button", { name: /^Trainer card E\d: ATK \d+, PV \d+$/, disabled: false }).first().click();
    await expect(result.or(yourMove)).toBeVisible();
    if (await result.isVisible()) break;
  }
  await expect(result).toBeVisible();
  await expect(main).toContainText("No éclats and no cards at stake");
  await expect(main.getByRole("button", { name: "Play again" })).toBeEnabled();
});

test("clientErrors: an error thrown in a page is stored once, reduced, without personal data", async ({ page }) => {
  await withFlag(page, "clientErrors");
  const stored = "Error: E2E client error for <email>";
  const before = (await clientErrorRows(stored))[0]?.count ?? 0;
  // Counts the reports the tab hands to the browser (sendBeacon, its keepalive fetch fallback), so « sent once » is read
  // from the tab itself instead of waiting a fixed time for a second row that should never come.
  await page.addInitScript((path) => {
    const w = window as unknown as { __reports: number };
    w.__reports = 0;
    const beacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => { if (String(url).endsWith(path)) w.__reports++; return beacon(url, data); };
    const f = window.fetch.bind(window);
    window.fetch = (input, init) => { if (String(input instanceof Request ? input.url : input).endsWith(path)) w.__reports++; return f(input, init); };
  }, CLIENT_ERRORS_PATH);
  await page.goto("/aide?token=E2E-SECRET", { waitUntil: "load" });
  // Thrown twice from a timer (uncaught, as a bug would be): the tab sends the first, then knows it. The evaluation ends
  // once both have been thrown (and so handed to the reporter).
  await page.evaluate(() => new Promise<void>((done) => {
    setTimeout(() => { throw new Error("E2E client error for lena@example.com"); });
    setTimeout(() => { throw new Error("E2E client error for lena@example.com"); }, 50);
    setTimeout(done, 100);
  }));
  await expect.poll(async () => (await clientErrorRows(stored))[0]?.count ?? 0, { timeout: 10_000 }).toBe(before + 1);
  // The first report is stored, so the flag read it waited for is done: a second one would already have been handed over.
  expect(await page.evaluate(() => (window as unknown as { __reports: number }).__reports)).toBe(1);
  const [row] = await clientErrorRows(stored);
  expect(row).toMatchObject({ count: before + 1, path: "/aide", signedInCount: 0 });
  expect(row.browser).toMatch(/^Chrome \d+$/);
  for (const f of row.frames) expect(f).toMatch(/^\/_next\/static\/[^?]+\.js:\d+:\d+$/);
});

test("twoFactor: a member turns it on, then signs in with a code; a recovery code works once", async ({ page }) => {
  const { guardian, password } = runData();
  await withFlag(page, "twoFactor");
  await signIn(page, "guardian");
  await page.getByRole("button", { name: `@${guardian.username}`, exact: false }).click();
  const row = page.locator(".set-row", { hasText: "Two-factor authentication" });
  await expect(row).toBeVisible();
  const status = await (await page.request.get("/api/me/two-factor")).json();
  // In CI the server has a throwaway key (deploy/ci/e2e-keys.sh, also in this process's environment): the whole path must
  // run there, a missing key fails instead of silently testing only the refusal.
  if (process.env.CI || process.env.TWO_FACTOR_KEY) {
    expect(status.available, "the server under test has no TWO_FACTOR_KEY (CI: see deploy/ci/e2e-keys.sh)").toBe(true);
  }
  if (!status.available) {
    // A server without TWO_FACTOR_KEY (a local run without the key): the clear refusal, nothing else.
    await expect(row).toContainText("Not available yet: the server has no encryption key for it.");
    await expect(row.getByRole("button", { name: "Turn on" })).toHaveCount(0);
    return;
  }

  // Setup: the key typed by hand (here read from the page), then a first code.
  // The password again first (someone holding the session alone can't turn it on).
  await row.getByRole("button", { name: "Turn on" }).click();
  await row.getByLabel("Current password").fill(password);
  await row.getByRole("button", { name: "Continue" }).click();
  const key = (await row.getByLabel("Setup key").textContent())!.replace(/\s/g, "");
  expect(key).toMatch(/^[A-Z2-7]{32}$/);
  await expect(row.getByRole("link", { name: "Open in my authenticator app" })).toHaveAttribute("href", new RegExp(`^otpauth://totp/OnlyCase:.+\\?secret=${key}&issuer=OnlyCase`));
  const secret = base32Decode(key)!;
  await row.getByLabel("6-digit code").fill(totp(secret, Date.now()));
  await row.getByRole("button", { name: "Confirm" }).click();
  const codes = row.getByRole("region", { name: "Recovery codes" }).locator("code");
  await expect(codes).toHaveCount(10);
  const recovery = (await codes.allTextContents())[0];
  await checkA11y(page, "two-factor-codes");
  await row.getByRole("button", { name: "I saved them" }).click();
  await expect(row).toContainText("On · 10 recovery codes left");

  // Sign-in: the password, then the code step (the next 30-second step: the setup's code can't be used twice).
  await page.context().clearCookies();
  await page.goto("/");
  await page.getByLabel("Email address").fill(guardian.email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Two-factor authentication" })).toBeVisible();
  // A wrong code: one that no step the server accepts in the next minutes can match (« 000000 » could, once in a while).
  const near = Array.from({ length: 8 }, (_, i) => hotp(secret, timeStep(Date.now()) - BigInt(2) + BigInt(i)));
  const wrong = ["000000", "000001", "000002"].find((c) => !near.includes(c))!;
  await page.getByLabel("Code").fill(wrong);
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.locator(".auth-msg")).toContainText("Invalid code.");
  await page.getByLabel("Code").fill(totp(secret, Date.now() + 30_000));
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Explore" })).toBeVisible();

  // A recovery code signs in once.
  const viaRecovery = async () => {
    await page.context().clearCookies();
    const login = await page.request.post("/api/auth/login", { data: { email: guardian.email, password } });
    expect(await login.json()).toEqual({ twoFactor: true });
    return page.request.post("/api/auth/two-factor", { data: { code: recovery } });
  };
  expect((await viaRecovery()).status()).toBe(200);
  expect((await (await viaRecovery()).json()).error.code).toBe("INVALID_CODE");
});

test("dsa: off, nothing public; on, the /dsa page, its links and the notice endpoint", async ({ page, baseURL }) => {
  // Off (the default): no page, no endpoint, no link.
  expect((await page.request.get("/dsa")).status()).toBe(404);
  expect((await page.request.post("/api/dsa/notices", { data: {} })).status()).toBe(404);
  await page.goto("/aide");
  await expect(page.getByRole("link", { name: "Illegal content (DSA)" })).toHaveCount(0);

  await withFlag(page, "dsa");
  await page.goto("/aide");
  await page.getByRole("link", { name: "Illegal content (DSA)" }).click();
  await expect(page).toHaveURL(/\/dsa$/);
  await expect(page.getByRole("heading", { level: 1, name: "Illegal content: contact point and reports (DSA)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Report form" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send the report" })).toBeDisabled();
  await checkA11y(page, "dsa");

  // The public page of the e2e seed's creator (e2e/seed.ts) links to the form, prefilled for that creator.
  const handle = "e2e_studio";
  await page.goto(`/creators/${handle}`);
  await page.getByRole("link", { name: "⚖ Report illegal content (DSA)" }).last().click();
  await expect(page).toHaveURL(new RegExp(`/dsa\\?type=creator&id=${handle}#notice$`));
  await expect(page.getByRole("textbox", { name: "Identifier or exact address of the content" })).toHaveValue(handle);

  // The endpoint takes a notice without an account, from the site's own origin (APP_URL), and answers with a reference.
  const origin = new URL(process.env.APP_URL ?? baseURL!).origin;
  const res = await page.request.post("/api/dsa/notices", {
    headers: { origin },
    data: { targetType: "creator", targetId: handle, reason: "PRIVACY", explanation: "E2E notice.", name: "E2E", email: "notifier@e2e.onlycase.test", goodFaith: true },
  });
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ id: expect.any(String), receivedAt: expect.any(String) });
});
