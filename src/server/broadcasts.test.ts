import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { richText } from "./broadcast-email";
import { audienceCounts, broadcastRecipients, createBroadcast, deliverBroadcast, listBroadcasts, searchRecipients, sendBroadcastTest } from "./broadcasts";
import { prisma } from "./db";
import { recordEmail } from "./email-log";

const sent = vi.hoisted(() => [] as { to: string; subject: string; text: string; html?: string }[]);
vi.mock("./mail", async (orig) => ({
  ...(await orig<typeof import("./mail")>()),
  sendMail: vi.fn(async (m: { to: string; kind: string; subject: string; text: string; html?: string }) => {
    if (m.to === "broken@x.fr") {
      await recordEmail({ to: m.to, kind: m.kind, subject: m.subject, status: "FAILED", error: "mailbox unavailable" });
      throw new Error("mailbox unavailable");
    }
    await recordEmail({ to: m.to, kind: m.kind, subject: m.subject, status: "SENT" });
    sent.push(m);
  }),
}));

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
});

const verified = new Date();
async function member(username: string, extra: Record<string, unknown> = {}) {
  return prisma.user.create({ data: { email: `${username}@x.fr`, username, emailVerifiedAt: verified, ...extra } });
}

async function population() {
  const admin = await member("boss", { role: "ADMIN" });
  const alice = await member("alice", { locale: "fr" });
  const bob = await member("bob");
  const maker = await member("maker", { role: "CREATOR" });
  await prisma.creator.create({ data: { userId: maker.id, handle: "maker", displayName: "Maker" } });
  await member("banned", { bannedAt: new Date() });
  await member("gone", { deletedAt: new Date() });
  await member("unverified", { emailVerifiedAt: null });
  await prisma.user.create({ data: { email: "luna1@onlycase.local", username: "luna1", emailVerifiedAt: verified } });
  return { admin, alice, bob, maker };
}

describe("broadcast emails", () => {
  it("reaches only verified, active, real accounts", async () => {
    await population();
    expect(await audienceCounts()).toEqual({ all: 4, creators: 1 });
    expect((await searchRecipients("")).map((u) => u.username).sort()).toEqual(["alice", "bob", "boss", "maker"]);
  });

  it("sends a personalized copy to every member and keeps the counters", async () => {
    const { admin } = await population();
    const { broadcast, recipients } = await createBroadcast(admin.id, { subject: "Hi {username}", body: "Hello {username}, see https://onlycase.fr/news.", audience: "ALL" });
    expect(recipients).toHaveLength(4);
    expect(await deliverBroadcast(broadcast.id, broadcast, recipients)).toEqual({ sent: 4, failed: 0 });
    const alice = sent.find((m) => m.to === "alice@x.fr")!;
    expect(alice.subject).toBe("Hi alice");
    expect(alice.text).toContain("Hello alice, see https://onlycase.fr/news.");
    expect(alice.text).toContain("Vous recevez cet e-mail"); // footer in the member's language
    expect(alice.html).toContain('<a href="https://onlycase.fr/news"');
    const [row] = await listBroadcasts();
    expect(row).toMatchObject({ status: "SENT", recipientCount: 4, sentCount: 4, failedCount: 0, by: "boss" });
    expect(await prisma.moderationLog.count({ where: { action: "SEND_BROADCAST" } })).toBe(1);
  });

  it("sends to the creators, or to the hand-picked members only (skipping the unreachable ones)", async () => {
    const { admin, bob } = await population();
    const creators = await createBroadcast(admin.id, { subject: "S", body: "B", audience: "CREATORS" });
    expect(creators.recipients.map((r) => r.username)).toEqual(["maker"]);
    await deliverBroadcast(creators.broadcast.id, creators.broadcast, creators.recipients);
    const banned = await prisma.user.findUniqueOrThrow({ where: { username: "banned" } });
    const picked = await createBroadcast(admin.id, { subject: "S", body: "B", audience: "SELECTED", userIds: [bob.id, banned.id, bob.id] });
    expect(picked.recipients.map((r) => r.username)).toEqual(["bob"]);
  });

  it("counts the failures without stopping", async () => {
    const admin = await member("boss", { role: "ADMIN" });
    await member("broken");
    await member("ok");
    const { broadcast, recipients } = await createBroadcast(admin.id, { subject: "S", body: "B", audience: "ALL" });
    expect(await deliverBroadcast(broadcast.id, broadcast, recipients)).toEqual({ sent: 2, failed: 1 });
    expect((await listBroadcasts())[0]).toMatchObject({ sentCount: 2, failedCount: 1 });
  });

  it("lists who each broadcast went to, from the email log", async () => {
    const admin = await member("boss", { role: "ADMIN" });
    await member("broken");
    await member("ok");
    const first = await createBroadcast(admin.id, { subject: "First", body: "B", audience: "ALL" });
    await deliverBroadcast(first.broadcast.id, first.broadcast, first.recipients);
    await sendBroadcastTest(admin, { subject: "Test", body: "B", audience: "ALL" });
    const second = await createBroadcast(admin.id, { subject: "Second", body: "B", audience: "SELECTED", userIds: [admin.id] });
    await deliverBroadcast(second.broadcast.id, second.broadcast, second.recipients);
    const list = await broadcastRecipients(first.broadcast.id);
    expect(list.map((r) => [r.username, r.status])).toEqual([["boss", "SENT"], ["broken", "FAILED"], ["ok", "SENT"]]);
    expect(list[1].error).toBe("mailbox unavailable");
    expect((await broadcastRecipients(second.broadcast.id)).map((r) => r.to)).toEqual(["boss@x.fr"]);
    await expect(broadcastRecipients("nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses an empty message, an empty selection, and a second broadcast while one is sending", async () => {
    const { admin } = await population();
    await expect(createBroadcast(admin.id, { subject: " ", body: "B", audience: "ALL" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(createBroadcast(admin.id, { subject: "S", body: "B", audience: "SELECTED", userIds: [] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await createBroadcast(admin.id, { subject: "S", body: "B", audience: "ALL" });
    await expect(createBroadcast(admin.id, { subject: "S2", body: "B", audience: "ALL" })).rejects.toMatchObject({ code: "BROADCAST_IN_PROGRESS" });
  });

  it("sends an HTML email as written, with the username escaped and a plain-text part made from it", async () => {
    const { admin } = await population();
    await prisma.user.updateMany({ where: { username: "alice" }, data: { username: "a<li>ce" } });
    const body = '<html><head><style>p{color:red}</style></head><body><div style="display:none">preheader</div><p>Bonjour {username} &amp; merci</p><a href="https://onlycase.fr/aide">Le guide</a></body></html>';
    const { broadcast, recipients } = await createBroadcast(admin.id, { subject: "News", body, html: true, audience: "ALL" });
    expect(broadcast.html).toBe(true);
    await deliverBroadcast(broadcast.id, broadcast, recipients);
    const alice = sent.find((m) => m.to === "alice@x.fr")!;
    expect(alice.html).toContain("<p>Bonjour a&lt;li&gt;ce &amp; merci</p>");
    expect(alice.html).not.toContain("Vous recevez"); // no frame of ours around it
    expect(alice.text).toMatch(/^Bonjour a<li>ce & merci\nLe guide \(https:\/\/onlycase\.fr\/aide\)\n\n--\n/);
    expect((await listBroadcasts())[0]).toMatchObject({ html: true });
  });

  it("sends a test to the admin only, without recording anything", async () => {
    const { admin } = await population();
    await sendBroadcastTest(admin, { subject: "Hi {username}", body: "B", audience: "SELECTED" });
    expect(sent.map((m) => [m.to, m.subject])).toEqual([["boss@x.fr", "Hi boss"]]);
    expect(await prisma.broadcast.count()).toBe(0);
  });

  it("escapes the text and only links real URLs", () => {
    expect(richText('<b>"Hi"</b> https://a.fr/x?y=1&z=2.\nbye')).toBe(
      '&lt;b&gt;&quot;Hi&quot;&lt;/b&gt; <a href="https://a.fr/x?y=1&amp;z=2" style="color:#0a84c6">https://a.fr/x?y=1&amp;z=2</a>.<br>bye',
    );
  });
});
