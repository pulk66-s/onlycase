import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as googleCallback } from "@/app/api/auth/google/callback/route";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as registerRoute } from "@/app/api/auth/register/route";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { authenticateBearer, createApiToken } from "./api-tokens";
import { clientOf, MAX_USER_AGENT, recordConnection } from "./connection-log";
import { prisma } from "./db";
import type { GoogleProfile } from "./accounts";
import { hashPassword } from "./password";
import { purgeExpiredData } from "./retention";
import { sha256 } from "./session";
import { createUser } from "./users";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined), set: (k: string, v: string) => { jar.set(k, v); } }),
}));
// The routes run outside Next here: no request scope to opt out of prerendering.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
let profile: GoogleProfile | Error;
vi.mock("./google", () => ({
  googleConfigured: () => true,
  fetchGoogleProfile: async () => { if (profile instanceof Error) throw profile; return profile; },
}));

const PASSWORD = "a-strong-password-42";
const IP = "203.0.113.7";
const headers = { "Content-Type": "application/json", "x-forwarded-for": `6.6.6.6, ${IP}`, "user-agent": "TestBrowser/1.0" };
const post = (route: typeof loginRoute, url: string, body: unknown) => route(new Request(`http://app.test${url}`, { method: "POST", headers, body: JSON.stringify(body) }), undefined);
const login = (email: string, password = PASSWORD) => post(loginRoute, "/api/auth/login", { email, password });
const google = () => {
  jar.set("oc_oauth", JSON.stringify({ state: "st", verifier: "ver", consent: true }));
  return googleCallback(new Request("http://app.test/api/auth/google/callback?code=c0de&state=st", { headers }));
};
const rows = () => prisma.connectionLog.findMany({ orderBy: { createdAt: "asc" } });
const brief = async () => (await rows()).map((r) => [r.method, r.success, r.userId, r.reason]);

let memberId: string;

beforeEach(async () => {
  await resetDb();
  jar.clear();
  const u = await createUser({ email: "lea@test.local", username: "lea" });
  memberId = (await prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date(), passwordHash: await hashPassword(PASSWORD), googleId: "g-lea" } })).id;
});

describe("connection log", () => {
  it("password: a row for the sign-in and for each refusal, with the matching account, address and browser", async () => {
    expect((await login("Lea@Test.local")).status).toBe(200);
    expect((await login("lea@test.local", "wrong-password")).status).toBe(401);
    expect((await login("nobody@test.local")).status).toBe(401);
    await prisma.user.update({ where: { id: memberId }, data: { bannedAt: new Date() } });
    expect((await login("lea@test.local")).status).toBe(403);

    expect(await brief()).toEqual([
      ["password", true, memberId, null],
      ["password", false, memberId, "INVALID_CREDENTIALS"],
      ["password", false, null, "INVALID_CREDENTIALS"],
      ["password", false, memberId, "ACCOUNT_BANNED"],
    ]);
    const [first] = await rows();
    expect(first).toMatchObject({ ip: IP, userAgent: "TestBrowser/1.0" });
  });

  it("a rate-limited attempt is not logged (it never reaches the credentials check)", async () => {
    await prisma.rateLimitHit.createMany({ data: Array.from({ length: 30 }, () => ({ key: `login-ip:${IP}` })) });
    expect((await login("lea@test.local")).status).toBe(429);
    expect(await rows()).toEqual([]);
  });

  it("never stores a password, a token or the address typed in", async () => {
    await login("lea@test.local");
    await login("lea@test.local", "wrong-password");
    await login("nobody@test.local", "guessed-secret");
    const t = await createApiToken(memberId, { name: "laptop", scopes: ["read"] });
    await authenticateBearer(`Bearer ${t.token}`, { ip: IP, userAgent: "poller" });
    const dump = JSON.stringify(await rows());
    for (const secret of [PASSWORD, "wrong-password", "guessed-secret", "nobody@test.local", "lea@test.local", t.token, sha256(t.token), jar.get("oc_session")!]) {
      expect(dump).not.toContain(secret);
    }
  });

  it("Google: a row for the sign-in and for a refusal after the code exchange; a cancelled sign-in is not logged", async () => {
    profile = { sub: "g-lea", email: "lea@test.local", emailVerified: true };
    expect((await google()).headers.get("location")).toBe("http://localhost:3000/");
    await prisma.user.update({ where: { id: memberId }, data: { bannedAt: new Date() } });
    expect((await google()).headers.get("location")).toContain("error=google_failed");
    profile = new Error("Google is down");
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    await google();
    // Cancelled at Google: no credential was ever presented.
    await googleCallback(new Request("http://app.test/api/auth/google/callback?error=access_denied", { headers }));

    expect(await brief()).toEqual([
      ["google", true, memberId, null],
      ["google", false, memberId, "ACCOUNT_BANNED"],
      ["google", false, null, "ERROR"],
    ]);
    expect((await rows())[0]).toMatchObject({ ip: IP, userAgent: "TestBrowser/1.0" });
  });

  it("an account created from a beta invitation is signed in at once: logged as a connection", async () => {
    await prisma.accessRequest.create({
      data: { email: "fan@test.local", firstName: "F", lastName: "C", status: "APPROVED", inviteTokenHash: sha256("invite-token"), inviteExpiresAt: new Date(Date.now() + 86_400_000) },
    });
    const res = await post(registerRoute, "/api/auth/register", { email: "", username: "fan", password: PASSWORD, acceptTerms: true, adult: true, inviteToken: "invite-token" });
    expect(await res.json()).toEqual({ ok: true, signedIn: true });
    const fan = await prisma.user.findUniqueOrThrow({ where: { email: "fan@test.local" } });
    expect(await brief()).toEqual([["register", true, fan.id, null]]);
  });

  it("API tokens: one row an hour per owner, address and outcome, at once on an address change; refusals of our own tokens only", async () => {
    const t = await createApiToken(memberId, { name: "poller", scopes: ["read"] });
    const client = { ip: IP, userAgent: "my_world" };
    await authenticateBearer(`Bearer ${t.token}`, client);
    await prisma.apiToken.update({ where: { id: t.id }, data: { lastUsedAt: new Date(Date.now() - 120_000) } });
    await authenticateBearer(`Bearer ${t.token}`, client); // same hour: not logged again
    // Another address within the same minute (lastUsedAt fresh): logged at once; back to the first one: already logged this hour.
    await authenticateBearer(`Bearer ${t.token}`, { ip: "198.51.100.1", userAgent: "my_world" });
    await authenticateBearer(`Bearer ${t.token}`, client);
    await authenticateBearer(`Bearer ${t.token}`); // no client given (tests, scripts): never logged

    await expect(authenticateBearer("Bearer oc_pat_unknown", client)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await prisma.apiToken.update({ where: { id: t.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(authenticateBearer(`Bearer ${t.token}`, client)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect(authenticateBearer(`Bearer ${t.token}`, client)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });

    expect((await rows()).map((r) => [r.method, r.success, r.userId, r.ip, r.reason])).toEqual([
      ["token", true, memberId, IP, null],
      ["token", true, memberId, "198.51.100.1", null],
      ["token", false, memberId, IP, "TOKEN_EXPIRED"],
    ]);
  });

  it("cuts long user agents, and never fails the sign-in when the log can't be written", async () => {
    await recordConnection(clientOf(new Request("http://app.test", { headers: { "user-agent": "x".repeat(1000) } })), { method: "password", success: true, userId: memberId });
    expect((await rows())[0]).toMatchObject({ ip: "local", userAgent: "x".repeat(MAX_USER_AGENT) });
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    await expect(recordConnection({ ip: IP, userAgent: null }, { method: "password", success: true, userId: "no-such-user" })).resolves.toBeUndefined();
  });

  it("is kept through account deletion (pseudonymised account) and purged after a year", async () => {
    await login("lea@test.local");
    const year = 365 * 86_400_000;
    await prisma.connectionLog.create({ data: { ip: IP, method: "password", success: true, userId: memberId, createdAt: new Date(Date.now() - year - 86_400_000) } });
    await deleteAccount(memberId, PASSWORD);
    expect(await prisma.connectionLog.count({ where: { userId: memberId } })).toBe(2);
    vi.spyOn(console, "log").mockImplementationOnce(() => {});
    await purgeExpiredData({ dryRun: false });
    expect(await brief()).toEqual([["password", true, memberId, null]]);
  });
});
