import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { settleBackground } from "./background";
import { decideAccessRequest, listAccessRequests, requestAccess } from "./access-requests";
import { loginWithGoogle, register } from "./accounts";
import { getCurrentUser, requireAdmin } from "./auth";
import { prisma } from "./db";
import { resetFlagCache } from "./flags";
import { createSession } from "./session";
import { demoteOtherAdmins } from "./super-admin";

const sent: { to: string; subject?: string; text: string }[] = [];
let mailFails = false;
vi.mock("./mail", () => ({
  appUrl: () => "http://app.test",
  mails: {
    verify: (to: string, link: string) => ({ to, subject: "v", text: link }),
    accessApproved: (to: string, _name: string, link: string) => ({ to, subject: "a", text: link }),
    accessRejected: (to: string) => ({ to, subject: "r", text: "" }),
    accessRequested: (to: string, req: { email: string }) => ({ to, subject: "n", text: req.email }),
  },
  sendMail: async (m: { to: string; subject?: string; text: string }) => { if (mailFails) throw new Error("no smtp"); sent.push(m); },
}));

const signup = { email: "fan@test.local", username: "fan", password: "a-strong-password", acceptTerms: true, adult: true };
const ask = (email = "Fan@Test.local") => requestAccess({ email, firstName: "Fan", lastName: "Club", username: "fan",  creator: false, message: "hi" });
const requestOf = (email = "fan@test.local") => prisma.accessRequest.findUniqueOrThrow({ where: { email } });

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  mailFails = false;
  process.env.INVITE_ONLY = "1";
});
afterEach(() => { delete process.env.INVITE_ONLY; delete process.env.SUPER_ADMIN_EMAIL; resetFlagCache(); });

/** Outside the closed beta: no INVITE_ONLY, and the `beta` flag (on by default) switched off. */
async function openSignUp() {
  delete process.env.INVITE_ONLY;
  await prisma.featureFlag.upsert({ where: { key: "beta" }, create: { key: "beta", enabled: false }, update: { enabled: false } });
  resetFlagCache();
}

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));

describe("closed beta", () => {
  it("refuses sign-up (password or Google) until the request is approved", async () => {
    await expect(register(signup)).rejects.toMatchObject({ code: "ACCESS_NOT_GRANTED" });
    await ask();
    await expect(register(signup)).rejects.toMatchObject({ code: "ACCESS_NOT_GRANTED" });
    await expect(loginWithGoogle({ sub: "g1", email: "fan@test.local", emailVerified: true }, true)).rejects.toMatchObject({ code: "ACCESS_NOT_GRANTED" });

    const { id } = await requestOf();
    expect(await decideAccessRequest(id, true)).toEqual({ mailed: true });
    expect(sent.at(-1)).toMatchObject({ to: "fan@test.local", text: expect.stringMatching(/^http:\/\/app\.test\/\?invite=[\w-]+$/) });
    await register(signup);
    await settleBackground();
    expect(await prisma.user.count({ where: { email: "fan@test.local" } })).toBe(1);
  });

  it("lets a declined address back in only once approved", async () => {
    await ask();
    const { id } = await requestOf();
    await decideAccessRequest(id, false);
    await ask(); // asking again doesn't reopen a decided request
    expect((await requestOf()).status).toBe("REJECTED");
    await expect(register(signup)).rejects.toMatchObject({ code: "ACCESS_NOT_GRANTED" });
    await decideAccessRequest(id, true);
    await register(signup);
    await settleBackground();
  });

  it("approves even when the email can't be sent, and says so", async () => {
    await ask();
    mailFails = true;
    expect(await decideAccessRequest((await requestOf()).id, true)).toEqual({ mailed: false });
    expect((await requestOf()).status).toBe("APPROVED");
  });

  it("ignores requests from existing accounts and lists who signed up", async () => {
    await openSignUp();
    await register(signup);
    await settleBackground();
    await ask();
    expect(await prisma.accessRequest.count()).toBe(0);

    await ask("other@test.local");
    const { id } = await requestOf("other@test.local");
    await decideAccessRequest(id, true);
    await register({ ...signup, email: "other@test.local", username: "other" });
    await settleBackground();
    expect(await listAccessRequests("APPROVED")).toMatchObject([{ email: "other@test.local", registered: true }]);
    expect(await listAccessRequests("PENDING")).toEqual([]);
  });

  it("is open to everyone outside the closed beta", async () => {
    await openSignUp();
    await register(signup);
    await settleBackground();
    expect(await prisma.user.count()).toBe(1);
  });
});

describe("super admin", () => {
  const boss = "Boss@Test.local";
  const signIn = async (email: string) => {
    const u = await prisma.user.findUniqueOrThrow({ where: { email } });
    sessionToken = (await createSession(u.id)).token;
  };
  beforeEach(() => { process.env.SUPER_ADMIN_EMAIL = boss; sessionToken = undefined; });

  it("is notified of new requests, once per address", async () => {
    await ask();
    await ask();
    await vi.waitFor(() => expect(sent.filter((m) => m.subject === "n")).toEqual([{ to: "boss@test.local", subject: "n", text: "fan@test.local" }]));
  });

  it("signs up without a request, becomes the only moderator, and other admins are demoted", async () => {
    await register({ ...signup, email: boss, username: "boss" });
    await settleBackground();
    await prisma.user.update({ where: { email: "boss@test.local" }, data: { emailVerifiedAt: new Date() } });
    await openSignUp();
    await register(signup);
    await settleBackground();
    await prisma.user.update({ where: { email: "fan@test.local" }, data: { emailVerifiedAt: new Date(), role: "ADMIN" } });

    await signIn("fan@test.local");
    await expect(requireAdmin()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await demoteOtherAdmins()).toBe(1);
    expect((await prisma.user.findUniqueOrThrow({ where: { email: "fan@test.local" } })).role).toBe("USER");

    await signIn("boss@test.local");
    expect((await getCurrentUser())?.role).toBe("ADMIN");
    expect((await requireAdmin()).email).toBe("boss@test.local");
  });
});
