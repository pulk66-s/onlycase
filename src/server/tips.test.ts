import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET as getMe } from "@/app/api/me/route";
import { PUT as putTips } from "@/app/api/me/tips/route";
import { TIP_IDS, tipToShow, type TipSurface } from "@/lib/tips";
import { prisma } from "./db";
import { setFlag } from "./flags";
import { createSession } from "./session";
import { createUser } from "./users";

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined), set: () => {} }) }));
// The routes run outside Next here: no request scope to opt out of prerendering.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const SURFACES: TipSurface[] = ["explore", "case", "collection", "profile"];
const MIGRATION = readFileSync(new URL("../../prisma/migrations/20261124120000_onboarding_tips/migration.sql", import.meta.url), "utf8");
/** The migration's backfill, as `prisma migrate deploy` runs it on the accounts that exist at deploy time. */
const runBackfill = () => prisma.$executeRawUnsafe(MIGRATION.slice(MIGRATION.indexOf("UPDATE")));

const tips = (body: unknown) => putTips(new Request("http://app.test/api/me/tips", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), undefined);
const me = async () => (await getMe(new Request("http://app.test/api/me"), undefined)).json() as Promise<{ tipsSeen: string[]; tipsOff: boolean }>;
/** What the app shows on each screen for this member, with the flag on. */
const shown = async () => {
  const m = await me();
  return SURFACES.map((s) => tipToShow(true, { seen: m.tipsSeen, off: m.tipsOff }, s));
};
let admin: string;
/** A member as `createUser` makes them at sign-up, with their email verified (needed to be signed in). */
const member = async (email: string, username: string) => {
  const u = await createUser({ email, username });
  await prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date() } });
  return u;
};

beforeEach(async () => {
  await resetDb();
  admin = (await prisma.user.create({ data: { email: "admin@test.local", username: "admin", role: "ADMIN" } })).id;
  const u = await member("lea@test.local", "lea");
  sessionToken = (await createSession(u.id)).token;
});
afterEach(() => { sessionToken = undefined; });

describe("onboarding tips: the migration", () => {
  it("marks every account that already exists as having seen all the current tips, welcome included", async () => {
    expect(MIGRATION).toContain(`ARRAY[${TIP_IDS.map((id) => `'${id}'`).join(", ")}]`);
    expect((await me()).tipsSeen).toEqual([]);
    await runBackfill();
    expect(await me()).toEqual(expect.objectContaining({ tipsSeen: [...TIP_IDS], tipsOff: false }));
  });

  it("with the flag on, an existing member sees no tip until they replay them, while a new member is welcomed", async () => {
    await runBackfill();
    await setFlag(admin, "onboardingTips", true);
    expect(await shown()).toEqual([null, null, null, null]);
    expect(await (await tips({ reset: true })).json()).toEqual({ tipsSeen: [], tipsOff: false });
    expect(await shown()).toEqual(["welcome", "case", "collection", "profile"]);

    const newcomer = await member("noah@test.local", "noah");
    sessionToken = (await createSession(newcomer.id)).token;
    expect(await shown()).toEqual(["welcome", "case", "collection", "profile"]);
  });
});

describe("PUT /api/me/tips", () => {
  it("needs a session, then the flag", async () => {
    sessionToken = undefined;
    expect((await tips({ seen: "welcome" })).status).toBe(401);
    sessionToken = (await createSession((await prisma.user.findUniqueOrThrow({ where: { username: "lea" } })).id)).token;
    const off = await tips({ seen: "welcome" });
    expect(off.status).toBe(503);
    expect((await off.json()).error.code).toBe("FEATURE_DISABLED");
  });

  it("marks tips seen once, turns them off and on, and starts over", async () => {
    await setFlag(admin, "onboardingTips", true);
    expect(await (await tips({ seen: "welcome" })).json()).toEqual({ tipsSeen: ["welcome"], tipsOff: false });
    expect(await (await tips({ seen: "welcome" })).json()).toEqual({ tipsSeen: ["welcome"], tipsOff: false });
    expect(await (await tips({ seen: "case" })).json()).toEqual({ tipsSeen: ["welcome", "case"], tipsOff: false });
    expect(await (await tips({ off: true })).json()).toEqual({ tipsSeen: ["welcome", "case"], tipsOff: true });
    expect(await me()).toEqual(expect.objectContaining({ tipsSeen: ["welcome", "case"], tipsOff: true }));
    expect(await (await tips({ off: false })).json()).toEqual({ tipsSeen: ["welcome", "case"], tipsOff: false });
    expect(await (await tips({ reset: true })).json()).toEqual({ tipsSeen: [], tipsOff: false });
  });

  it("refuses an unknown tip or a wrong type", async () => {
    await setFlag(admin, "onboardingTips", true);
    for (const body of [{ seen: "shards" }, { off: "yes" }, { reset: false }, []]) {
      const r = await tips(body);
      expect(r.status).toBe(400);
      expect((await r.json()).error.code).toBe("INVALID_BODY");
    }
    expect((await me()).tipsSeen).toEqual([]);
  });

  it("refuses a request from another site", async () => {
    await setFlag(admin, "onboardingTips", true);
    const r = await putTips(new Request("http://app.test/api/me/tips", { method: "PUT", headers: { origin: "https://evil.test", host: "app.test" }, body: JSON.stringify({ reset: true }) }), undefined);
    expect(r.status).toBe(403);
  });
});
