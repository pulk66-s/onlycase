import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { settleBackground } from "./background";
import { deleteAccount } from "./account-deletion";
import { login, loginWithGoogle, register } from "./accounts";
import { decideAccessRequest, invitation, listAccessRequests, requestAccess } from "./access-requests";
import { type ApiScope, authenticateBearer, createApiToken, requireAdminWriter } from "./api-tokens";
import { betaCounts, feedbackFeed, listFeedback, sendFeedback, setFeedbackStatus } from "./beta";
import { prisma } from "./db";
import { setFlag } from "./flags";
import { exportUserData } from "./profile";
import { createUser } from "./users";

const sent: { to: string; subject: string; text: string }[] = [];
vi.mock("./mail", () => ({
  appUrl: () => "http://app.test",
  mails: {
    verify: (to: string, link: string) => ({ to, subject: "verify", text: link }),
    accessApproved: (to: string, name: string, link: string) => ({ to, subject: "approved", text: `${name} ${link}` }),
    accessRejected: (to: string, name: string) => ({ to, subject: "rejected", text: name }),
    betaWelcome: (to: string) => ({ to, subject: "welcome", text: "" }),
  },
  sendMail: async (m: { to: string; subject: string; text: string }) => { sent.push(m); },
}));

const welcomed = (to: string) => vi.waitFor(() => expect(sent.filter((m) => m.to === to && m.subject === "welcome")).toHaveLength(1));
const inviteOf = (to: string) => new URL(sent.filter((m) => m.to === to && m.subject === "approved").at(-1)!.text.split(" ").at(-1)!).searchParams.get("invite")!;
const ask = { firstName: "Jeanne", lastName: "Martin", username: "jeanne_m", creator: false, message: null, email: "Jeanne@Test.local" };
const account = { email: "", username: "jeanne", password: "a-strong-password", acceptTerms: true, adult: true };
let adminId: string;
const requestId = async (email = "jeanne@test.local") => (await prisma.accessRequest.findUniqueOrThrow({ where: { email } })).id;

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  adminId = (await createUser({ email: "admin@test.local", username: "admin" })).id;
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
});

const approveAccess = (admin: string, id: string) => decideAccessRequest(id, true, admin);
const rejectAccess = (admin: string, id: string) => decideAccessRequest(id, false, admin);

describe("private beta: access requests", () => {
  it("queues a request, then an approval emails a one-time link that creates a verified account", async () => {
    await requestAccess(ask);
    expect(await listAccessRequests("PENDING")).toMatchObject([{ firstName: "Jeanne", lastName: "Martin", username: "jeanne_m", email: "jeanne@test.local" }]);
    expect(await betaCounts()).toEqual({ accessRequests: 1, feedback: 0 });

    // Not approved yet: sign-up is closed.
    await expect(register({ ...account, email: "jeanne@test.local" })).rejects.toMatchObject({ code: "ACCESS_NOT_GRANTED" });

    await approveAccess(adminId, await requestId());
    const token = inviteOf("jeanne@test.local");
    expect(await invitation(token)).toEqual({ email: "jeanne@test.local", firstName: "Jeanne", username: "jeanne_m" });

    const userId = await register({ ...account, email: "someone-else@test.local", inviteToken: token });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId! } });
    expect(user.email).toBe("jeanne@test.local"); // the invited address, whatever was typed
    expect(user.emailVerifiedAt).not.toBeNull();
    await expect(login("jeanne@test.local", account.password)).resolves.toMatchObject({ id: userId });
    await welcomed("jeanne@test.local");

    // Used up: the link can't create a second account.
    expect(await invitation(token)).toBeNull();
    await expect(register({ ...account, username: "jeanne2", inviteToken: token })).rejects.toMatchObject({ code: "INVALID_TOKEN" });
    expect(await listAccessRequests("APPROVED")).toMatchObject([{ registered: true, decidedBy: "admin" }]);
    expect((await prisma.moderationLog.findFirstOrThrow({ where: { action: "APPROVE_ACCESS" } })).targetLabel).toContain("jeanne@test.local");
  });

  it("keeps the invitation when the username is taken, and refuses an expired one", async () => {
    await createUser({ email: "x@test.local", username: "jeanne" });
    await requestAccess(ask);
    await approveAccess(adminId, await requestId());
    const token = inviteOf("jeanne@test.local");
    await expect(register({ ...account, inviteToken: token })).rejects.toMatchObject({ code: "USERNAME_TAKEN" });
    expect(await invitation(token)).not.toBeNull();

    await prisma.accessRequest.update({ where: { id: await requestId() }, data: { inviteExpiresAt: new Date(Date.now() - 1000) } });
    await expect(register({ ...account, username: "jeanne_m", inviteToken: token })).rejects.toMatchObject({ code: "INVALID_TOKEN" });
    expect(await listAccessRequests("APPROVED")).toMatchObject([{ inviteExpired: true }]);
    // Sending it again issues a new link; the old one stays dead.
    await approveAccess(adminId, await requestId());
    const fresh = inviteOf("jeanne@test.local");
    expect(fresh).not.toBe(token);
    await expect(register({ ...account, username: "jeanne_m", inviteToken: fresh })).resolves.toBeTruthy();
    await settleBackground();
  });

  it("answers the same way for members and repeat requests, and emails a polite refusal", async () => {
    await createUser({ email: "member@test.local", username: "member" });
    await requestAccess({ ...ask, email: "member@test.local" });
    await requestAccess(ask);
    await requestAccess({ ...ask, firstName: "Other" });
    expect(await listAccessRequests("PENDING")).toMatchObject([{ email: "jeanne@test.local", firstName: "Other" }]);

    await rejectAccess(adminId, await requestId());
    expect(sent.at(-1)).toMatchObject({ to: "jeanne@test.local", subject: "rejected" });
    expect(await listAccessRequests("PENDING")).toEqual([]);
    expect((await prisma.moderationLog.findFirstOrThrow({ where: { action: "REJECT_ACCESS" } })).adminId).toBe(adminId);
  });

  it("lets an approved address (and only it) sign up with Google", async () => {
    const google = (email: string, sub: string) => ({ sub, email, emailVerified: true, name: "Jeanne" });
    await expect(loginWithGoogle(google("jeanne@test.local", "g1"), true)).rejects.toMatchObject({ code: "ACCESS_NOT_GRANTED" });
    await requestAccess(ask);
    await approveAccess(adminId, await requestId());
    const user = await loginWithGoogle(google("jeanne@test.local", "g1"), true);
    expect(await listAccessRequests("APPROVED")).toMatchObject([{ registered: true }]);
    expect((await prisma.accessRequest.findUniqueOrThrow({ where: { email: "jeanne@test.local" } })).userId).toBe(user.id);
    await welcomed("jeanne@test.local");
    await expect(loginWithGoogle(google("stranger@test.local", "g2"), true)).rejects.toMatchObject({ code: "ACCESS_NOT_GRANTED" });
  });

  it("opens sign-up to everyone again when the beta is switched off", async () => {
    await setFlag(adminId, "beta", false);
    await expect(register({ ...account, email: "free@test.local" })).resolves.toBeNull();
    await settleBackground();
    expect(sent.at(-1)).toMatchObject({ to: "free@test.local", subject: "verify" });
    await new Promise((r) => setTimeout(r, 50));
    expect(sent.filter((m) => m.subject === "welcome")).toEqual([]); // the welcome email is for the closed beta only
  });

  it("erases the request on account deletion and includes it in the data export", async () => {
    await requestAccess(ask);
    await approveAccess(adminId, await requestId());
    const userId = (await register({ ...account, inviteToken: inviteOf("jeanne@test.local") }))!;
    await sendFeedback(userId, { kind: "IDEA", message: "More collections" });
    const data = await exportUserData(userId);
    expect(data.betaAccessRequest).toMatchObject({ firstName: "Jeanne", lastName: "Martin" });
    expect(data.feedback).toMatchObject([{ kind: "IDEA", message: "More collections" }]);
    await deleteAccount(userId, account.password);
    expect(await prisma.accessRequest.count()).toBe(0);
    expect(await prisma.feedback.count()).toBe(0);
  });
});

describe("beta feedback", () => {
  it("records feedback with its context, and moderators handle or reopen it", async () => {
    const member = (await createUser({ email: "m@test.local", username: "member" })).id;
    await expect(sendFeedback(member, { kind: "BUG", message: "   " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(sendFeedback(member, { kind: "BUG", message: "x".repeat(2001) })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await sendFeedback(member, { kind: "BUG", message: " The ×10 button does nothing ", page: "explore · case:golden", userAgent: "Firefox" });
    const [f] = await listFeedback("OPEN");
    expect(f).toMatchObject({ kind: "BUG", message: "The ×10 button does nothing", page: "explore · case:golden", userAgent: "Firefox", from: "member" });
    expect((await betaCounts()).feedback).toBe(1);

    await setFeedbackStatus(adminId, f.id, "RESOLVED");
    expect(await listFeedback("OPEN")).toEqual([]);
    expect(await listFeedback("RESOLVED")).toMatchObject([{ resolvedBy: "admin" }]);
    await setFeedbackStatus(adminId, f.id, "OPEN");
    expect(await listFeedback("OPEN")).toMatchObject([{ resolvedAt: null }]);
    await expect(setFeedbackStatus(adminId, "nope", "OPEN")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("feeds an admin:read token every feedback since a date (inclusive), oldest first", async () => {
    const verified = (email: string, username: string, role: "USER" | "ADMIN") =>
      createUser({ email, username }).then((u) => prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date(), role } }));
    const boss = await verified("boss@test.local", "boss", "ADMIN"), member = await verified("m@test.local", "member", "USER");
    const at = (s: string) => new Date(`2026-11-10T10:00:${s}Z`);
    for (const [message, createdAt] of [["second", at("02")], ["first", at("01")], ["third", at("03")]] as const) {
      await prisma.feedback.create({ data: { userId: member.id, kind: "BUG", message, createdAt } });
    }
    const caller = (id: string, scopes: ApiScope[]) => createApiToken(id, { name: "my_world", scopes }).then((t) => authenticateBearer(`Bearer ${t.token}`));

    const admin = await caller(boss.id, ["admin:read"]);
    expect((await feedbackFeed(admin, new Date(0))).map((f) => f.message)).toEqual(["first", "second", "third"]);
    const feed = await feedbackFeed(admin, at("02"));
    expect(feed.map((f) => f.message)).toEqual(["second", "third"]);
    expect(feed[0]).toEqual({
      id: expect.any(String), kind: "BUG", message: "second", page: null, status: "OPEN", from: "member",
      createdAt: "2026-11-10T10:00:02.000Z", url: expect.stringMatching(/\/#admin=feedback$/),
    });

    await expect(feedbackFeed(await caller(boss.id, ["read"]), new Date(0))).rejects.toMatchObject({ code: "NOT_FOUND" });
    // A moderator demoted after making the token loses the feed.
    const t = await createApiToken(boss.id, { name: "old", scopes: ["admin:read"] });
    await prisma.user.update({ where: { id: boss.id }, data: { role: "USER" } });
    await expect(feedbackFeed(await authenticateBearer(`Bearer ${t.token}`), new Date(0))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lets an admin:write token change a status, and nothing else", async () => {
    const verified = (email: string, username: string, role: "USER" | "ADMIN") =>
      createUser({ email, username }).then((u) => prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date(), role } }));
    const boss = await verified("boss@test.local", "boss", "ADMIN"), member = await verified("m@test.local", "member", "USER");
    const session = async () => { throw new Error("the session is not read when a token is given"); };
    const bearer = (scopes: ApiScope[], id = boss.id) => createApiToken(id, { name: "my_world", scopes }).then((t) => `Bearer ${t.token}`);

    const writer = await requireAdminWriter(await bearer(["read", "admin:read", "admin:write"]), session);
    expect(writer.id).toBe(boss.id);
    await expect(requireAdminWriter(await bearer(["read", "admin:read"]), session)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(requireAdminWriter("Bearer oc_pat_nope", session)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect(createApiToken(member.id, { name: "x", scopes: ["admin:write"] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    // No header: the moderator's session decides, as before.
    expect(await requireAdminWriter(null, async () => member)).toBe(member);
    // A moderator demoted after making the token loses the write scope.
    const header = await bearer(["admin:write"]);
    await prisma.user.update({ where: { id: boss.id }, data: { role: "USER" } });
    await expect(requireAdminWriter(header, session)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
