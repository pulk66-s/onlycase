import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET as legalRoute } from "@/app/api/admin/legal/route";
import { GET as requisitionsRoute } from "@/app/api/admin/requisitions/route";
import { POST as exportRoute } from "@/app/api/admin/requisitions/[id]/export/route";
import { GET as caseRoute } from "@/app/api/cases/[slug]/route";
import { deleteAccount } from "./account-deletion";
import { getCollection } from "./collection";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { decideOnComplaint, submitComplaint } from "./dsa";
import { addFavourite, listFavourites } from "./favourites";
import {
  addRequisitionFile, createRequisition, emergencyTakedown, exportRequisition, getRequisition, liftHold, liftTakedown, listTakedowns, placeHold,
  requisitionFile, sendDeferredStatement, type TakedownInput,
} from "./legal";
import { isPhotoHeld, isUserHeld } from "./legal-hold";
import { getConversation, listConversations } from "./messages";
import { restorePhoto, restoreSeries, unbanUser } from "./moderation";
import { exportUserData, searchHistory } from "./profile";
import { createSession } from "./session";
import { requisitionAccess } from "./super-admin";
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

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-legal-")); });

let adminId: string, creatorUserId: string, seriesId: string, seriesSlug: string, caseSlug: string, photoId: string, fanId: string;
const newUser = async (name: string) => {
  const u = await createUser({ email: `${name}@test.local`, username: name, ageVerifiedAt: new Date() });
  return (await prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date() } })).id;
};

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  sessionToken = null;
  delete process.env.SUPER_ADMIN_EMAIL;
  const demo = await createDemoSeries();
  seriesId = demo.series.id;
  seriesSlug = demo.series.slug;
  creatorUserId = demo.creator.userId;
  caseSlug = (await prisma.case.findFirstOrThrow({ where: { seriesId } })).slug;
  photoId = (await prisma.photo.findFirstOrThrow({ where: { seriesId, isBonus: false }, orderBy: { number: "asc" } })).id;
  adminId = await newUser("admin");
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  fanId = await newUser("fan");
  // The fan owns the photo, and drew it.
  await prisma.inventoryItem.create({ data: { userId: fanId, photoId, quantity: 1, source: "DRAW" } });
});

const csam = (over: Partial<TakedownInput> = {}): TakedownInput => ({ targetType: "PHOTO", ref: photoId, ground: "CSAM", facts: "Image of a minor reported to PHAROS.", ...over });
const statements = () => sent.filter((m) => m.kind === "DSA_STATEMENT");
const asAdmin = async () => { sessionToken = (await createSession(adminId)).token; };

describe("emergency takedown", () => {
  it("hides a photo at once, keeps its evidence, journals it and sends the statement of reasons", async () => {
    const r = await emergencyTakedown(adminId, csam());
    expect(r.statementSent).toBe(true);
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).not.toBeNull();
    // Held: the photo, the creator's connection logs, and for CSAM the creator's whole account.
    const holds = await prisma.legalHold.findMany({ where: { takedownId: r.id }, orderBy: { entityType: "asc" } });
    expect(holds.map((h) => [h.entityType, h.entityId])).toEqual([["USER", creatorUserId], ["PHOTO", photoId], ["CONNECTION_LOGS", creatorUserId]]);
    expect(await isPhotoHeld(prisma, photoId)).toBe(true);
    expect(await prisma.moderationLog.count({ where: { action: "EMERGENCY_TAKEDOWN" } })).toBe(1);
    expect(statements()).toHaveLength(1);
    const st = await prisma.statement.findFirstOrThrow();
    expect(st).toMatchObject({ userId: creatorUserId, decision: "REMOVED", ground: "ILLEGAL", targetType: "photo", targetId: photoId });
    // The collector keeps no media URL; their export and history no longer carry the title.
    const coll = await getCollection(fanId, seriesSlug);
    expect(coll.photos.find((p) => p.id === photoId)).toMatchObject({ imageUrl: null, removed: true });
    const exported = await exportUserData(fanId);
    expect(exported.inventory[0].photo.title).toBe("[removed]");
    expect((await searchHistory(fanId)).openings).toEqual([]);
    // Nothing shows it again until the takedown is lifted.
    await expect(restorePhoto(adminId, photoId)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(emergencyTakedown(adminId, csam())).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await liftTakedown(adminId, r.id, "Reviewed");
    await restorePhoto(adminId, photoId);
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).toBeNull();
    // The holds stay until lifted on their own.
    expect(await isPhotoHeld(prisma, photoId)).toBe(true);
  });

  it("takes a collection down everywhere: collections, case page, favourites, cover", async () => {
    await addFavourite(fanId, caseSlug);
    const r = await emergencyTakedown(adminId, { targetType: "SERIES", ref: seriesSlug, ground: "CSAM", facts: "f" });
    const s = await prisma.series.findUniqueOrThrow({ where: { id: seriesId } });
    expect(s.status).toBe("SUSPENDED");
    expect(s.takenDownAt).not.toBeNull();
    expect(await prisma.photo.count({ where: { seriesId, hiddenAt: null } })).toBe(0);
    await expect(getCollection(fanId, seriesSlug)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await listFavourites(fanId)).cases).toEqual([]);
    const page = await caseRoute(new Request(`http://app.test/api/cases/${caseSlug}`), { params: Promise.resolve({ slug: caseSlug }) });
    expect(page.status).toBe(404);
    await expect(restoreSeries(adminId, seriesId)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await liftTakedown(adminId, r.id, "Order withdrawn");
    expect((await prisma.series.findUniqueOrThrow({ where: { id: seriesId } })).takenDownAt).toBeNull();
  });

  it("takes an account down: banned, its conversations gone for the other side, no unban until lifted", async () => {
    const creator = await prisma.creator.findUniqueOrThrow({ where: { userId: creatorUserId } });
    const conv = await prisma.conversation.create({ data: { userId: fanId, creatorId: creator.id } });
    await prisma.message.create({ data: { conversationId: conv.id, senderId: creatorUserId, body: "hello" } });
    expect(await listConversations(fanId)).toHaveLength(1);
    const req = await createRequisition(adminId, { authority: "TJ Paris", reference: "PV-1", receivedAt: "2026-11-30", subject: "s", dataConcerned: "" });
    await emergencyTakedown(adminId, { targetType: "USER", ref: "@lunarivera", ground: "AUTHORITY_ORDER", requisitionId: req.id, facts: "Order of the court." });
    const u = await prisma.user.findUniqueOrThrow({ where: { id: creatorUserId } });
    expect(u.bannedAt).not.toBeNull();
    expect(u.takenDownAt).not.toBeNull();
    expect(await listConversations(fanId)).toEqual([]);
    await expect(getConversation(fanId, conv.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(unbanUser(adminId, creatorUserId)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    // An order needs its entry in the register.
    await expect(emergencyTakedown(adminId, csam({ ground: "AUTHORITY_ORDER" }))).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("confidential: no statement, a date or condition required, sent later by hand", async () => {
    await expect(emergencyTakedown(adminId, csam({ confidential: true, confidentialReason: "Investigation" }))).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const r = await emergencyTakedown(adminId, csam({ confidential: true, confidentialReason: "Investigation (OFMIN)", notifyCondition: "When the investigators allow it" }));
    expect(r.statementSent).toBe(false);
    expect(statements()).toHaveLength(0);
    expect(await prisma.statement.count()).toBe(0);
    expect((await listTakedowns())[0]).toMatchObject({ confidential: true, statementSent: false, notifyCondition: "When the investigators allow it" });
    await sendDeferredStatement(adminId, r.id);
    expect(statements()).toHaveLength(1);
    await expect(sendDeferredStatement(adminId, r.id)).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("a complaint reversal never undoes a takedown under an active hold", async () => {
    await emergencyTakedown(adminId, csam());
    const st = await prisma.statement.findFirstOrThrow();
    const link = new URL(statements()[0].text.match(/http:\/\/app\.test\/dsa\/complaint\?\S+/)![0]);
    await submitComplaint({ kind: "s", id: st.id, token: link.searchParams.get("t")!, body: "I contest" }, { ip: "203.0.113.5" });
    const complaint = await prisma.complaint.findFirstOrThrow();
    const out = await decideOnComplaint(adminId, complaint.id, { outcome: "REVERSED", note: "Mistake" });
    expect(out.restored).toBe(false);
    expect((await prisma.photo.findUniqueOrThrow({ where: { id: photoId } })).hiddenAt).not.toBeNull();
  });
});

describe("legal holds and account deletion", () => {
  it("defers the erasure of a held account, tells it so, and completes it once the hold is lifted", async () => {
    const hold = await placeHold(adminId, { entityType: "USER", ref: "fan", reason: "Requisition PV-2" });
    expect(await isUserHeld(prisma, fanId)).toBe(true);
    const r = await deleteAccount(fanId, undefined);
    expect(r).toEqual({ erasureDeferred: true });
    let u = await prisma.user.findUniqueOrThrow({ where: { id: fanId } });
    // Closed (no credential, no session) but identifiable: the authority may still need it.
    expect(u).toMatchObject({ email: "fan@test.local", username: "fan", passwordHash: null, emailVerifiedAt: null });
    expect(u.deletedAt).not.toBeNull();
    expect(u.erasureDeferredAt).not.toBeNull();
    expect(await prisma.moderationLog.count({ where: { action: "DEFER_ERASURE" } })).toBe(1);
    await liftHold(adminId, hold.id, "Case closed");
    u = await prisma.user.findUniqueOrThrow({ where: { id: fanId } });
    expect(u.email).toMatch(/@deleted\.invalid$/);
    expect(u.erasureDeferredAt).toBeNull();
    expect(await prisma.moderationLog.count({ where: { action: "COMPLETE_ERASURE" } })).toBe(1);
  });

  it("an e-mail hold holds the account too; a held conversation keeps its messages, the rest is erased", async () => {
    const creator = await prisma.creator.findUniqueOrThrow({ where: { userId: creatorUserId } });
    const conv = await prisma.conversation.create({ data: { userId: fanId, creatorId: creator.id } });
    await prisma.message.create({ data: { conversationId: conv.id, senderId: fanId, body: "evidence" } });
    await placeHold(adminId, { entityType: "EMAIL", ref: "FAN@test.local", reason: "r" }).then((h) => liftHold(adminId, h.id, "x"));
    const h = await placeHold(adminId, { entityType: "CONVERSATION", ref: conv.id, reason: "r" });
    const r = await deleteAccount(fanId, undefined);
    expect(r.erasureDeferred).toBe(true);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: fanId } })).email).toMatch(/@deleted\.invalid$/);
    expect((await prisma.message.findFirstOrThrow()).body).toBe("evidence");
    await liftHold(adminId, h.id, "done");
    expect(await prisma.message.count()).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: fanId } })).erasureDeferredAt).toBeNull();
  });
});

describe("register of requisitions", () => {
  it("holds the accounts named, journals every view, stores files privately and exports one hashed package", async () => {
    await prisma.connectionLog.create({ data: { userId: fanId, ip: "203.0.113.9", method: "password", success: true } });
    await prisma.kycSession.create({ data: { creatorId: (await prisma.creator.findUniqueOrThrow({ where: { userId: creatorUserId } })).id, provider: "mock", externalId: "k1", url: "https://kyc.test/doc", status: "APPROVED" } });
    const { id } = await createRequisition(adminId, {
      authority: "Brigade de protection des mineurs", reference: "PV 2026/123", receivedAt: "2026-11-30T10:00:00Z", subject: "Identification",
      dataConcerned: "Accounts fan and lunarivera", accounts: ["fan", "@lunarivera"], requested: ["connectionLogs", "purchases", "messages", "moderation"], confidential: true,
    });
    expect(await isUserHeld(prisma, fanId)).toBe(true);
    expect(await isUserHeld(prisma, creatorUserId)).toBe(true);
    const r = await getRequisition(adminId, id);
    expect(r.accounts.map((a) => a.username)).toEqual(["fan", "lunarivera"]);
    expect(await prisma.moderationLog.count({ where: { action: "VIEW_REQUISITION", targetId: id } })).toBe(1);

    const pdf = Buffer.from("%PDF-1.4\n% test\n");
    const file = await addRequisitionFile(adminId, id, { name: "réquisition.pdf", data: pdf });
    await expect(addRequisitionFile(adminId, id, { name: "x.html", data: Buffer.from("<html>") })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const back = await requisitionFile(adminId, file.id);
    expect(back.data.equals(pdf)).toBe(true);
    expect(back.key).toMatch(/^legal\/[0-9a-f]{32}\.pdf$/);
    expect(await prisma.moderationLog.count({ where: { action: "VIEW_REQUISITION_FILE" } })).toBe(1);

    const out = await exportRequisition(adminId, id);
    expect(createHash("sha256").update(out.bytes).digest("hex")).toBe(out.sha256);
    const pkg = JSON.parse(out.bytes.toString("utf8"));
    expect(pkg).toMatchObject({ format: "onlycase-requisition-export/1", requisition: { reference: "PV 2026/123" } });
    expect(pkg.accounts[0].identity).toMatchObject({ email: "fan@test.local", username: "fan" });
    expect(pkg.accounts[0].connectionLogs).toMatchObject([{ ip: "203.0.113.9", method: "password" }]);
    expect(pkg.accounts[1].identity.creator).toMatchObject({ handle: "lunarivera", kycStatus: "APPROVED" });
    // KYC: the status, never the documents or the provider's link.
    expect(out.bytes.toString("utf8")).not.toContain("kyc.test");
    expect(pkg.accounts[0].openings).toBeUndefined();
    expect(await prisma.requisitionExport.findFirstOrThrow()).toMatchObject({ requisitionId: id, sha256: out.sha256, size: out.bytes.length });
    expect(await prisma.moderationLog.count({ where: { action: "EXPORT_REQUISITION" } })).toBe(1);
  });

  it("is the super admin's only; any ADMIN while SUPER_ADMIN_EMAIL is unset, with a warning", async () => {
    expect(requisitionAccess({ email: "admin@test.local", role: "ADMIN" })).toEqual({ allowed: true, fallback: true });
    expect(requisitionAccess({ email: "fan@test.local", role: "USER" }).allowed).toBe(false);
    process.env.SUPER_ADMIN_EMAIL = "boss@test.local";
    expect(requisitionAccess({ email: "admin@test.local", role: "ADMIN" })).toEqual({ allowed: false, fallback: false });
    expect(requisitionAccess({ email: "boss@test.local", role: "ADMIN" })).toEqual({ allowed: true, fallback: false });
    await asAdmin();
    expect((await requisitionsRoute(new Request("http://app.test/api/admin/requisitions"), undefined)).status).toBe(404);
    const { id } = await createRequisition(adminId, { authority: "A", reference: "R", receivedAt: "2026-11-30", subject: "s", dataConcerned: "", accounts: ["fan"] });
    const res = await exportRoute(new Request(`http://app.test/api/admin/requisitions/${id}/export`, { method: "POST" }), { params: Promise.resolve({ id }) });
    expect(res.status).toBe(404);
    // Moderators who may not open the register still see the takedowns, and are told so.
    process.env.SUPER_ADMIN_EMAIL = "admin@test.local";
    const legal = await (await legalRoute(new Request("http://app.test/api/admin/legal"), undefined)).json();
    expect(legal.access).toEqual({ register: true, fallback: false });
    const ok = await exportRoute(new Request(`http://app.test/api/admin/requisitions/${id}/export`, { method: "POST" }), { params: Promise.resolve({ id }) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("x-content-sha256")).toBe((await prisma.requisitionExport.findFirstOrThrow()).sha256);
  });
});
