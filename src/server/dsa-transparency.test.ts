import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET as transparencyRoute } from "@/app/api/admin/transparency/route";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { decideOnComplaint, decideOnNotice, submitComplaint, submitNotice, type NoticeInput } from "./dsa";
import { breakdown, defaultPeriods, durations, parsePeriod, transparencyCounts, transparencyReport } from "./dsa-transparency";
import { resetFlagCache } from "./flags";
import { banUser, decideOnPhoto, reportPhoto } from "./moderation";
import { createSession } from "./session";
import { createUser } from "./users";

const sent: { to: string; kind: string; text: string }[] = [];
vi.mock("./mail", async (orig) => ({
  ...(await orig<typeof import("./mail")>()),
  appUrl: () => "http://app.test",
  sendMail: vi.fn(async (m: { to: string; kind: string; text: string }) => { sent.push(m); }),
}));
let sessionToken: string | null = null;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-transp-")); });

let adminId: string, fanId: string, seriesSlug: string, creatorHandle: string, photo1: string, photo2: string;
const newUser = async (name: string) => {
  const u = await createUser({ email: `${name}@test.local`, username: name, ageVerifiedAt: new Date() });
  return (await prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date() } })).id;
};

beforeEach(async () => {
  await resetDb();
  // The public DSA tools (notices, statements of reasons e-mailed on member reports) are behind the flag `dsa`, off by
  // default; the report itself is for moderators and does not depend on it.
  await prisma.featureFlag.create({ data: { key: "dsa", enabled: true } });
  resetFlagCache();
  sent.length = 0;
  sessionToken = null;
  const demo = await createDemoSeries();
  seriesSlug = demo.series.slug;
  creatorHandle = demo.creator.handle;
  [photo1, photo2] = (await prisma.photo.findMany({ where: { seriesId: demo.series.id, isBonus: false }, orderBy: { number: "asc" }, take: 2 })).map((p) => p.id);
  adminId = await newUser("admin");
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
  fanId = await newUser("fan");
});

let ip = 0;
const ctx = () => ({ ip: `203.0.113.${++ip % 250}`, userId: null, locale: "en" as const });
const notice = (over: Partial<NoticeInput> = {}): NoticeInput => ({
  targetType: "photo", targetId: photo1, reason: "PRIVACY", explanation: "This is me.", name: "Ana Martin", email: "ana@x.fr", goodFaith: true, ...over,
});
const linkOf = (text: string) => {
  const url = new URL(text.match(/http:\/\/app\.test\/dsa\/complaint\?\S+/)![0]);
  const kind = url.searchParams.has("s") ? ("s" as const) : ("n" as const);
  return { kind, id: url.searchParams.get(kind)!, token: url.searchParams.get("t")! };
};
const HOUR = 3_600_000;
const day = (d: Date) => d.toISOString().slice(0, 10);
const recent = () => ({ from: new Date(`${day(new Date(Date.now() - 2 * 86_400_000))}T00:00:00Z`), to: new Date(`${day(new Date())}T00:00:00Z`) });

/**
 * 8 notices (6 privacy, 1 scam, 1 child abuse anonymous), 7 decided (4 no action, a photo removed, a collection restricted, an
 * account suspended); on members' reports a photo hidden automatically then removed (statement); a ban on the moderators' own
 * initiative; 3 complaints (one maintained, one partly reversed, one open).
 */
async function seed() {
  const privacy = [];
  for (let i = 0; i < 6; i++) privacy.push((await submitNotice(notice(), ctx())).id);
  const scam = (await submitNotice(notice({ targetType: "series", targetId: seriesSlug, reason: "SCAM_OR_FRAUD" }), ctx())).id;
  const csam = (await submitNotice(notice({ targetType: "creator", targetId: creatorHandle, reason: "CHILD_SEXUAL_ABUSE", name: null, email: null }), ctx())).id;

  await decideOnNotice(adminId, privacy[0], { decision: "REMOVED", ground: "ILLEGAL", clause: "Civil Code, art. 9", facts: "f" });
  const removedLink = linkOf(sent.filter((m) => m.kind === "DSA_STATEMENT").at(-1)!.text);
  for (const id of privacy.slice(1, 5)) await decideOnNotice(adminId, id, { decision: "NO_ACTION" });

  // Members' reports: a serious one hides the photo at once, then a moderator removes it (statement, own initiative).
  await prisma.inventoryItem.create({ data: { userId: fanId, photoId: photo2, quantity: 1, source: "DRAW" } });
  await reportPhoto(fanId, photo2, { reason: "MINOR" });
  await decideOnPhoto(adminId, photo2, "remove", null, "Looks under 18.");
  const ownLink = linkOf(sent.filter((m) => m.kind === "DSA_STATEMENT").at(-1)!.text);
  await banUser(adminId, fanId, "spam");

  await decideOnNotice(adminId, scam, { decision: "RESTRICTED", ground: "TERMS", clause: "Terms of use, art. 6", facts: "f" });
  const scamLink = linkOf(sent.filter((m) => m.kind === "DSA_NOTICE_DECIDED").at(-1)!.text);

  const c1 = await submitComplaint({ ...removedLink, body: "It is my photo." }, ctx());
  await decideOnComplaint(adminId, c1.id, { outcome: "UPHELD", note: "n" });
  const c2 = await submitComplaint({ ...ownLink, body: "I am 25." }, ctx());
  await prisma.statement.update({ where: { id: ownLink.id }, data: { effects: {} } }); // made before effects existed: PARTIAL
  await decideOnComplaint(adminId, c2.id, { outcome: "REVERSED", note: "n" });
  await submitComplaint({ ...scamLink, body: "Still a scam." }, ctx());

  await decideOnNotice(adminId, csam, { decision: "ACCOUNT_SUSPENDED", ground: "ILLEGAL", clause: "French Criminal Code, art. 227-23", facts: "f" });

  // Times to decide: 1, 2, 3, 4, 5, 6 and 10 hours.
  const decided = await prisma.notice.findMany({ where: { status: "DECIDED" }, orderBy: { resolvedAt: "asc" } });
  for (const [i, n] of decided.entries()) await prisma.notice.update({ where: { id: n.id }, data: { createdAt: new Date(n.resolvedAt!.getTime() - [1, 2, 3, 4, 5, 6, 10][i] * HOUR) } });
}

describe("DSA transparency report", () => {
  it("counts notices, decisions, own initiatives, complaints and suspensions", async () => {
    await seed();
    const c = await transparencyCounts(recent());
    expect(c.noticesByCategory).toEqual({
      CHILD_SEXUAL_ABUSE: 1, NON_CONSENSUAL_INTIMATE: 0, HATE_OR_VIOLENCE: 0, TERRORISM: 0, INTELLECTUAL_PROPERTY: 0, PRIVACY: 6, SCAM_OR_FRAUD: 1, OTHER_ILLEGAL: 0,
    });
    expect(c.decisionsByType).toEqual({ NO_ACTION: 4, REMOVED: 1, RESTRICTED: 1, ACCOUNT_SUSPENDED: 1 });
    expect(c.decisionsByGround).toEqual({ ILLEGAL: 2, TERMS: 1, NONE: 4 });
    expect([...c.decisionDurations].sort((a, b) => a - b).map((ms) => Math.round(ms / HOUR))).toEqual([1, 2, 3, 4, 5, 6, 10]);
    // The notice decisions' own hide, suspension and ban are not counted as own initiatives; the automatic hide is apart.
    expect(c.own).toEqual({ HIDE_PHOTO: 1, AUTOMATIC_HIDE_PHOTO: 1, SUSPEND_SERIES: 0, BAN_USER: 1, REJECT_PHOTO: 0, REJECT_SERIES: 0, MESSAGE_REPORT_ACTIONED: 0 });
    expect(await prisma.moderationLog.count({ where: { action: { in: ["HIDE_PHOTO", "SUSPEND_SERIES", "BAN_USER"] } } })).toBe(6);
    expect(c.ownStatementsByType).toEqual({ REMOVED: 1, RESTRICTED: 0, ACCOUNT_SUSPENDED: 0 });
    expect(c.ownStatementsByGround).toEqual({ ILLEGAL: 0, TERMS: 1 });
    expect(c.complaintsByComplainant).toEqual({ PERSON_AFFECTED: 2, NOTIFIER: 1 });
    expect(c.complaintsOpen).toBe(1);
    expect(c.outcomes).toEqual({ MAINTAINED: 1, REVERSED: 0, PARTIALLY_REVERSED: 1 });
    expect(c.complaintDurations).toHaveLength(2);
    expect(c.suspensions).toEqual({ ON_NOTICES: 1, OWN_INITIATIVE: 1 });

    // Published: small counts floored, durations in hours.
    const r = await transparencyReport(recent());
    expect(r.notices).toEqual({
      received: 8,
      byCategory: { CHILD_SEXUAL_ABUSE: "<5", NON_CONSENSUAL_INTIMATE: 0, HATE_OR_VIOLENCE: 0, TERRORISM: 0, INTELLECTUAL_PROPERTY: 0, PRIVACY: 6, SCAM_OR_FRAUD: "<5", OTHER_ILLEGAL: 0 },
      bySource: { INDIVIDUALS: 8, TRUSTED_FLAGGERS: 0, AUTHORITIES: 0 },
      authorityOrders: 0,
    });
    expect(r.noticeDecisions).toEqual({
      total: 7, byType: { NO_ACTION: "<5", REMOVED: "<5", RESTRICTED: "<5", ACCOUNT_SUSPENDED: "<5" }, byGround: { ILLEGAL: "<5", TERMS: "<5", NONE: "<5" }, medianHours: 4, p90Hours: 10,
    });
    expect(r.ownInitiative.total).toBe("<5");
    expect(r.complaints).toEqual({ received: "<5", byComplainant: { PERSON_AFFECTED: "<5", NOTIFIER: "<5" }, stillOpen: "<5", decided: "<5", outcomes: { MAINTAINED: "<5", REVERSED: 0, PARTIALLY_REVERSED: "<5" }, medianHours: null });
    expect(r.accountSuspensions).toEqual({ total: "<5", ON_NOTICES: "<5", OWN_INITIATIVE: "<5" });
    expect(r.automatedMeans).toEqual({ contentAnalysis: "none", automatedHiding: "pending human review", automaticHides: "<5", decisionAfterReview: "moderator" });
    expect(r.smallCountFloor).toBe(5);

    // No personal data: no e-mail, no id, no name, no label, no free text.
    const json = JSON.stringify(r);
    expect(json).not.toMatch(/[^\s@"]+@[^\s@"]+\.[a-z]+/i);
    expect(json).not.toMatch(/\bc[a-z0-9]{20,}\b/);
    const ids = [
      ...(await prisma.user.findMany()).flatMap((u) => [u.id, u.username, u.email]),
      ...(await prisma.notice.findMany()).flatMap((n) => [n.id, n.targetId, n.targetLabel, n.explanation]),
      ...(await prisma.photo.findMany()).flatMap((p) => [p.id, p.title]), creatorHandle, seriesSlug, "Ana Martin", "Golden Hour", "I am 25.",
    ];
    for (const s of ids) expect(json.includes(s), s).toBe(false);
  });

  it("small counts: 1 to 4 hidden, and one more cell when a single one would be found back from the total", () => {
    expect(breakdown({ a: 10, b: 2, c: 7, d: 0 })).toEqual({ a: 10, b: "<5", c: "<5", d: 0 });
    expect(breakdown({ a: 10, b: 2, c: 3 })).toEqual({ a: 10, b: "<5", c: "<5" });
    expect(breakdown({ a: 10, b: 0, c: 5 })).toEqual({ a: 10, b: 0, c: 5 });
    expect(breakdown({ a: 3, b: 0 })).toEqual({ a: "<5", b: 0 });
    expect(durations([1, 2, 3, 4].map((h) => h * HOUR))).toEqual({ median: null, p90: null });
    expect(durations([1, 2, 3, 4, 5].map((h) => h * HOUR))).toEqual({ median: 3, p90: 5 });
    expect(durations([1, 2, 3, 4, 5, 6, 7, 8, 9, 30].map((h) => h * HOUR))).toEqual({ median: 5.5, p90: 9 });
  });

  it("period: calendar days in UTC, both included; the previous year by default", async () => {
    const at = async (iso: string) => {
      await prisma.notice.create({ data: { targetType: "PHOTO", targetId: photo1, targetLabel: "x", location: "x", reason: "PRIVACY", explanation: "x", createdAt: new Date(iso) } });
    };
    for (const iso of ["2024-12-31T23:59:59.999Z", "2025-01-01T00:00:00.000Z", "2025-12-31T23:59:59.999Z", "2026-01-01T00:00:00.000Z"]) await at(iso);
    const now = new Date("2026-12-01T10:00:00Z");
    expect(defaultPeriods(now)).toEqual({ previousYear: { from: "2025-01-01", to: "2025-12-31" }, yearToDate: { from: "2026-01-01", to: "2026-12-01" } });
    const p = parsePeriod(null, null, now);
    expect([p.from.toISOString(), p.to.toISOString()]).toEqual(["2025-01-01T00:00:00.000Z", "2025-12-31T00:00:00.000Z"]);
    expect((await transparencyCounts(p)).noticesByCategory.PRIVACY).toBe(2);
    expect((await transparencyCounts(parsePeriod("2026-01-01", "2026-01-01", now))).noticesByCategory.PRIVACY).toBe(1);
    expect((await transparencyCounts(parsePeriod("2026-01-01", null, now))).noticesByCategory.PRIVACY).toBe(1);
    expect((await transparencyReport(p, now)).period).toEqual({ from: "2025-01-01", to: "2025-12-31" });
    for (const [f, t] of [["2025-02-30", "2025-03-01"], ["2025-1-1", "2025-02-01"], ["2025-03-01", "2025-02-01"], ["2020-01-01", "2023-12-31"]]) {
      expect(() => parsePeriod(f, t, now), `${f} ${t}`).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    }
  });

  it("the route is for moderators only", async () => {
    const get = (q = "") => transparencyRoute(new Request(`http://app.test/api/admin/transparency${q}`), undefined);
    expect((await get()).status).toBe(401);
    sessionToken = (await createSession(fanId)).token;
    expect((await get()).status).toBe(404);
    sessionToken = (await createSession(adminId)).token;
    const y = new Date().getUTCFullYear();
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).period).toEqual({ from: `${y - 1}-01-01`, to: `${y - 1}-12-31` });
    const today = day(new Date());
    expect((await (await get(`?from=${y}-01-01&to=${today}`)).json()).period).toEqual({ from: `${y}-01-01`, to: today });
    expect((await get("?from=2025-13-01")).status).toBe(400);
  });
});
