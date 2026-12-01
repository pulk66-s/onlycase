import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET as listNoticesRoute } from "@/app/api/admin/notices/route";
import { POST as decideNoticeRoute } from "@/app/api/admin/notices/[id]/route";
import { GET as listComplaintsRoute } from "@/app/api/admin/complaints/route";
import { POST as noticeRoute } from "@/app/api/dsa/notices/route";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import {
  COMPLAINT_WINDOW_DAYS, decideOnComplaint, decideOnNotice, dsaCounts, listComplaints, listNotices, NOTICES_PER_HOUR, submitComplaint, submitNotice, type NoticeInput,
} from "./dsa";
import { decideOnPhoto, listModerationLog, reportPhoto } from "./moderation";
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

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  sessionToken = null;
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

const ctx = (ip = "203.0.113.1") => ({ ip, locale: "en" as const });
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

  it("e-mails an acknowledgement when the notifier gave an address (in their language), none otherwise", async () => {
    const r = await submitNotice(notice({ location: "https://onlycase.fr/#photo" }), { ip: "1", locale: "fr" });
    await submitNotice(notice({ reason: "CHILD_SEXUAL_ABUSE", name: null, email: null }), ctx());
    const acks = mailsOf("DSA_NOTICE_RECEIVED");
    expect(acks).toHaveLength(1);
    expect(acks[0].to).toBe("ana@x.fr");
    expect(acks[0].subject).toBe(`Nous avons bien reçu votre signalement (réf. ${r.id})`);
    expect(acks[0].text).toContain("https://onlycase.fr/#photo");
    expect(acks[0].text).toContain("http://app.test/dsa");
  });

  it("can target a photo, a collection, a creator or a message (whose copy is kept)", async () => {
    const conv = await prisma.conversation.create({ data: { userId: fanId, creatorId: (await prisma.creator.findFirstOrThrow()).id } });
    const msg = await prisma.message.create({ data: { conversationId: conv.id, senderId: fanId, body: "illegal offer" } });
    await submitNotice(notice({ targetType: "series", targetId: `https://onlycase.fr/creators/${creatorHandle}/${seriesSlug}` }), ctx());
    await submitNotice(notice({ targetType: "creator", targetId: creatorHandle }), ctx());
    await submitNotice(notice({ targetType: "message", targetId: msg.id }), ctx());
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
    const m = await submitNotice(notice({ targetType: "message", targetId: msg.id }), ctx());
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
    await decideOnPhoto(adminId, photoId, "remove", "stolen picture");
    const st = await prisma.statement.findFirstOrThrow();
    expect(st).toMatchObject({ userId: creatorUserId, decision: "REMOVED", ground: "TERMS", noticeId: null });
    expect(st.facts).toBe("Reported by members (Stolen or copyrighted image) and reviewed by a moderator. stolen picture");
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
    expect(outcome.text).toContain("the decision is reversed");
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
