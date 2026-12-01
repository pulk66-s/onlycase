import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { richText } from "./broadcast-email";
import { audienceCounts, broadcastRecipients, createBroadcast, deliverBroadcast, listBroadcasts, resumeBroadcasts, searchRecipients, sendBroadcastTest } from "./broadcasts";
import { prisma } from "./db";
import { recordEmail } from "./email-log";

const sent = vi.hoisted(() => [] as { to: string; subject: string; text: string; html?: string }[]);
/** A copy to slow@x.fr waits until the test opens this gate (an SMTP server taking minutes). */
const slow = vi.hoisted(() => ({ gate: Promise.resolve(), started: false }));
vi.mock("./mail", async (orig) => ({
  ...(await orig<typeof import("./mail")>()),
  sendMail: vi.fn(async (m: { to: string; kind: string; subject: string; text: string; html?: string }) => {
    if (m.to === "slow@x.fr") {
      slow.started = true;
      await slow.gate;
    }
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
    expect(await deliverBroadcast(broadcast.id)).toEqual({ sent: 4, failed: 0, finished: true });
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
    await deliverBroadcast(creators.broadcast.id);
    const banned = await prisma.user.findUniqueOrThrow({ where: { username: "banned" } });
    const picked = await createBroadcast(admin.id, { subject: "S", body: "B", audience: "SELECTED", userIds: [bob.id, banned.id, bob.id] });
    expect(picked.recipients.map((r) => r.username)).toEqual(["bob"]);
  });

  it("counts the failures without stopping", async () => {
    const admin = await member("boss", { role: "ADMIN" });
    await member("broken");
    await member("ok");
    const { broadcast } = await createBroadcast(admin.id, { subject: "S", body: "B", audience: "ALL" });
    expect(await deliverBroadcast(broadcast.id)).toEqual({ sent: 2, failed: 1, finished: true });
    expect((await listBroadcasts())[0]).toMatchObject({ sentCount: 2, failedCount: 1 });
  });

  it("lists who each broadcast went to, from the email log", async () => {
    const admin = await member("boss", { role: "ADMIN" });
    await member("broken");
    await member("ok");
    const first = await createBroadcast(admin.id, { subject: "First", body: "B", audience: "ALL" });
    await deliverBroadcast(first.broadcast.id);
    await sendBroadcastTest(admin, { subject: "Test", body: "B", audience: "ALL" });
    const second = await createBroadcast(admin.id, { subject: "Second", body: "B", audience: "SELECTED", userIds: [admin.id] });
    await deliverBroadcast(second.broadcast.id);
    const list = await broadcastRecipients(first.broadcast.id);
    expect(list.map((r) => [r.username, r.status])).toEqual([["boss", "SENT"], ["broken", "FAILED"], ["ok", "SENT"]]);
    expect(list[1].error).toBe("mailbox unavailable");
    expect((await broadcastRecipients(second.broadcast.id)).map((r) => r.to)).toEqual(["boss@x.fr"]);
    await expect(broadcastRecipients("nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("stops between two copies when the server stops, and resumes after the restart without mailing anyone twice", async () => {
    const { admin } = await population();
    const { broadcast } = await createBroadcast(admin.id, { subject: "S", body: "B", audience: "ALL" });
    expect(await deliverBroadcast(broadcast.id, { stopping: () => sent.length >= 2 })).toEqual({ sent: 2, failed: 0, finished: false });
    expect((await listBroadcasts())[0]).toMatchObject({ status: "SENDING", sentCount: 2 });

    // Just restarted: the cut delivery took a copy less than a minute ago, so it is left alone for now.
    expect(await resumeBroadcasts()).toBe(0);
    // A minute later it is idle and picked up again.
    const earlier = new Date(Date.now() - 2 * 60_000);
    await prisma.broadcast.update({ where: { id: broadcast.id }, data: { createdAt: earlier } });
    await prisma.broadcastRecipient.updateMany({ where: { broadcastId: broadcast.id }, data: { claimedAt: earlier } });
    expect(await resumeBroadcasts()).toBe(1);

    expect(sent.map((m) => m.to).sort()).toEqual(["alice@x.fr", "bob@x.fr", "boss@x.fr", "maker@x.fr"]);
    expect((await listBroadcasts())[0]).toMatchObject({ status: "SENT", sentCount: 4, failedCount: 0 });
    expect(await prisma.broadcastRecipient.count()).toBe(0); // dropped once SENT
    expect(await resumeBroadcasts()).toBe(0);
  });

  it("never mails a copy twice when two deliveries run at once", async () => {
    const { admin } = await population();
    const { broadcast } = await createBroadcast(admin.id, { subject: "S", body: "B", audience: "ALL" });
    const results = await Promise.all([deliverBroadcast(broadcast.id), deliverBroadcast(broadcast.id)]);
    expect(sent.map((m) => m.to).sort()).toEqual(["alice@x.fr", "bob@x.fr", "boss@x.fr", "maker@x.fr"]);
    expect(results.some((r) => r.finished)).toBe(true);
    expect((await listBroadcasts())[0]).toMatchObject({ status: "SENT", sentCount: 4, failedCount: 0 });
  });

  it("counts as failed, without resending, a copy cut mid-send by a crash, and a member banned before their turn", async () => {
    const { admin, alice, bob } = await population();
    const { broadcast } = await createBroadcast(admin.id, { subject: "S", body: "B", audience: "ALL" });
    // The process died while mailing alice: her row stayed SENDING.
    const longAgo = new Date(Date.now() - 10 * 60_000);
    await prisma.broadcastRecipient.update({ where: { broadcastId_userId: { broadcastId: broadcast.id, userId: alice.id } }, data: { status: "SENDING", claimedAt: longAgo } });
    await prisma.user.update({ where: { id: bob.id }, data: { bannedAt: new Date() } });
    expect(await deliverBroadcast(broadcast.id)).toEqual({ sent: 2, failed: 2, finished: true });
    expect(sent.map((m) => m.to).sort()).toEqual(["boss@x.fr", "maker@x.fr"]);
  });

  it("keeps a slow copy's claim fresh, so no second delivery starts while it is being mailed", async () => {
    const admin = await member("boss", { role: "ADMIN" });
    await member("slow");
    await member("ok");
    let open!: () => void;
    slow.gate = new Promise<void>((r) => (open = r));
    slow.started = false;
    const { broadcast } = await createBroadcast(admin.id, { subject: "S", body: "B", audience: "ALL" });
    const delivery = deliverBroadcast(broadcast.id, { heartbeatMs: 50 });
    while (!slow.started) await new Promise((r) => setTimeout(r, 10));
    // Minutes later, as far as the clock in the rows goes: the claim would look idle without the heartbeat.
    const earlier = new Date(Date.now() - 2 * 60_000);
    await prisma.broadcast.update({ where: { id: broadcast.id }, data: { createdAt: earlier } });
    await prisma.broadcastRecipient.updateMany({ where: { broadcastId: broadcast.id }, data: { claimedAt: earlier } });
    await new Promise((r) => setTimeout(r, 200));
    expect(await resumeBroadcasts()).toBe(0);
    open();
    expect(await delivery).toEqual({ sent: 3, failed: 0, finished: true });
    expect(sent.map((m) => m.to).sort()).toEqual(["boss@x.fr", "ok@x.fr", "slow@x.fr"]);
  });

  it("blocks a new broadcast while one still has copies to send, however old it is", async () => {
    const { admin } = await population();
    const { broadcast } = await createBroadcast(admin.id, { subject: "S", body: "B", audience: "ALL" });
    await prisma.broadcast.update({ where: { id: broadcast.id }, data: { createdAt: new Date(Date.now() - 2 * 3_600_000) } });
    await expect(createBroadcast(admin.id, { subject: "S2", body: "B", audience: "ALL" })).rejects.toMatchObject({ code: "BROADCAST_IN_PROGRESS" });
    // Without any row left (recorded before they existed) the hour still applies.
    await prisma.broadcastRecipient.deleteMany();
    await expect(createBroadcast(admin.id, { subject: "S2", body: "B", audience: "ALL" })).resolves.toBeTruthy();
  });

  it("closes a broadcast stuck SENDING with no recipient row, with the counters of the email log", async () => {
    const admin = await member("boss", { role: "ADMIN" });
    const old = await prisma.broadcast.create({
      data: { adminId: admin.id, subject: "Old", body: "B", audience: "ALL", recipientCount: 3, createdAt: new Date(Date.now() - 10 * 60_000) },
    });
    await recordEmail({ to: "a@x.fr", kind: "BROADCAST", subject: "Old", status: "SENT" });
    await recordEmail({ to: "b@x.fr", kind: "BROADCAST", subject: "Old", status: "SENT" });
    await recordEmail({ to: "c@x.fr", kind: "BROADCAST", subject: "Old", status: "FAILED", error: "x" });
    await recordEmail({ to: "d@x.fr", kind: "VERIFY", subject: "Verify", status: "SENT" });
    // Recent and without rows: it blocks a new broadcast until the sweep closes it.
    await member("ok");
    await expect(createBroadcast(admin.id, { subject: "New", body: "B", audience: "ALL" })).rejects.toMatchObject({ code: "BROADCAST_IN_PROGRESS" });
    expect(await resumeBroadcasts()).toBe(0); // nothing to resume, but the stuck one is closed
    expect(await prisma.broadcast.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ status: "SENT", sentCount: 2, failedCount: 1 });
    await expect(createBroadcast(admin.id, { subject: "New", body: "B", audience: "ALL" })).resolves.toBeTruthy();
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
    const { broadcast } = await createBroadcast(admin.id, { subject: "News", body, html: true, audience: "ALL" });
    expect(broadcast.html).toBe(true);
    await deliverBroadcast(broadcast.id);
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
