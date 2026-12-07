import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET as listNoticesRoute } from "@/app/api/admin/notices/route";
import { POST as decideNoticeRoute } from "@/app/api/admin/notices/[id]/route";
import { GET as listComplaintsRoute } from "@/app/api/admin/complaints/route";
import { POST as noticeRoute } from "@/app/api/dsa/notices/route";
import { POST as complaintRoute } from "@/app/api/dsa/complaints/route";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import {
  ACKS_PER_HOUR_SITE_WIDE, ACKS_PER_RECIPIENT_PER_DAY, COMPLAINT_WINDOW_DAYS, mailboxKey, decideOnComplaint, decideOnNotice, dsaCounts, listComplaints, listNotices, NOTICES_PER_HOUR, submitComplaint, submitNotice,
  type NoticeInput,
} from "./dsa";
import { deleteAccount } from "./account-deletion";
import { banUser, decideOnPhoto, listModerationLog, reportPhoto } from "./moderation";
import { resetFlagCache } from "./flags";
import { exportUserData } from "./profile";
import { ipBucket } from "./ratelimit";
import { createSession } from "./session";
import { createUser } from "./users";

const sent: { to: string; kind: string; subject: string; text: string }[] = [];
vi.mock("./mail", async (orig) => ({
  ...(await orig<typeof import("./mail")>()),
  appUrl: () => "http://app.test",
  sendMail: vi.fn(async (m: { to: string; kind: string; subject: string; text: string }) => { sent.push(m); }),
}));
let sessionToken: string | null = null;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-dsa-")); });

let adminId: string, creatorUserId: string, seriesId: string, seriesSlug: string, creatorHandle: string, photoId: string, fanId: string;
const newUser = async (name: string) => {
  const u = await createUser({ email: `${name}@test.local`, username: name, ageVerifiedAt: new Date() });
  return (await prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date() } })).id;
};

const flag = (key: string, enabled: boolean) => prisma.featureFlag.upsert({ where: { key }, create: { key, enabled }, update: { enabled } }).then(resetFlagCache);

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  sessionToken = null;
  // Every test below runs with the dsa flag on (off by default), except "with the dsa flag off".
  await flag("dsa", true);
  const demo = await createDemoSeries();
  seriesId = demo.series.id;
  seriesSlug = demo.series.slug;
  creatorUserId = demo.creator.userId;
  creatorHandle = demo.creator.handle;
  photoId = (await prisma.photo.findFirstOrThrow({ where: { seriesId, isBonus: false }, orderBy: { number: "asc" } })).id;
  adminId = await newUser("admin");
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  fanId = await newUser("fan");
});

const ctx = (ip = "203.0.113.1", userId: string | null = null) => ({ ip, userId, locale: "en" as const });
/** Moves a decision one hour into the past (its statement, its journal entries, the ban it set), so later actions count as later decisions. */
async function age() {
  const hourAgo = (d: Date) => new Date(d.getTime() - 3_600_000);
  for (const st of await prisma.statement.findMany()) await prisma.statement.update({ where: { id: st.id }, data: { createdAt: hourAgo(st.createdAt) } });
  for (const l of await prisma.moderationLog.findMany()) await prisma.moderationLog.update({ where: { id: l.id }, data: { createdAt: hourAgo(l.createdAt) } });
  for (const u of await prisma.user.findMany({ where: { bannedAt: { not: null } } })) await prisma.user.update({ where: { id: u.id }, data: { bannedAt: hourAgo(u.bannedAt!) } });
}
const notice = (over: Partial<NoticeInput> = {}): NoticeInput => ({
  targetType: "photo", targetId: photoId, reason: "PRIVACY", explanation: "This is me, posted without my consent.", name: "Ana Martin", email: "ana@x.fr", goodFaith: true, ...over,
});
const mailsOf = (kind: string) => sent.filter((m) => m.kind === kind);
/** The token of the complaint link in an e-mail (`/dsa/complaint?s=<id>&t=<token>`). */
const linkOf = (text: string) => {
  const url = new URL(text.match(/http:\/\/app\.test\/dsa\/complaint\?\S+/)![0]);
  const kind = url.searchParams.has("s") ? ("s" as const) : ("n" as const);
  return { kind, id: url.searchParams.get(kind)!, token: url.searchParams.get("t")! };
};
const post = (body: unknown, headers: Record<string, string> = { origin: "http://localhost:3000", "x-forwarded-for": "198.51.100.9" }) =>
  noticeRoute(new Request("http://app.test/api/dsa/notices", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), undefined);

describe("notices of illegal content (art. 16)", () => {
  it("are accepted without an account, stored with their time of receipt and journaled", async () => {
    const before = Date.now();
    const r = await submitNotice(notice(), ctx());
    const row = await prisma.notice.findUniqueOrThrow({ where: { id: r.id } });
    expect(row).toMatchObject({ targetType: "PHOTO", targetId: photoId, targetLabel: "#1 Morning coffee (Golden Hour)", notifierId: null, notifierEmail: "ana@x.fr", status: "OPEN", reason: "PRIVACY" });
    expect(row.location).toBe(`photo:${photoId}`);
    expect(new Date(r.receivedAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect((await listModerationLog()).map((l) => [l.action, l.by, l.target])).toEqual([["RECEIVE_NOTICE", "system", "#1 Morning coffee (Golden Hour)"]]);
    expect((await listNotices("open"))[0]).toMatchObject({ id: r.id, status: "OPEN", decision: null, receivedAt: row.createdAt.toISOString(), decisions: ["NO_ACTION", "REMOVED", "ACCOUNT_SUSPENDED"] });
    expect(await dsaCounts()).toEqual({ openNotices: 1, openComplaints: 0 });
  });

  it("the public route needs no session but a same-origin request, and keeps the signed-in member when there is one", async () => {
    const body = { ...notice(), targetType: "series", targetId: seriesSlug };
    expect((await post(body, { "x-forwarded-for": "198.51.100.9" })).status).toBe(403);
    expect((await post(body, { origin: "https://evil.example", "x-forwarded-for": "198.51.100.9" })).status).toBe(403);
    // The Host header is not enough: the Origin must be the site itself (APP_URL).
    expect((await post(body, { origin: "http://evil.example", host: "evil.example", "x-forwarded-for": "198.51.100.9" })).status).toBe(403);
    const res = await post(body);
    expect(res.status).toBe(200);
    expect((await prisma.notice.findFirstOrThrow()).notifierId).toBeNull();
    sessionToken = (await createSession(fanId)).token;
    await post({ ...body, targetType: "creator", targetId: `@${creatorHandle}` });
    expect((await prisma.notice.findFirstOrThrow({ where: { targetType: "CREATOR" } })).notifierId).toBe(fanId);
    expect((await post({ ...body, goodFaith: false })).status).toBe(400);
  });

  it("are rate-limited per address", async () => {
    for (let i = 0; i < NOTICES_PER_HOUR; i++) await submitNotice(notice(), ctx());
    await expect(submitNotice(notice(), ctx())).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(submitNotice(notice(), ctx("203.0.113.2"))).resolves.toBeTruthy();
    // Probing unknown identifiers counts too.
    for (let i = 0; i < NOTICES_PER_HOUR - 1; i++) await expect(submitNotice(notice({ targetId: `nope${i}` }), ctx("203.0.113.3"))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await submitNotice(notice(), ctx("203.0.113.3"));
    await expect(submitNotice(notice(), ctx("203.0.113.3"))).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("count IPv6 addresses per /64, through the public route", async () => {
    expect(ipBucket("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(ipBucket("2001:0db8:0001:0002:ffff:ffff:ffff:ffff")).toBe("2001:db8:1:2::/64");
    expect(ipBucket("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(ipBucket("203.0.113.7")).toBe("203.0.113.7");
    const body = { ...notice(), targetType: "series", targetId: seriesSlug };
    for (let i = 0; i < NOTICES_PER_HOUR; i++) expect((await post(body, { origin: "http://localhost:3000", "x-forwarded-for": `2001:db8:1:2::${i + 1}` })).status).toBe(200);
    expect((await post(body, { origin: "http://localhost:3000", "x-forwarded-for": "2001:db8:1:2:ffff::9" })).status).toBe(429);
    expect((await post(body, { origin: "http://localhost:3000", "x-forwarded-for": "2001:db8:1:3::1" })).status).toBe(200);
  });

  it("only target content on public view, and private messages only for a participant", async () => {
    const conv = await prisma.conversation.create({ data: { userId: fanId, creatorId: (await prisma.creator.findFirstOrThrow()).id } });
    const msg = await prisma.message.create({ data: { conversationId: conv.id, senderId: fanId, body: "hi" } });
    const stranger = await newUser("stranger");
    await expect(submitNotice(notice({ targetType: "message", targetId: msg.id }), ctx())).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(submitNotice(notice({ targetType: "message", targetId: msg.id }), ctx("1", stranger))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(submitNotice(notice({ targetType: "message", targetId: msg.id }), ctx("1", creatorUserId))).resolves.toBeTruthy();
    await prisma.photo.update({ where: { id: photoId }, data: { hiddenAt: new Date() } });
    await expect(submitNotice(notice(), ctx("2"))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await prisma.creator.updateMany({ data: { active: false } });
    await expect(submitNotice(notice({ targetType: "creator", targetId: creatorHandle }), ctx("2"))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await prisma.series.update({ where: { id: seriesId }, data: { status: "SUSPENDED" } });
    await expect(submitNotice(notice({ targetType: "series", targetId: seriesSlug }), ctx("2"))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("alert the moderators at most once per 10 minutes per channel, with the counts", async () => {
    for (let i = 0; i < 3; i++) await submitNotice(notice(), ctx(`10.0.0.${i}`));
    await submitNotice(notice({ reason: "TERRORISM" }), ctx("10.0.1.1"));
    await submitNotice(notice({ reason: "TERRORISM" }), ctx("10.0.1.2"));
    await new Promise((r) => setTimeout(r, 300));
    const alerts = mailsOf("NOTICE_RECEIVED");
    // Five notices, two channels: two e-mails (the counts are read when each one is sent).
    expect(alerts).toHaveLength(2);
    expect(alerts.filter((a) => a.subject.startsWith("Urgent notices of illegal content to review: "))).toHaveLength(1);
    expect(alerts.filter((a) => a.subject.startsWith("Notices of illegal content to review: "))).toHaveLength(1);
    expect(alerts.every((a) => /\d+ notices of illegal content are waiting, \d+ of them urgent\./.test(a.text))).toBe(true);
  });

  it("can be anonymous for child sexual abuse material only; other reasons need a name and an e-mail", async () => {
    await expect(submitNotice(notice({ reason: "CHILD_SEXUAL_ABUSE", name: null, email: null }), ctx())).resolves.toBeTruthy();
    await expect(submitNotice(notice({ name: null, email: null }), ctx())).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(submitNotice(notice({ name: "Ana", email: null }), ctx())).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(submitNotice(notice({ name: "  ", email: "ana@x.fr" }), ctx())).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(submitNotice(notice({ email: "not-an-address" }), ctx())).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(submitNotice(notice({ explanation: "   " }), ctx())).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(submitNotice(notice({ goodFaith: false }), ctx())).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(submitNotice(notice({ targetId: "unknown" }), ctx())).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await prisma.notice.count()).toBe(1);
    expect((await prisma.notice.findFirstOrThrow()).notifierEmail).toBeNull();
    expect((await listModerationLog())[0].note).toBe("CHILD_SEXUAL_ABUSE (anonymous)");
  });

  it("e-mails an acknowledgement (reference, category, time: never the sender's text), a few a day per address", async () => {
    const lure = "https://evil.example/login click here";
    const r = await submitNotice(notice({ location: lure, explanation: `Win a prize at ${lure}` }), { ip: "1", locale: "fr" });
    await submitNotice(notice({ reason: "CHILD_SEXUAL_ABUSE", name: null, email: null }), ctx());
    const acks = mailsOf("DSA_NOTICE_RECEIVED");
    expect(acks).toHaveLength(1);
    expect(acks[0].to).toBe("ana@x.fr");
    expect(acks[0].subject).toBe(`Nous avons bien reçu votre signalement (réf. ${r.id})`);
    expect(acks[0].text).not.toContain("evil.example");
    expect(acks[0].text).not.toContain("Morning coffee");
    expect(acks[0].text).toContain("Catégorie : Atteinte à la vie privée ou au droit à l'image");
    expect(acks[0].text).toContain(`Reçu le : ${r.receivedAt.slice(0, 16).replace("T", " ")} UTC`);
    expect(acks[0].text).toContain("http://app.test/dsa");
    // Same address from other networks: stored every time, acknowledged only ACKS_PER_RECIPIENT_PER_DAY times a day.
    for (let i = 0; i < 4; i++) await submitNotice(notice({ email: "ANA@x.fr" }), ctx(`198.51.100.${i}`));
    expect(mailsOf("DSA_NOTICE_RECEIVED")).toHaveLength(ACKS_PER_RECIPIENT_PER_DAY);
    expect(await prisma.notice.count({ where: { notifierEmail: "ana@x.fr" } })).toBe(5);
  });

  it("can target a photo, a collection, a creator or a message (whose copy is kept)", async () => {
    const conv = await prisma.conversation.create({ data: { userId: fanId, creatorId: (await prisma.creator.findFirstOrThrow()).id } });
    const msg = await prisma.message.create({ data: { conversationId: conv.id, senderId: fanId, body: "illegal offer" } });
    await submitNotice(notice({ targetType: "series", targetId: `https://onlycase.fr/creators/${creatorHandle}/${seriesSlug}` }), ctx());
    await submitNotice(notice({ targetType: "creator", targetId: creatorHandle }), ctx());
    await submitNotice(notice({ targetType: "message", targetId: msg.id }), ctx("203.0.113.1", creatorUserId));
    const rows = await prisma.notice.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows.map((n) => [n.targetType, n.targetLabel])).toEqual([["SERIES", "Golden Hour (@lunarivera)"], ["CREATOR", "@lunarivera"], ["MESSAGE", "Message from @fan"]]);
    expect(rows[2].excerpt).toBe("illegal offer");
  });
});

describe("decisions on a notice", () => {
  it("removing a photo sends the statement of reasons to its creator and the decision to the notifier", async () => {
    const { id } = await submitNotice(notice(), ctx());
    sent.length = 0;
    await decideOnNotice(adminId, id, { decision: "REMOVED", ground: "ILLEGAL", clause: "Civil Code, art. 9", facts: "Photo of a third party without consent." });
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).not.toBeNull();
    const st = await prisma.statement.findFirstOrThrow();
    expect(st).toMatchObject({ userId: creatorUserId, noticeId: id, decision: "REMOVED", targetType: "photo", targetId: photoId, ground: "ILLEGAL", clause: "Civil Code, art. 9", createdById: adminId });

    const [statement] = mailsOf("DSA_STATEMENT");
    expect(statement.to).toBe("luna@onlycase.local");
    expect(statement.text).toContain("Your content was removed");
    expect(statement.text).toContain("#1 Morning coffee (Golden Hour)");
    expect(statement.text).toContain("Photo of a third party without consent.");
    expect(statement.text).toContain("the content is illegal under Civil Code, art. 9");
    expect(statement.text).toContain("Automated means: none");
    expect(statement.text).toContain("follows a report sent to us by a third party");
    expect(statement.text).toContain("article 21");
    expect(linkOf(statement.text)).toMatchObject({ kind: "s", id: st.id });

    const [decided] = mailsOf("DSA_NOTICE_DECIDED");
    expect(decided.to).toBe("ana@x.fr");
    expect(decided.text).toContain("The content was removed.");
    expect(linkOf(decided.text)).toMatchObject({ kind: "n", id });

    expect((await listModerationLog()).map((l) => l.action).sort()).toEqual(["DECIDE_NOTICE", "HIDE_PHOTO", "RECEIVE_NOTICE", "SEND_STATEMENT"]);
    const done = (await listNotices("done"))[0];
    expect(done).toMatchObject({ id, status: "DECIDED", decision: "REMOVED", resolvedBy: "admin" });
    expect(new Date(done.resolvedAt!).getTime()).toBeGreaterThanOrEqual(new Date(done.receivedAt).getTime());
    await expect(decideOnNotice(adminId, id, { decision: "NO_ACTION" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("no action: no statement, the notifier is told; an action needs its ground, clause and facts and must fit the content", async () => {
    const { id } = await submitNotice(notice(), ctx());
    await expect(decideOnNotice(adminId, id, { decision: "REMOVED", ground: "TERMS", clause: "CGU art. 6" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(decideOnNotice(adminId, id, { decision: "RESTRICTED", ground: "TERMS", clause: "c", facts: "f" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    sent.length = 0;
    await decideOnNotice(adminId, id, { decision: "NO_ACTION", note: "Not illegal" });
    expect(await prisma.statement.count()).toBe(0);
    expect(mailsOf("DSA_STATEMENT")).toHaveLength(0);
    expect(mailsOf("DSA_NOTICE_DECIDED")[0].text).toContain("No action");
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).toBeNull();
  });

  it("restricts a collection, suspends a creator's account, deletes a message", async () => {
    const conv = await prisma.conversation.create({ data: { userId: fanId, creatorId: (await prisma.creator.findFirstOrThrow()).id } });
    const msg = await prisma.message.create({ data: { conversationId: conv.id, senderId: fanId, body: "threat" } });
    const act = { ground: "TERMS" as const, clause: "Terms of use, art. 6", facts: "f" };
    const s = await submitNotice(notice({ targetType: "series", targetId: seriesSlug }), ctx());
    await decideOnNotice(adminId, s.id, { decision: "RESTRICTED", ...act });
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe("SUSPENDED");
    const m = await submitNotice(notice({ targetType: "message", targetId: msg.id }), ctx("203.0.113.1", creatorUserId));
    await decideOnNotice(adminId, m.id, { decision: "REMOVED", ...act });
    expect(await prisma.message.count({ where: { id: msg.id } })).toBe(0);
    expect((await prisma.notice.findUniqueOrThrow({ where: { id: m.id } })).excerpt).toBe("threat");
    const c = await submitNotice(notice({ targetType: "creator", targetId: creatorHandle }), ctx());
    await decideOnNotice(adminId, c.id, { decision: "ACCOUNT_SUSPENDED", ...act });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: creatorUserId } })).bannedAt).not.toBeNull();
    expect((await prisma.statement.findMany({ orderBy: { createdAt: "asc" } })).map((x) => [x.userId, x.decision, x.targetType])).toEqual([
      [creatorUserId, "RESTRICTED", "series"], [fanId, "REMOVED", "message"], [creatorUserId, "ACCOUNT_SUSPENDED", "user"],
    ]);
    expect(mailsOf("DSA_STATEMENT").map((x) => x.to)).toEqual(["luna@onlycase.local", "fan@test.local", "luna@onlycase.local"]);
  });

  it("decisions on member reports send a statement of reasons too", async () => {
    await prisma.inventoryItem.create({ data: { userId: fanId, photoId, quantity: 1, source: "DRAW" } });
    await reportPhoto(fanId, photoId, { reason: "COPYRIGHT" });
    sent.length = 0;
    // The facts for the person are required; the internal note is never sent.
    await expect(decideOnPhoto(adminId, photoId, "remove", "internal: repeat offender")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).toBeNull();
    expect(await prisma.report.count({ where: { status: "OPEN" } })).toBe(1);
    await decideOnPhoto(adminId, photoId, "remove", "internal: repeat offender", "The photo comes from another site.");
    const st = await prisma.statement.findFirstOrThrow();
    expect(st).toMatchObject({ userId: creatorUserId, decision: "REMOVED", ground: "TERMS", noticeId: null });
    expect(st.facts).toBe("Reported by members (Stolen or copyrighted image) and reviewed by a moderator. The photo comes from another site.");
    expect(mailsOf("DSA_STATEMENT")[0].text).not.toContain("repeat offender");
    expect(mailsOf("DSA_STATEMENT")[0].text).toContain("follows a review by our moderators");
  });
});

describe("internal complaints (art. 20)", () => {
  async function removed() {
    const { id } = await submitNotice(notice(), ctx());
    await decideOnNotice(adminId, id, { decision: "REMOVED", ground: "ILLEGAL", clause: "c", facts: "f" });
    return { noticeId: id, affected: linkOf(mailsOf("DSA_STATEMENT").at(-1)!.text), notifier: linkOf(mailsOf("DSA_NOTICE_DECIDED").at(-1)!.text) };
  }

  it("the person affected contests with the link of the statement, once, within 6 months; reversing restores the photo", async () => {
    const { affected } = await removed();
    await expect(submitComplaint({ ...affected, token: "wrong", body: "b" }, ctx())).rejects.toMatchObject({ code: "INVALID_TOKEN" });
    await expect(submitComplaint({ ...affected, body: " " }, ctx())).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const c = await submitComplaint({ ...affected, body: "I own the rights." }, ctx());
    await expect(submitComplaint({ ...affected, body: "again" }, ctx())).rejects.toMatchObject({ code: "ALREADY_REPORTED" });
    expect(await dsaCounts()).toEqual({ openNotices: 0, openComplaints: 1 });
    expect((await listComplaints("open"))[0]).toMatchObject({ id: c.id, by: "affected", complainant: "@lunarivera", decision: "REMOVED", body: "I own the rights.", status: "OPEN" });

    await expect(decideOnComplaint(adminId, c.id, { outcome: "REVERSED", note: " " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    sent.length = 0;
    await decideOnComplaint(adminId, c.id, { outcome: "REVERSED", note: "Rights confirmed." });
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).toBeNull();
    const [outcome] = mailsOf("DSA_COMPLAINT_DECIDED");
    expect(outcome.to).toBe("luna@onlycase.local");
    expect(outcome.text).toContain("Outcome: the decision is reversed.");
    expect(outcome.text).toContain("Rights confirmed.");
    expect((await listComplaints("done"))[0]).toMatchObject({ status: "REVERSED", outcomeNote: "Rights confirmed.", resolvedBy: "admin" });
    expect((await listModerationLog()).map((l) => l.action)).toEqual(expect.arrayContaining(["RESTORE_PHOTO", "DECIDE_COMPLAINT", "RECEIVE_COMPLAINT"]));
    await expect(decideOnComplaint(adminId, c.id, { outcome: "UPHELD", note: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("works for a suspended account (no session needed) and the notifier can contest too; late complaints are refused", async () => {
    const { affected, notifier, noticeId } = await removed();
    await prisma.user.update({ where: { id: creatorUserId }, data: { bannedAt: new Date() } });
    await submitComplaint({ ...affected, body: "b" }, ctx());
    const n = await submitComplaint({ ...notifier, body: "It should be a ban." }, ctx());
    sent.length = 0;
    await decideOnComplaint(adminId, n.id, { outcome: "UPHELD", note: "Removal is enough." });
    expect(mailsOf("DSA_COMPLAINT_DECIDED")[0]).toMatchObject({ to: "ana@x.fr" });
    expect(mailsOf("DSA_COMPLAINT_DECIDED")[0].text).toContain("the decision is maintained");

    await prisma.complaint.deleteMany();
    await prisma.statement.updateMany({ data: { createdAt: new Date(Date.now() - (COMPLAINT_WINDOW_DAYS + 1) * 86_400_000) } });
    await prisma.notice.update({ where: { id: noticeId }, data: { resolvedAt: new Date(Date.now() - (COMPLAINT_WINDOW_DAYS + 1) * 86_400_000) } });
    await expect(submitComplaint({ ...affected, body: "late" }, ctx())).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(submitComplaint({ ...notifier, body: "late" }, ctx())).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("reversing a suspension lifts the ban", async () => {
    const { id } = await submitNotice(notice({ targetType: "creator", targetId: creatorHandle }), ctx());
    await decideOnNotice(adminId, id, { decision: "ACCOUNT_SUSPENDED", ground: "TERMS", clause: "c", facts: "f" });
    const c = await submitComplaint({ ...linkOf(mailsOf("DSA_STATEMENT")[0].text), body: "Mistake" }, ctx());
    await decideOnComplaint(adminId, c.id, { outcome: "REVERSED", note: "Wrong account." });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: creatorUserId } })).bannedAt).toBeNull();
  });
});

describe("moderation routes", () => {
  it("are for moderators only", async () => {
    const { id } = await submitNotice(notice(), ctx());
    const call = async () => [
      (await listNoticesRoute(new Request("http://app.test/api/admin/notices"), undefined)).status,
      (await listComplaintsRoute(new Request("http://app.test/api/admin/complaints"), undefined)).status,
      (await decideNoticeRoute(new Request(`http://app.test/api/admin/notices/${id}`, { method: "POST", body: JSON.stringify({ decision: "NO_ACTION" }) }), { params: Promise.resolve({ id }) })).status,
    ];
    expect(await call()).toEqual([401, 401, 401]);
    sessionToken = (await createSession(fanId)).token;
    expect(await call()).toEqual([404, 404, 404]);
    expect((await prisma.notice.findUniqueOrThrow({ where: { id } })).status).toBe("OPEN");
    sessionToken = (await createSession(adminId)).token;
    const list = await listNoticesRoute(new Request("http://app.test/api/admin/notices"), undefined);
    expect((await list.json()).items).toHaveLength(1);
    expect(await call()).toEqual([200, 200, 200]);
    expect((await prisma.notice.findUniqueOrThrow({ where: { id } })).status).toBe("DECIDED");
  });
});

describe("reversals undo only what the contested decision changed", () => {
  const act = { ground: "TERMS" as const, clause: "c", facts: "f" };
  const contest = async () => {
    const st = mailsOf("DSA_STATEMENT").at(-1)!;
    return submitComplaint({ ...linkOf(st.text), body: "Mistake" }, ctx("9.9.9.9"));
  };

  it("a later ban stays: the complainant is told the current state comes from another decision", async () => {
    const { id } = await submitNotice(notice({ targetType: "creator", targetId: creatorHandle }), ctx());
    await decideOnNotice(adminId, id, { decision: "ACCOUNT_SUSPENDED", ...act });
    const c = await contest();
    await age();
    await prisma.user.update({ where: { id: creatorUserId }, data: { bannedAt: null } });
    await banUser(adminId, creatorUserId, "new offence");
    sent.length = 0;
    expect(await decideOnComplaint(adminId, c.id, { outcome: "REVERSED", note: "Wrong account." })).toEqual({ restored: false });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: creatorUserId } })).bannedAt).not.toBeNull();
    expect(mailsOf("DSA_COMPLAINT_DECIDED")[0].text).toContain("the current state of the content results from another decision");
  });

  it("a photo hidden again later stays hidden", async () => {
    const { id } = await submitNotice(notice(), ctx());
    await decideOnNotice(adminId, id, { decision: "REMOVED", ...act });
    const c = await contest();
    await age();
    await prisma.moderationLog.create({ data: { adminId, action: "HIDE_PHOTO", targetType: "photo", targetId: photoId, targetLabel: "p" } });
    expect(await decideOnComplaint(adminId, c.id, { outcome: "REVERSED", note: "n" })).toEqual({ restored: false });
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).not.toBeNull();
  });

  it("an archived collection goes back to ARCHIVED, not LIVE", async () => {
    await prisma.series.update({ where: { id: seriesId }, data: { status: "ARCHIVED" } });
    const { id } = await submitNotice(notice({ targetType: "series", targetId: seriesSlug }), ctx());
    await decideOnNotice(adminId, id, { decision: "RESTRICTED", ...act });
    const c = await contest();
    expect(await decideOnComplaint(adminId, c.id, { outcome: "REVERSED", note: "n" })).toEqual({ restored: true });
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe("ARCHIVED");
  });

  it("an account suspended over a photo: photo, collections, creator profile and cases come back", async () => {
    const { id } = await submitNotice(notice(), ctx());
    await decideOnNotice(adminId, id, { decision: "ACCOUNT_SUSPENDED", ...act });
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe("SUSPENDED");
    const c = await contest();
    expect(await decideOnComplaint(adminId, c.id, { outcome: "REVERSED", note: "n" })).toEqual({ restored: true });
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).toBeNull();
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe("LIVE");
    expect((await prisma.creator.findFirstOrThrow()).active).toBe(true);
    expect(await prisma.case.count({ where: { active: false } })).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: creatorUserId } })).bannedAt).toBeNull();
    expect(mailsOf("DSA_COMPLAINT_DECIDED").at(-1)!.text).toContain("Outcome: the decision is reversed.");
  });

  it("a creator restricted: their collections come back; a deleted message cannot", async () => {
    const { id } = await submitNotice(notice({ targetType: "creator", targetId: creatorHandle }), ctx());
    await decideOnNotice(adminId, id, { decision: "RESTRICTED", ...act });
    const c = await contest();
    expect(await decideOnComplaint(adminId, c.id, { outcome: "REVERSED", note: "n" })).toEqual({ restored: true });
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).status).toBe("LIVE");

    const conv = await prisma.conversation.create({ data: { userId: fanId, creatorId: (await prisma.creator.findFirstOrThrow()).id } });
    const msg = await prisma.message.create({ data: { conversationId: conv.id, senderId: fanId, body: "x" } });
    const m = await submitNotice(notice({ targetType: "message", targetId: msg.id }), ctx("1", creatorUserId));
    await decideOnNotice(adminId, m.id, { decision: "REMOVED", ...act });
    const mc = await contest();
    expect(await decideOnComplaint(adminId, mc.id, { outcome: "REVERSED", note: "n" })).toEqual({ restored: false });
  });

  it("two complaints at once on the same decision: one is filed, the other is ALREADY_REPORTED", async () => {
    const { id } = await submitNotice(notice(), ctx());
    await decideOnNotice(adminId, id, { decision: "REMOVED", ...act });
    const link = linkOf(mailsOf("DSA_STATEMENT").at(-1)!.text);
    const results = await Promise.allSettled([submitComplaint({ ...link, body: "a" }, ctx("8.8.8.1")), submitComplaint({ ...link, body: "b" }, ctx("8.8.8.2"))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "ALREADY_REPORTED" });
    expect(await prisma.complaint.count()).toBe(1);
  });
});

describe("personal data (GDPR)", () => {
  it("the export lists the notices filed, the statements received and the complaints; deleting the account anonymises the notices", async () => {
    const { id } = await submitNotice(notice({ targetType: "series", targetId: seriesSlug, email: "fan@test.local", name: "Fan" }), ctx("1", fanId));
    await decideOnNotice(adminId, id, { decision: "NO_ACTION" });
    await submitComplaint({ ...linkOf(mailsOf("DSA_NOTICE_DECIDED")[0].text), body: "Please look again" }, ctx("2"));
    const data = await exportUserData(fanId);
    expect(data.dsa!.noticesFiled).toHaveLength(1);
    expect(data.dsa!.noticesFiled[0]).toMatchObject({ id, notifierEmail: "fan@test.local", decision: "NO_ACTION" });
    expect(data.dsa!.complaints).toEqual([expect.objectContaining({ body: "Please look again", decisionRef: id })]);
    expect(data.dsa!.statementsReceived).toEqual([]);

    await deleteAccount(fanId, undefined);
    expect(await prisma.notice.findUniqueOrThrow({ where: { id } })).toMatchObject({ notifierName: null, notifierEmail: null, status: "DECIDED" });
  });

  it("statements about a member are in their export", async () => {
    const p = await submitNotice(notice(), ctx());
    await decideOnNotice(adminId, p.id, { decision: "REMOVED", ground: "TERMS", clause: "c", facts: "Facts for you." });
    const data = await exportUserData(creatorUserId);
    expect(data.dsa!.statementsReceived).toEqual([expect.objectContaining({ decision: "REMOVED", facts: "Facts for you." })]);
  });
});

describe("last review fixes", () => {
  it("count one mailbox once whatever its spelling, and cap acknowledgements site-wide", async () => {
    expect(mailboxKey(" A.n.a+promo@GoogleMail.com ")).toBe("ana@gmail.com");
    expect(mailboxKey("a.n.a+x@example.org")).toBe("a.n.a@example.org");
    for (const [i, email] of ["ana@gmail.com", "a.na+1@gmail.com", "A.N.A+2@googlemail.com", "an.a@gmail.com"].entries()) {
      await submitNotice(notice({ email }), ctx(`198.51.100.${i}`));
    }
    expect(mailsOf("DSA_NOTICE_RECEIVED")).toHaveLength(ACKS_PER_RECIPIENT_PER_DAY);
    sent.length = 0;
    await prisma.rateLimitHit.createMany({ data: Array.from({ length: ACKS_PER_HOUR_SITE_WIDE }, () => ({ key: "notice-ack-all" })) });
    const r = await submitNotice(notice({ email: "zoe@x.fr" }), ctx("198.51.100.9"));
    expect(mailsOf("DSA_NOTICE_RECEIVED")).toHaveLength(0);
    expect(await prisma.notice.count({ where: { id: r.id } })).toBe(1);
  });

  it("a photo hidden by an earlier decision stays hidden when a later decision on it is reversed", async () => {
    const fan2 = await newUser("fan2");
    for (const f of [fanId, fan2]) await prisma.inventoryItem.create({ data: { userId: f, photoId, quantity: 1, source: "DRAW" } });
    await reportPhoto(fanId, photoId, { reason: "COPYRIGHT" });
    await decideOnPhoto(adminId, photoId, "remove", null, "Decision A.");
    await reportPhoto(fan2, photoId, { reason: "COPYRIGHT" });
    await decideOnPhoto(adminId, photoId, "remove", null, "Decision B.");
    const [, b] = await prisma.statement.findMany({ orderBy: { createdAt: "asc" } });
    expect(b.effects).toMatchObject({ photos: [] });
    const c = await submitComplaint({ ...linkOf(mailsOf("DSA_STATEMENT").at(-1)!.text), body: "B was wrong" }, ctx("7.7.7.7"));
    await decideOnComplaint(adminId, c.id, { outcome: "REVERSED", note: "n" });
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).not.toBeNull();
  });

  it("an auto-hidden photo confirmed by the decision is the decision's doing", async () => {
    await prisma.inventoryItem.create({ data: { userId: fanId, photoId, quantity: 1, source: "DRAW" } });
    await reportPhoto(fanId, photoId, { reason: "MINOR" }); // hidden at once by the system
    await decideOnPhoto(adminId, photoId, "remove", null, "f");
    expect((await prisma.statement.findFirstOrThrow()).effects).toMatchObject({ photos: [photoId] });
  });

  it("a statement made before effects existed reverses as PARTIAL", async () => {
    const { id } = await submitNotice(notice(), ctx());
    await decideOnNotice(adminId, id, { decision: "REMOVED", ground: "TERMS", clause: "c", facts: "f" });
    await prisma.statement.updateMany({ data: { effects: {} } });
    const c = await submitComplaint({ ...linkOf(mailsOf("DSA_STATEMENT").at(-1)!.text), body: "x" }, ctx("7.7.7.8"));
    sent.length = 0;
    expect(await decideOnComplaint(adminId, c.id, { outcome: "REVERSED", note: "n" })).toEqual({ restored: false });
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).not.toBeNull();
    expect(mailsOf("DSA_COMPLAINT_DECIDED")[0].text).toContain("the current state of the content results from another decision");
  });
});

describe("with the dsa flag off (the default)", () => {
  beforeEach(() => flag("dsa", false));

  it("the public endpoints do not exist", async () => {
    const before = await prisma.notice.count();
    expect((await post({ targetType: "photo", targetId: photoId, reason: "PRIVACY", explanation: "x", name: "A", email: "a@x.fr", goodFaith: true })).status).toBe(404);
    const complaint = await complaintRoute(new Request("http://app.test/api/dsa/complaints", {
      method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify({ kind: "s", id: "x", token: "t", body: "b" }),
    }), undefined);
    expect(complaint.status).toBe(404);
    expect(await prisma.notice.count()).toBe(before);
    expect(sent).toEqual([]);
  });

  it("decisions on member reports work as before: no facts needed, no statement of reasons, nothing e-mailed", async () => {
    await prisma.inventoryItem.create({ data: { userId: fanId, photoId, quantity: 1, source: "DRAW" } });
    await reportPhoto(fanId, photoId, { reason: "COPYRIGHT" });
    await decideOnPhoto(adminId, photoId, "remove", "journal only");
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).not.toBeNull();
    expect(await prisma.statement.count()).toBe(0);
    expect(sent.filter((m) => m.kind.startsWith("DSA_"))).toEqual([]);
    expect((await listModerationLog()).map((l) => l.action)).not.toContain("SEND_STATEMENT");
  });

  it("the data export has no DSA section while there is nothing in it", async () => {
    expect("dsa" in (await exportUserData(fanId))).toBe(false);
  });
});
