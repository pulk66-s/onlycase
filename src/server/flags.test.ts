import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { loginWithGoogle } from "./accounts";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { getFlags, isEnabled, listFlags, requireFlag, setFlag } from "./flags";
import { createPurchase } from "./purchases";
import { setClientSeed } from "./seeds";
import { createUser } from "./users";

beforeEach(resetDb);

async function admin() {
  return prisma.user.create({ data: { email: "a@x.fr", username: "admin", role: "ADMIN" } });
}

describe("feature flags", () => {
  it("uses the default when nothing is stored", async () => {
    await setFlag((await admin()).id, "messaging", true); // creates a row so the cache is reset
    expect(await isEnabled("signups")).toBe(true);
  });

  it("switches live: the guard refuses while off and passes again once on", async () => {
    const a = await admin();
    await setFlag(a.id, "craft", false);
    expect((await getFlags()).craft).toBe(false);
    await expect(requireFlag("craft")).rejects.toMatchObject({ code: "FEATURE_DISABLED", status: 503 });
    await setFlag(a.id, "craft", true);
    await expect(requireFlag("craft")).resolves.toBeUndefined();
  });

  it("blocks account creation through Google when sign-ups are off, but not existing members", async () => {
    const a = await admin();
    await setFlag(a.id, "signups", false);
    const profile = { sub: "g-1", email: "new@x.fr", emailVerified: true, name: "New" };
    await expect(loginWithGoogle(profile, true)).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
    await prisma.user.update({ where: { id: a.id }, data: { googleId: "g-admin" } });
    await expect(loginWithGoogle({ ...profile, sub: "g-admin" }, true)).resolves.toMatchObject({ id: a.id });
  });

  it("lets a member without a verified age buy once age verification is switched off", async () => {
    const a = await admin();
    await createDemoSeries();
    const { id: userId } = await createUser({ email: "b@x.fr", username: "b", withdrawalWaivedAt: new Date() });
    await setClientSeed(userId, "age-seed");
    const buy = () => createPurchase({ userId, caseSlug: "golden-hour", quantity: 1, idempotencyKey: randomUUID(), provider: "mock" });
    await expect(buy()).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
    await setFlag(a.id, "ageVerification", false);
    await expect(buy()).resolves.toMatchObject({ status: "PENDING" });
  });

  it("lists the 41 flags, all on by default but ageGate, mcp, retentionPurge, onboardingTips, privateMedia, combat, shardsOnDecraftOnly, lang_es, modelReleases, clientErrors, storageQuota, twoFactor, loginAlerts, subscriptionCancellation, excludeHiddenFromDraws, dsa, retainDeletedIdentity, newsletter, jurisdictions, discord, caseCovers, sponsored, discordGame and discordCases", async () => {
    const list = await listFlags();
    expect(list).toHaveLength(41);
    expect(list.filter((f) => !f.default).map((f) => f.key)).toEqual(["ageGate", "mcp", "retentionPurge", "onboardingTips", "privateMedia", "combat", "shardsOnDecraftOnly", "lang_es", "modelReleases", "clientErrors", "storageQuota", "twoFactor", "loginAlerts", "subscriptionCancellation", "excludeHiddenFromDraws", "dsa", "retainDeletedIdentity", "newsletter", "jurisdictions", "discord", "caseCovers", "sponsored", "discordGame", "discordCases"]);
    expect(list.find((f) => f.key === "sponsored")).toMatchObject({ label: "Sponsored slots", enabled: false });
    expect(list.at(-1)).toMatchObject({ key: "discordCases", label: "Discord cases", enabled: false });
  });

  it("journals only real changes", async () => {
    const a = await admin();
    await setFlag(a.id, "studio", false);
    await setFlag(a.id, "studio", false);
    await setFlag(a.id, "studio", true);
    const rows = await prisma.moderationLog.findMany({ where: { action: "TOGGLE_FLAG" }, orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => r.note)).toEqual(["off", "on"]);
  });
});
