import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { settleBackground } from "./background";
import { login, loginWithGoogle, register, requestPasswordReset, resendVerification, resetPassword, verifyEmail } from "./accounts";
import { prisma } from "./db";
import { createSession, findSessionUser } from "./session";

const sent: { to: string; text: string }[] = [];
vi.mock("./mail", () => ({
  appUrl: () => "http://app.test",
  mails: {
    verify: (to: string, link: string) => ({ to, subject: "v", text: link }),
    reset: (to: string, link: string) => ({ to, subject: "r", text: link }),
  },
  sendMail: async (m: { to: string; text: string }) => { sent.push(m); },
}));

const tokenOf = (i = sent.length - 1) => new URL(sent[i].text).searchParams.get("token") ?? sent[i].text.split("reset=")[1];
const signup = { email: "Fan@Test.local", username: "fan", password: "a-strong-password", acceptTerms: true, adult: true };

beforeEach(async () => {
  await resetDb();
  // Open sign-up (the private beta and its invitations are tested in beta.test.ts).
  await prisma.featureFlag.create({ data: { key: "beta", enabled: false } });
  sent.length = 0;
});

describe("sign-up and email verification", () => {
  it("creates an unverified account, sends a link, and refuses sign-in until the email is verified", async () => {
    await register(signup);
    await settleBackground();
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("fan@test.local");
    const u = await prisma.user.findUniqueOrThrow({ where: { email: "fan@test.local" } });
    expect(u.emailVerifiedAt).toBeNull();
    expect(u.passwordHash).not.toContain("a-strong-password");
    await expect(login("fan@test.local", signup.password)).rejects.toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    await expect(login("fan@test.local", "wrong-password")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
  });

  it("the link verifies the address (and adulthood in mock mode), only once", async () => {
    await register(signup);
    await settleBackground();
    const t = tokenOf();
    await verifyEmail(t);
    const u = await login("FAN@test.local", signup.password);
    expect(u.emailVerifiedAt).not.toBeNull();
    expect(u.ageVerifiedAt).not.toBeNull();
    await expect(verifyEmail(t)).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("requires age and terms, a strong password and a free username", async () => {
    await expect(register({ ...signup, adult: false })).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    await expect(register({ ...signup, password: "short" })).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    await register(signup);
    await settleBackground();
    await expect(register({ ...signup, email: "other@test.local" })).rejects.toMatchObject({ code: "USERNAME_TAKEN" });
  });

  it("a second sign-up with the same address reveals nothing and resends the link if unverified", async () => {
    await register(signup);
    await settleBackground();
    await register({ ...signup, username: "other" });
    await settleBackground();
    expect(sent).toHaveLength(2);
    expect(await prisma.user.count()).toBe(1);
    await resendVerification("fan@test.local");
    await settleBackground();
    expect(sent).toHaveLength(3);
    await expect(verifyEmail(tokenOf(0))).rejects.toMatchObject({ code: "INVALID_TOKEN" }); // the old link is replaced
  });
});

describe("forgot password", () => {
  it("resets the password, signs out sessions and only emails verified addresses", async () => {
    await register(signup);
    await settleBackground();
    await requestPasswordReset("fan@test.local");
    await settleBackground();
    expect(sent).toHaveLength(1); // unverified: only the verification email was sent
    await verifyEmail(tokenOf());
    const u = await prisma.user.findUniqueOrThrow({ where: { email: "fan@test.local" } });
    const { token } = await createSession(u.id);

    await requestPasswordReset("fan@test.local");

    await settleBackground();
    await resetPassword(tokenOf(), "new-password-ok");
    expect(await findSessionUser(token)).toBeNull();
    await expect(login("fan@test.local", signup.password)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await login("fan@test.local", "new-password-ok");
    await requestPasswordReset("unknown@test.local");
    await settleBackground();
    expect(sent).toHaveLength(2); // sign-up + reset, nothing for the unknown address
  });
});

describe("Google", () => {
  const g = { sub: "g-1", email: "newuser@test.local", emailVerified: true, name: "New User" };

  it("creates an already-verified account, only with consent", async () => {
    await expect(loginWithGoogle(g, false)).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });
    const u = await loginWithGoogle(g, true);
    expect(u.emailVerifiedAt).not.toBeNull();
    expect(u.passwordHash).toBeNull();
    expect(u.username).toMatch(/^newuser/);
    expect((await loginWithGoogle(g, false)).id).toBe(u.id); // sign back in without consent
  });

  it("refuses an unverified Google address", async () => {
    await expect(loginWithGoogle({ ...g, emailVerified: false }, true)).rejects.toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  });

  it("links an existing account; a never-verified password is invalidated (anti account takeover)", async () => {
    await register({ ...signup, email: "newuser@test.local" }); // unverified sign-up by a third party
    const u = await loginWithGoogle(g, false);
    expect(u.googleId).toBe("g-1");
    expect(u.emailVerifiedAt).not.toBeNull();
    expect(u.passwordHash).toBeNull();
    await expect(login("newuser@test.local", signup.password)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
  });

  it("a verified account keeps its password when Google is linked", async () => {
    await register({ ...signup, email: "newuser@test.local" });
    await settleBackground();
    await verifyEmail(tokenOf());
    const u = await loginWithGoogle(g, false);
    expect(u.passwordHash).not.toBeNull();
    await login("newuser@test.local", signup.password);
  });
});
