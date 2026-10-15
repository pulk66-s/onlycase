import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { loginWithGoogle } from "./accounts";
import { prisma } from "./db";
import { getFlags, isEnabled, requireFlag, setFlag } from "./flags";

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

  it("journals only real changes", async () => {
    const a = await admin();
    await setFlag(a.id, "studio", false);
    await setFlag(a.id, "studio", false);
    await setFlag(a.id, "studio", true);
    const rows = await prisma.moderationLog.findMany({ where: { action: "TOGGLE_FLAG" }, orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => r.note)).toEqual(["off", "on"]);
  });
});
