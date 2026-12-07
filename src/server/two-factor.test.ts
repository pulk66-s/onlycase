import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as overviewRoute } from "@/app/api/admin/overview/route";
import { DELETE as resetRoute } from "@/app/api/admin/users/[id]/two-factor/route";
import { GET as googleCallback } from "@/app/api/auth/google/callback/route";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as codeRoute } from "@/app/api/auth/two-factor/route";
import { GET as meRoute } from "@/app/api/me/route";
import { GET as statusRoute } from "@/app/api/me/two-factor/route";
import { POST as disableRoute } from "@/app/api/me/two-factor/disable/route";
import { POST as enableRoute } from "@/app/api/me/two-factor/enable/route";
import { POST as setupRoute } from "@/app/api/me/two-factor/setup/route";
import { PUT as passwordRoute } from "@/app/api/me/password/route";
import { base32Decode, recoveryHash, timeStep, totp } from "@/lib/totp";
import { resetDb } from "../../test/db";
import type { GoogleProfile } from "./accounts";
import { prisma } from "./db";
import { resetFlagCache } from "./flags";
import { getCurrentUser } from "./auth";
import { hiddenInReview } from "./review-visibility";
import { mayModerate } from "./super-admin";
import { hashPassword } from "./password";
import { createSession } from "./session";
import { checkSecondFactor, CODE_ATTEMPTS_PER_ACCOUNT, CODE_ATTEMPTS_PER_ACCOUNT_PER_DAY, confirmEnrolment, decryptSecret, REAUTH_WINDOW_MS, startEnrolment, twoFactorKeyring } from "./two-factor";

/**
 * Two-factor authentication (flag twoFactor, src/server/two-factor.ts): enrolment, sign-in with a code (password and Google),
 * ±1 time step, no replay, single-use recovery codes, rate limits, the moderators' gate, the super admin's reset — and nothing
 * of it while the flag is off.
 */

type Cookie = { value: string; path?: string; maxAge?: number };
const jar = new Map<string, Cookie>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k)!.value } : undefined),
    set: (k: string, value: string, opts: { path?: string; maxAge?: number } = {}) => {
      if (opts.maxAge === 0) jar.delete(k);
      else jar.set(k, { value, path: opts.path, maxAge: opts.maxAge });
    },
  }),
}));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("./mail", async (original) => ({ ...(await original<typeof import("./mail")>()), appUrl: () => "http://app.test" }));
let profile: GoogleProfile;
vi.mock("./google", () => ({ googleConfigured: () => true, fetchGoogleProfile: async () => profile }));

const KEY = "q2Xh3QeH4Yb2m1kU7Qz8cS0pV9wL6nR5tA3dF1gJ8kE=";
const PASSWORD = "a-strong-password-42";
const IP = "203.0.113.9";
const headers = { "Content-Type": "application/json", "x-forwarded-for": IP };
type Route = (req: Request, ctx: never) => Promise<Response>;
const post = (route: Route, url: string, body?: unknown, ip = IP) =>
  route(new Request(`http://app.test${url}`, { method: "POST", headers: { ...headers, "x-forwarded-for": ip }, body: body === undefined ? undefined : JSON.stringify(body) }), undefined as never);
const get = (route: Route, url: string) => route(new Request(`http://app.test${url}`, { headers }), undefined as never);
const answer = async (res: Response) => ({ status: res.status, body: await res.json() });
const login = (email = "member@test.local") => post(loginRoute as Route, "/api/auth/login", { email, password: PASSWORD });
const sendCode = (code: string, ip = IP) => post(codeRoute as Route, "/api/auth/two-factor", { code }, ip);
const flag = (enabled: boolean) => prisma.featureFlag.upsert({ where: { key: "twoFactor" }, create: { key: "twoFactor", enabled }, update: { enabled } }).then(resetFlagCache);
/** Signed in as `id` (null: signed out); `twoFactor`: a session that passed the code step. */
const as = async (id: string | null, twoFactor = false) => {
  jar.delete("oc_session");
  if (id) jar.set("oc_session", { value: (await createSession(id, twoFactor ? new Date() : undefined)).token });
};
const secretOf = async (userId: string) => decryptSecret((await prisma.twoFactor.findUniqueOrThrow({ where: { userId } })), twoFactorKeyring());
/** A code the server accepts after its last accepted step: the next step (inside the ±1 window). */
const nextCode = async (userId: string) => totp(await secretOf(userId), Date.now() + 30_000);
/** Test shortcut: forget the last accepted step, as if 30 s had passed. */
const forgetStep = (userId: string) => prisma.twoFactor.update({ where: { userId }, data: { lastStep: null } });

let member: string, admin: string;

const setupAs = () => post(setupRoute as Route, "/api/me/two-factor/setup", { password: PASSWORD });

/** Full enrolment through the routes, as the signed-in `userId`; returns the recovery codes. */
async function enrol(userId: string) {
  await as(userId);
  const setup = await answer(await setupAs());
  expect(setup.status).toBe(200);
  const code = totp(base32Decode(setup.body.secret)!, Date.now());
  const enabled = await answer(await post(enableRoute as Route, "/api/me/two-factor/enable", { code, password: PASSWORD }));
  expect(enabled.status).toBe(200);
  await as(null);
  return enabled.body.recoveryCodes as string[];
}

beforeEach(async () => {
  await resetDb();
  jar.clear();
  process.env.TWO_FACTOR_KEY = KEY;
  const passwordHash = await hashPassword(PASSWORD);
  member = (await prisma.user.create({ data: { email: "member@test.local", username: "member", emailVerifiedAt: new Date(), passwordHash, googleId: "g-member" } })).id;
  admin = (await prisma.user.create({ data: { email: "boss@test.local", username: "boss", role: "ADMIN", emailVerifiedAt: new Date(), passwordHash } })).id;
});
afterEach(() => {
  delete process.env.TWO_FACTOR_KEY;
  delete process.env.SUPER_ADMIN_EMAIL;
  vi.restoreAllMocks();
});

describe("flag off (the default): nothing changes", () => {
  it("sign-in answers exactly as before, even for an account that turned 2FA on", async () => {
    await flag(true);
    await enrol(member);
    await flag(false);
    jar.clear();
    expect(await answer(await login())).toEqual({ status: 200, body: { ok: true } });
    expect([...jar.keys()].sort()).toEqual(["oc_locale", "oc_session"]);
    expect(await prisma.twoFactorChallenge.count()).toBe(0);
  });

  it("the 2FA routes are off, and a moderator without 2FA keeps the moderation tools", async () => {
    await as(member);
    for (const res of [await get(statusRoute as Route, "/api/me/two-factor"), await post(setupRoute as Route, "/api/me/two-factor/setup"), await sendCode("123456")]) {
      expect((await answer(res)).body.error.code).toBe("FEATURE_DISABLED");
    }
    await as(admin);
    expect((await get(overviewRoute as Route, "/api/admin/overview")).status).toBe(200);
  });

  it("a Google account sets its first password from an old session, as before", async () => {
    await prisma.user.update({ where: { id: member }, data: { passwordHash: null } });
    await as(member);
    await prisma.session.updateMany({ data: { createdAt: new Date(Date.now() - 86_400_000) } });
    const res = await passwordRoute(new Request("http://app.test/api/me/password", { method: "PUT", headers, body: JSON.stringify({ password: "another-strong-pass-77" }) }), undefined as never);
    expect(res.status).toBe(200);
  });
});

describe("flag on", () => {
  beforeEach(() => flag(true));

  it("enrolment: a secret as text and otpauth URI, confirmed by a first code; 10 recovery codes; the secret is stored encrypted", async () => {
    await as(member);
    expect((await answer(await get(statusRoute as Route, "/api/me/two-factor"))).body).toMatchObject({ enabled: false, available: true, required: false });
    const setup = (await answer(await setupAs())).body;
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.uri).toBe(`otpauth://totp/OnlyCase:member%40test.local?secret=${setup.secret}&issuer=OnlyCase&algorithm=SHA1&digits=6&period=30`);
    const row = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: member } });
    expect(row.enabledAt).toBeNull();
    expect(Buffer.from(row.secret).includes(base32Decode(setup.secret)!)).toBe(false);
    expect((await secretOf(member)).equals(base32Decode(setup.secret)!)).toBe(true);

    expect(await answer(await post(enableRoute as Route, "/api/me/two-factor/enable", { code: "000000", password: PASSWORD }))).toMatchObject({ status: 400, body: { error: { code: "INVALID_CODE" } } });
    const ok = await answer(await post(enableRoute as Route, "/api/me/two-factor/enable", { code: totp(base32Decode(setup.secret)!, Date.now()), password: PASSWORD }));
    expect(ok.status).toBe(200);
    expect(ok.body.recoveryCodes).toHaveLength(10);
    expect(new Set(ok.body.recoveryCodes).size).toBe(10);
    for (const c of ok.body.recoveryCodes) expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    const stored = await prisma.twoFactorRecoveryCode.findMany({ where: { userId: member } });
    expect(stored.map((r) => r.codeHash).sort()).toEqual(ok.body.recoveryCodes.map(recoveryHash).sort());
    expect((await answer(await get(statusRoute as Route, "/api/me/two-factor"))).body).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });
    // Already on: no second setup over it.
    expect((await answer(await setupAs())).status).toBe(400);
  });

  it("without TWO_FACTOR_KEY, enrolment is refused with a clear error (the rest keeps working)", async () => {
    delete process.env.TWO_FACTOR_KEY;
    await as(member);
    expect((await answer(await get(statusRoute as Route, "/api/me/two-factor"))).body).toMatchObject({ available: false });
    const res = await answer(await setupAs());
    expect(res).toMatchObject({ status: 503, body: { error: { code: "TWO_FACTOR_UNAVAILABLE" } } });
    expect(res.body.error.message).toContain("no encryption key");
    expect((await get(meRoute as Route, "/api/me")).status).toBe(200);
  });

  it("an account without 2FA signs in as before", async () => {
    expect(await answer(await login())).toEqual({ status: 200, body: { ok: true } });
    expect(jar.has("oc_session")).toBe(true);
  });

  it("sign-in with 2FA: the password gives a pending challenge (no session), the code opens the session", async () => {
    await enrol(member);
    jar.clear();
    expect(await answer(await login())).toEqual({ status: 200, body: { twoFactor: true } });
    expect(jar.has("oc_session")).toBe(false);
    expect(jar.get("oc_2fa")).toMatchObject({ path: "/api/auth/two-factor", maxAge: 600 });
    expect(await answer(await sendCode("111111"))).toMatchObject({ status: 400, body: { error: { code: "INVALID_CODE" } } });
    expect(await answer(await sendCode(await nextCode(member)))).toEqual({ status: 200, body: { ok: true } });
    expect(jar.has("oc_session")).toBe(true);
    expect(jar.has("oc_2fa")).toBe(false);
    expect(await prisma.twoFactorChallenge.count()).toBe(0);
    const log = await prisma.connectionLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(log.map((r) => [r.method, r.success, r.reason])).toEqual([["password", false, "INVALID_CODE"], ["password", true, null]]);
  });

  it("the same code never works twice (replay), even within its 30 seconds", async () => {
    await enrol(member);
    const code = await nextCode(member);
    await login();
    expect((await sendCode(code)).status).toBe(200);
    await login();
    expect(await answer(await sendCode(code))).toMatchObject({ status: 400, body: { error: { code: "INVALID_CODE" } } });
  });

  it("accepts the previous, current and next time step only", async () => {
    await enrol(member);
    const secret = await secretOf(member);
    const now = Date.now();
    for (const offset of [-30_000, 0, 30_000]) {
      await forgetStep(member);
      await expect(checkSecondFactor(member, totp(secret, now + offset), twoFactorKeyring(), now)).resolves.toBeUndefined();
    }
    for (const offset of [-60_000, 60_000]) {
      await forgetStep(member);
      await expect(checkSecondFactor(member, totp(secret, now + offset), twoFactorKeyring(), now)).rejects.toMatchObject({ code: "INVALID_CODE" });
    }
    // After the step of `now` was used, an earlier step is refused too.
    await forgetStep(member);
    await checkSecondFactor(member, totp(secret, now), twoFactorKeyring(), now);
    expect((await prisma.twoFactor.findUniqueOrThrow({ where: { userId: member } })).lastStep).toBe(timeStep(now));
    await expect(checkSecondFactor(member, totp(secret, now - 30_000), twoFactorKeyring(), now)).rejects.toMatchObject({ code: "INVALID_CODE" });
  });

  it("a recovery code signs in once, typed in any case with or without its dash", async () => {
    const codes = await enrol(member);
    await login();
    expect((await sendCode(` ${codes[0].toUpperCase().replace("-", "")} `)).status).toBe(200);
    await login();
    expect(await answer(await sendCode(codes[0]))).toMatchObject({ status: 400, body: { error: { code: "INVALID_CODE" } } });
    expect((await sendCode(codes[1])).status).toBe(200);
    await as(member);
    expect((await answer(await get(statusRoute as Route, "/api/me/two-factor"))).body.recoveryCodesLeft).toBe(8);
  });

  it("code attempts are limited per account and per address", async () => {
    await enrol(member);
    await prisma.rateLimitHit.deleteMany(); // the activation's code counted too
    await login();
    for (let i = 0; i < CODE_ATTEMPTS_PER_ACCOUNT; i++) expect((await sendCode("000000", `198.51.100.${i}`)).status).toBe(400);
    expect(await answer(await sendCode(await nextCode(member), "198.51.100.200"))).toMatchObject({ status: 429, body: { error: { code: "RATE_LIMITED" } } });

    await prisma.rateLimitHit.deleteMany();
    const hits = Array.from({ length: 30 }, () => ({ key: `2fa-ip:${IP}` }));
    await prisma.rateLimitHit.createMany({ data: hits });
    expect((await answer(await sendCode(await nextCode(member)))).status).toBe(429);
  });

  it("no pending sign-in (no cookie, expired, already used): Log in again", async () => {
    await enrol(member);
    expect(await answer(await sendCode("123456"))).toMatchObject({ status: 400, body: { error: { code: "INVALID_TOKEN" } } });
    await login();
    await prisma.twoFactorChallenge.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await answer(await sendCode(await nextCode(member)))).body.error.code).toBe("INVALID_TOKEN");
  });

  it("Google sign-in of an account with 2FA goes back to the code step, without a session", async () => {
    await enrol(member);
    jar.clear();
    profile = { sub: "g-member", email: "member@test.local", emailVerified: true, name: "Member" };
    jar.set("oc_oauth", { value: JSON.stringify({ state: "st", verifier: "ver", consent: false }) });
    const res = await googleCallback(new Request("http://app.test/api/auth/google/callback?code=c0de&state=st", { headers }));
    expect(res.headers.get("location")).toBe("http://app.test/?twofactor=1");
    expect(jar.has("oc_session")).toBe(false);
    expect((await sendCode(await nextCode(member))).status).toBe(200);
    expect(jar.has("oc_session")).toBe(true);
    expect((await prisma.connectionLog.findFirstOrThrow({ where: { success: true } })).method).toBe("google");
  });

  it("a member turns it off with a current code", async () => {
    await enrol(member);
    await as(member);
    expect((await post(disableRoute as Route, "/api/me/two-factor/disable", { code: "000000", password: PASSWORD })).status).toBe(400);
    // A valid code alone is not enough: the password too.
    expect(await answer(await post(disableRoute as Route, "/api/me/two-factor/disable", { code: await nextCode(member) }))).toMatchObject({ status: 403, body: { error: { code: "REAUTHENTICATION_REQUIRED" } } });
    expect((await post(disableRoute as Route, "/api/me/two-factor/disable", { code: await nextCode(member), password: PASSWORD })).status).toBe(200);
    expect(await prisma.twoFactor.count()).toBe(0);
    expect(await prisma.twoFactorRecoveryCode.count()).toBe(0);
    jar.clear();
    expect(await answer(await login())).toEqual({ status: 200, body: { ok: true } });
  });

  it("moderators must turn it on to use the moderation routes; their member routes keep working", async () => {
    await as(admin);
    const refused = await answer(await get(overviewRoute as Route, "/api/admin/overview"));
    expect(refused).toMatchObject({ status: 403, body: { error: { code: "TWO_FACTOR_REQUIRED" } } });
    expect(refused.body.error.message).toContain("Account settings");
    expect((await get(meRoute as Route, "/api/me")).status).toBe(200);
    expect((await answer(await get(statusRoute as Route, "/api/me/two-factor"))).body).toMatchObject({ enabled: false, required: true });
    // A member still gets the same 404 as before.
    await as(member);
    expect((await get(overviewRoute as Route, "/api/admin/overview")).status).toBe(404);

    await enrol(admin);
    await as(admin, true);
    expect((await get(overviewRoute as Route, "/api/admin/overview")).status).toBe(200);
  });

  it("the super admin resets a member's 2FA, journaled", async () => {
    process.env.SUPER_ADMIN_EMAIL = "boss@test.local";
    await enrol(member);
    const reset = (id: string) => resetRoute(new Request(`http://app.test/api/admin/users/${id}/two-factor`, { method: "DELETE", headers }), { params: Promise.resolve({ id }) } as never);
    await as(admin, true);
    expect((await answer(await reset(member))).status).toBe(403); // the super admin needs 2FA too (none on the account yet)
    await enrol(admin);
    await as(admin, true);
    expect(await answer(await reset(member))).toEqual({ status: 200, body: { reset: true } });
    expect(await answer(await reset(member))).toEqual({ status: 200, body: { reset: false } });
    expect(await prisma.twoFactor.count({ where: { userId: member } })).toBe(0);
    const entries = await prisma.moderationLog.findMany({ where: { action: "RESET_TWO_FACTOR" } });
    expect(entries.map((e) => [e.adminId, e.targetType, e.targetId, e.targetLabel])).toEqual([[admin, "user", member, "member"]]);
    // Not the super admin: as for any other route, it does not exist.
    await as(member);
    expect((await reset(admin)).status).toBe(404);
  });

  it("the moderation gate is per session: only a session that passed 2FA moderates", async () => {
    // A session opened before the enrolment (stolen, say) is signed out by it; the enrolling session moderates.
    await as(admin);
    const before = jar.get("oc_session")!.value;
    await as(admin);
    const setup = await answer(await setupAs());
    const enabled = await post(enableRoute as Route, "/api/me/two-factor/enable", { code: totp(base32Decode(setup.body.secret)!, Date.now()), password: PASSWORD });
    expect(enabled.status).toBe(200);
    expect((await get(overviewRoute as Route, "/api/admin/overview")).status).toBe(200);
    jar.set("oc_session", { value: before });
    expect((await get(overviewRoute as Route, "/api/admin/overview")).status).toBe(401);
    expect(await prisma.session.count({ where: { userId: admin } })).toBe(1);

    // A session that did not pass the code step (opened while the flag was off, or by a dev shortcut): sign in again.
    await as(admin);
    const refused = await answer(await get(overviewRoute as Route, "/api/admin/overview"));
    expect(refused).toMatchObject({ status: 403, body: { error: { code: "TWO_FACTOR_REQUIRED", message: "Log in again with your two-factor code to use the moderation tools." } } });
    // Through the code step: it moderates.
    jar.clear();
    expect((await answer(await login("boss@test.local"))).body).toEqual({ twoFactor: true });
    expect((await sendCode(await nextCode(admin))).status).toBe(200);
    expect((await get(overviewRoute as Route, "/api/admin/overview")).status).toBe(200);
    // 2FA reset (or turned off): no session of the account moderates until it is on again.
    await prisma.twoFactor.deleteMany({ where: { userId: admin } });
    expect((await answer(await get(overviewRoute as Route, "/api/admin/overview"))).body.error.code).toBe("TWO_FACTOR_REQUIRED");
  });

  it("someone with a moderator's session but not the password can't enrol their own 2FA", async () => {
    await as(admin);
    for (const body of [undefined, { password: "wrong-password-0" }]) {
      expect(await answer(await post(setupRoute as Route, "/api/me/two-factor/setup", body ?? {}))).toMatchObject({ status: 403, body: { error: { code: "REAUTHENTICATION_REQUIRED", message: "Incorrect password." } } });
    }
    // Setup done with the password: the activation needs it again.
    const setup = await answer(await setupAs());
    const code = totp(base32Decode(setup.body.secret)!, Date.now());
    expect((await answer(await post(enableRoute as Route, "/api/me/two-factor/enable", { code }))).body.error.code).toBe("REAUTHENTICATION_REQUIRED");
    expect((await prisma.twoFactor.findUniqueOrThrow({ where: { userId: admin } })).enabledAt).toBeNull();
  });

  it("an account without a password (Google) needs a session opened less than 10 minutes ago", async () => {
    await prisma.user.update({ where: { id: member }, data: { passwordHash: null } });
    await as(member);
    await prisma.session.updateMany({ data: { createdAt: new Date(Date.now() - REAUTH_WINDOW_MS - 1000) } });
    const stale = await answer(await post(setupRoute as Route, "/api/me/two-factor/setup", {}));
    expect(stale).toMatchObject({ status: 403, body: { error: { code: "REAUTHENTICATION_REQUIRED" } } });
    expect(stale.body.error.message).toContain("log in again");
    await as(member);
    const setup = await answer(await post(setupRoute as Route, "/api/me/two-factor/setup", {}));
    expect(setup.status).toBe(200);
    expect((await post(enableRoute as Route, "/api/me/two-factor/enable", { code: totp(base32Decode(setup.body.secret)!, Date.now()) })).status).toBe(200);
  });

  it("a moderator session without 2FA sees what a member sees (every mayModerate check)", async () => {
    await as(admin);
    const locked = (await getCurrentUser())!;
    expect(locked.twoFactorLocked).toBe(true);
    expect(mayModerate(locked)).toBe(false);
    expect(hiddenInReview("IN_REVIEW", member, locked)).toBe(true);
    await enrol(admin);
    await as(admin, true);
    const verified = (await getCurrentUser())!;
    expect(mayModerate(verified)).toBe(true);
    expect(hiddenInReview("IN_REVIEW", member, verified)).toBe(false);
    // Flag off: nothing is read, the moderator moderates.
    await flag(false);
    await as(admin);
    expect(mayModerate((await getCurrentUser())!)).toBe(true);
  });

  it("the setup never overwrites an enabled secret, and one first code activates once", async () => {
    await enrol(member);
    const before = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: member } });
    await expect(startEnrolment({ id: member, email: "member@test.local" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const after = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: member } });
    expect(Buffer.from(after.secret).equals(Buffer.from(before.secret))).toBe(true);
    expect(after.enabledAt).toEqual(before.enabledAt);

    // Two activations racing with the same code: exactly one wins.
    const { secret } = await startEnrolment({ id: admin, email: "boss@test.local" });
    const code = totp(base32Decode(secret)!, Date.now());
    const results = await Promise.allSettled([confirmEnrolment(admin, code, null), confirmEnrolment(admin, code, null)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.twoFactorRecoveryCode.count({ where: { userId: admin } })).toBe(10);
  });

  it("code attempts are also capped per day (30), with the same error", async () => {
    await enrol(member);
    await prisma.rateLimitHit.deleteMany();
    await prisma.rateLimitHit.createMany({ data: Array.from({ length: CODE_ATTEMPTS_PER_ACCOUNT_PER_DAY }, () => ({ key: `2fa-day:${member}`, at: new Date(Date.now() - 3_600_000) })) });
    await login();
    expect(await answer(await sendCode(await nextCode(member), "198.51.100.7"))).toMatchObject({ status: 429, body: { error: { code: "RATE_LIMITED" } } });
  });

  it("the first password of a Google account needs a recent sign-in (else it would unlock the 2FA settings)", async () => {
    await prisma.user.update({ where: { id: member }, data: { passwordHash: null } });
    const setPassword = () => passwordRoute(new Request("http://app.test/api/me/password", { method: "PUT", headers, body: JSON.stringify({ password: "another-strong-pass-77" }) }), undefined as never);
    await as(member);
    await prisma.session.updateMany({ data: { createdAt: new Date(Date.now() - REAUTH_WINDOW_MS - 1000) } });
    expect(await answer(await setPassword())).toMatchObject({ status: 403, body: { error: { code: "REAUTHENTICATION_REQUIRED" } } });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: member } })).passwordHash).toBeNull();
    await as(member);
    expect((await setPassword()).status).toBe(200);
  });

  it("a password change keeps the session's two-factor mark: the moderator keeps moderating", async () => {
    await enrol(admin);
    await as(admin, true);
    const res = await passwordRoute(new Request("http://app.test/api/me/password", { method: "PUT", headers, body: JSON.stringify({ current: PASSWORD, password: "another-strong-pass-77" }) }), undefined as never);
    expect(res.status).toBe(200);
    expect((await prisma.session.findFirstOrThrow({ where: { userId: admin } })).twoFactorAt).not.toBeNull();
    expect((await get(overviewRoute as Route, "/api/admin/overview")).status).toBe(200);
  });
});
