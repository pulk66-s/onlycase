import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as forgotRoute } from "@/app/api/auth/forgot-password/route";
import { GET as googleCallback } from "@/app/api/auth/google/callback/route";
import { POST as registerRoute } from "@/app/api/auth/register/route";
import { POST as requestAccessRoute } from "@/app/api/auth/request-access/route";
import { POST as resendRoute } from "@/app/api/auth/resend-verification/route";
import { GET as verifyRoute } from "@/app/api/auth/verify-email/route";
import { resetDb } from "../../test/db";
import { authenticateBearer, BAD_TOKENS_PER_IP, createApiToken } from "./api-tokens";
import { settleBackground } from "./background";
import { prisma } from "./db";
import { resetFlagCache } from "./flags";
import { hashPassword } from "./password";
import { sameSecret } from "./session";
import { createUser } from "./users";

/**
 * Brute force and enumeration: the auth routes answer the same thing, with the same status and without waiting for the mail server,
 * for a known and an unknown address; each one is limited per address (IPv6: per /64) and per email; tokens are compared in constant time.
 */
const sent: { to: string; text: string }[] = [];
let mailFails = false;
let mailGate: Promise<void> | null = null;
vi.mock("./mail", async (original) => ({
  ...(await original<typeof import("./mail")>()),
  appUrl: () => "http://app.test",
  sendMail: async (m: { to: string; text: string }) => {
    if (mailGate) await mailGate;
    if (mailFails) throw new Error("no smtp");
    sent.push(m);
  },
}));
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined), set: (k: string, v: string) => { jar.set(k, v); } }),
  headers: async () => new Headers(),
}));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("./google", () => ({ googleConfigured: () => true, fetchGoogleProfile: async () => { throw new Error("must not be reached"); } }));

const PASSWORD = "a-strong-password-42";
const IP = "203.0.113.7";
const call = (route: (req: Request, ctx: undefined) => Promise<Response>, url: string, body: unknown, ip = IP) =>
  route(new Request(`http://app.test${url}`, { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) }), undefined);
const answer = async (res: Response) => ({ status: res.status, body: await res.json() });
const signUp = (email: string, username: string, ip?: string) =>
  call(registerRoute, "/api/auth/register", { email, username, password: PASSWORD, acceptTerms: true, adult: true }, ip);

let verified: string, unverified: string;

beforeEach(async () => {
  await resetDb();
  resetFlagCache();
  await prisma.featureFlag.create({ data: { key: "beta", enabled: false } });
  sent.length = 0;
  mailFails = false;
  mailGate = null;
  jar.clear();
  const hash = await hashPassword(PASSWORD);
  verified = (await createUser({ email: "known@test.local", username: "known" })).id;
  await prisma.user.update({ where: { id: verified }, data: { emailVerifiedAt: new Date(), passwordHash: hash } });
  unverified = (await createUser({ email: "pending@test.local", username: "pending" })).id;
  await prisma.user.update({ where: { id: unverified }, data: { passwordHash: hash } });
});

describe("forgot password, resend verification: same answer for known and unknown addresses", () => {
  it("answers 200 {ok} in every case, even when the mail server is down, and only mails the account that exists", async () => {
    mailFails = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const email of ["known@test.local", "nobody@test.local"]) {
      expect(await answer(await call(forgotRoute, "/api/auth/forgot-password", { email }))).toEqual({ status: 200, body: { ok: true } });
    }
    for (const email of ["pending@test.local", "nobody@test.local"]) {
      expect(await answer(await call(resendRoute, "/api/auth/resend-verification", { email }))).toEqual({ status: 200, body: { ok: true } });
    }
    await settleBackground();
    vi.mocked(console.error).mockRestore();
    mailFails = false;

    await call(forgotRoute, "/api/auth/forgot-password", { email: "Known@Test.local" });
    await call(forgotRoute, "/api/auth/forgot-password", { email: "nobody@test.local" });
    await call(resendRoute, "/api/auth/resend-verification", { email: "pending@test.local" });
    await settleBackground();
    expect(sent.map((m) => m.to).sort()).toEqual(["known@test.local", "pending@test.local"]);
  });

  it("does not wait for the email before answering", async () => {
    let release!: () => void;
    mailGate = new Promise<void>((r) => { release = r; });
    expect((await call(forgotRoute, "/api/auth/forgot-password", { email: "known@test.local" })).status).toBe(200);
    expect((await signUp("new@test.local", "newbie")).status).toBe(200);
    expect(sent).toEqual([]); // answered while the mail server is still busy
    release();
    await settleBackground();
    expect(sent.map((m) => m.to).sort()).toEqual(["known@test.local", "new@test.local"]);
  });
});

describe("sign-up: an existing address can't be told from a new one", () => {
  it("same answer for a new address, a verified one and an unverified one", async () => {
    for (const [email, username] of [["new@test.local", "newbie"], ["known@test.local", "free_name"], ["pending@test.local", "free_name2"]]) {
      expect(await answer(await signUp(email, username))).toEqual({ status: 200, body: { ok: true, signedIn: false } });
    }
    await settleBackground();
    // A link for the new account and the unverified one; nothing for the verified one, and no account created for it.
    expect(sent.map((m) => m.to).sort()).toEqual(["new@test.local", "pending@test.local"]);
    expect(await prisma.user.count()).toBe(3);
  });

  it("a taken username is refused whether or not the address exists", async () => {
    const unknown = await answer(await signUp("nobody@test.local", "pending"));
    const existing = await answer(await signUp("known@test.local", "pending"));
    expect(unknown).toMatchObject({ status: 409, body: { error: { code: "USERNAME_TAKEN" } } });
    expect(existing).toEqual(unknown);
    // Even the account's own username: a new address would get the same refusal.
    expect(await answer(await signUp("known@test.local", "known"))).toEqual(unknown);
  });

  it("closed beta: an unapproved address is refused the same way whether or not it has an account", async () => {
    await prisma.featureFlag.update({ where: { key: "beta" }, data: { enabled: true } });
    resetFlagCache();
    const unknown = await answer(await signUp("nobody@test.local", "newbie"));
    expect(unknown).toMatchObject({ status: 403, body: { error: { code: "ACCESS_NOT_GRANTED" } } });
    expect(await answer(await signUp("known@test.local", "newbie"))).toEqual(unknown);
  });

  it("is limited per address as well as per IP", async () => {
    for (let i = 0; i < 5; i++) expect((await signUp("known@test.local", `name_${i}`, `198.51.100.${i}`)).status).toBe(200);
    expect((await signUp("known@test.local", "name_x", "198.51.100.99")).status).toBe(429);
    expect((await signUp("nobody@test.local", "name_y", "198.51.100.99")).status).toBe(200);
  });
});

describe("IP keys", () => {
  it("an IPv6 network shares one key: rotating addresses inside a /64 doesn't reset the limit", async () => {
    const ask = (ip: string, i: number) => call(requestAccessRoute, "/api/auth/request-access", { email: `p${i}@test.local`, firstName: "P", lastName: "Q", username: "pq_user", creator: false, adult: true }, ip);
    for (let i = 0; i < 5; i++) expect((await ask(`2001:db8:1:2::${i + 1}`, i)).status).toBe(200);
    expect((await ask("2001:db8:1:2:ffff:ffff:ffff:ffff", 9)).status).toBe(429);
    expect((await ask("2001:db8:1:3::1", 10)).status).toBe(200); // another /64
    expect(await prisma.rateLimitHit.count({ where: { key: "request-access:2001:db8:1:2::/64" } })).toBe(5);
  });

  it("access requests are limited per email too", async () => {
    const ask = (ip: string) => call(requestAccessRoute, "/api/auth/request-access", { email: "same@test.local", firstName: "P", lastName: "Q", username: "pq_user", creator: false, adult: true }, ip);
    for (let i = 0; i < 3; i++) expect((await ask(`198.51.100.${i}`)).status).toBe(200);
    expect((await ask("198.51.100.50")).status).toBe(429);
  });
});

describe("email verification link", () => {
  const open = (token: string, ip = IP) => verifyRoute(new Request(`http://app.test/api/auth/verify-email?token=${token}`, { headers: { "x-forwarded-for": ip } }));

  it("past 30 tries in 15 minutes from one address, even a good link answers like a wrong one", async () => {
    for (let i = 0; i < 30; i++) expect((await open(`guess-${i}`)).headers.get("location")).toBe("http://app.test/?error=invalid_link");
    await call(resendRoute, "/api/auth/resend-verification", { email: "pending@test.local" }, "198.51.100.1");
    await settleBackground();
    const token = new URL(sent[0].text.match(/https?:\/\/\S+/)![0]).searchParams.get("token")!;
    expect((await open(token)).headers.get("location")).toBe("http://app.test/?error=invalid_link");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: unverified } })).emailVerifiedAt).toBeNull();
    expect((await open(token, "198.51.100.2")).headers.get("location")).toBe("http://app.test/?verified=1");
  });
});

describe("API bearer tokens", () => {
  it("unknown tokens are limited per address; a valid token from the same address still works", async () => {
    const t = await createApiToken(verified, { name: "poller", scopes: ["read"] });
    const client = { ip: "2001:db8:5:6::1", userAgent: "x" };
    for (let i = 0; i < BAD_TOKENS_PER_IP; i++) {
      await expect(authenticateBearer(`Bearer oc_pat_guess${i}`, { ...client, ip: `2001:db8:5:6::${i + 1}` })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    }
    await expect(authenticateBearer("Bearer oc_pat_guess", client)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(authenticateBearer("Basic abc", client)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(authenticateBearer(`Bearer ${t.token}`, client)).resolves.toMatchObject({ tokenId: t.id });
    await expect(authenticateBearer("Bearer oc_pat_guess", { ...client, ip: "2001:db8:5:7::1" })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });
});

describe("secrets", () => {
  it("sameSecret compares in constant time and refuses different lengths", () => {
    expect(sameSecret("abc", "abc")).toBe(true);
    expect(sameSecret("abc", "abd")).toBe(false);
    expect(sameSecret("abc", "abcd")).toBe(false);
    expect(sameSecret("", "")).toBe(true);
    expect(sameSecret("é", "é")).toBe(true);
  });

  it("Google: a state that differs from the cookie's, or isn't a string, ends the sign-in before the code is used", async () => {
    const back = async (cookie: unknown, state: string) => {
      jar.set("oc_oauth", JSON.stringify(cookie));
      return (await googleCallback(new Request(`http://app.test/api/auth/google/callback?code=c0de&state=${state}`))).headers.get("location");
    };
    expect(await back({ state: "st-1", verifier: "v" }, "st-2")).toContain("error=google_failed");
    expect(await back({ state: "st-1", verifier: "v" }, "st-10")).toContain("error=google_failed");
    expect(await back({ state: 12, verifier: "v" }, "12")).toContain("error=google_failed");
  });
});
