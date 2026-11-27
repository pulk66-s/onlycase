import { randomUUID } from "node:crypto";
import { access, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RETENTION_DAYS, type RetentionKey } from "@/lib/retention";
import { resetDb } from "../../test/db";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { setFlag } from "./flags";
import { confirmPayment, createPurchase } from "./purchases";
import { PROTECTED_TABLES, purgeExpiredData, RULES, runDailyRetention } from "./retention";
import { rotateSeed, setClientSeed } from "./seeds";
import { saveAttachment } from "./storage";
import { createUser } from "./users";

const DAY = 86_400_000;
/** One day past the period of `key`, and one day short of it. */
const old = (key: RetentionKey) => new Date(Date.now() - (RETENTION_DAYS[key] + 1) * DAY);
const fresh = (key: RetentionKey) => new Date(Date.now() - (RETENTION_DAYS[key] - 1) * DAY);

let userId: string;
let otherId: string;
let adminId: string;

beforeEach(async () => {
  await resetDb();
  process.env.STORAGE_DIR = await mkdtemp(path.join(tmpdir(), "oc-retention-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  const make = async (email: string, username: string) => {
    const u = await createUser({ email, username, ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() });
    return (await prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date() } })).id;
  };
  userId = await make("m@test.local", "member");
  otherId = await make("o@test.local", "other");
  adminId = await make("a@test.local", "admin");
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
});

/**
 * Two rows per rule, one past its period and one still within it (plus the rows a rule must spare even when old). Returns the
 * keys of the stored attachment files.
 */
async function seedRows() {
  const demo = await createDemoSeries();
  const series = await prisma.series.findFirstOrThrow({ include: { photos: { take: 2 } } });
  const creatorId = demo.creator.id;
  const [p1, p2] = series.photos;
  const tok = () => randomUUID();

  for (const at of [old("session"), fresh("session")]) {
    await prisma.session.create({ data: { tokenHash: tok(), userId, expiresAt: at } });
    await prisma.apiToken.create({ data: { userId, name: "t", tokenHash: tok(), scopes: ["read"], expiresAt: at } });
  }
  await prisma.session.create({ data: { tokenHash: tok(), userId, expiresAt: new Date(Date.now() + DAY) } });
  await prisma.emailToken.create({ data: { userId, purpose: "VERIFY_EMAIL", tokenHash: tok(), expiresAt: old("emailToken") } });
  await prisma.emailToken.create({ data: { userId, purpose: "RESET_PASSWORD", tokenHash: tok(), expiresAt: new Date(Date.now() + DAY), usedAt: old("emailToken") } });
  await prisma.emailToken.create({ data: { userId, purpose: "RESET_PASSWORD", tokenHash: tok(), expiresAt: fresh("emailToken") } });

  for (const k of ["rateLimitHit", "emailLog", "connectionLog", "spendAlert", "moderationLog"] as const) {
    for (const at of [old(k), fresh(k)]) {
      if (k === "rateLimitHit") await prisma.rateLimitHit.create({ data: { key: "login:x", at } });
      if (k === "emailLog") await prisma.emailLog.create({ data: { to: "m@test.local", kind: "VERIFY", subject: "s", status: "SENT", createdAt: at } });
      if (k === "connectionLog") await prisma.connectionLog.create({ data: { ip: "203.0.113.7", method: "password", success: true, userId, createdAt: at } });
      if (k === "spendAlert") await prisma.spendAlert.create({ data: { userId, level: "80", createdAt: at } });
      if (k === "moderationLog") await prisma.moderationLog.create({ data: { action: "HIDE_PHOTO", targetType: "photo", targetId: p1.id, targetLabel: "p", createdAt: at } });
    }
  }

  // Seeds: one used by openings (kept however old), one revealed without any opening (purged), one revealed recently.
  await setClientSeed(userId, "retention");
  const purchase = await createPurchase({ userId, caseSlug: "golden-hour", quantity: 1, idempotencyKey: randomUUID(), provider: "mock" });
  await confirmPayment(purchase.id, `ref_${purchase.id}`);
  await rotateSeed(userId); // reveals the seed behind the openings
  await rotateSeed(userId); // reveals one never used
  await rotateSeed(userId); // and another, kept fresh
  const revealed = await prisma.serverSeed.findMany({ where: { revealedAt: { not: null } }, orderBy: { createdAt: "asc" } });
  expect(revealed).toHaveLength(3);
  await prisma.serverSeed.updateMany({ where: { id: { in: [revealed[0].id, revealed[1].id] } }, data: { revealedAt: old("unusedRevealedSeed") } });
  await prisma.serverSeed.update({ where: { id: revealed[2].id }, data: { revealedAt: fresh("unusedRevealedSeed") } });
  // The invoice and the openings are older than every period: never touched.
  await prisma.$executeRaw`UPDATE "Purchase" SET "createdAt" = ${old("moderationLog")}`;

  for (const [status, at] of [["DECLINED", old("kycSession")], ["EXPIRED", fresh("kycSession")], ["APPROVED", old("kycSession")]] as const) {
    const k = await prisma.kycSession.create({ data: { creatorId, provider: "test", externalId: tok(), url: "https://kyc.test", status } });
    await prisma.$executeRaw`UPDATE "KycSession" SET "updatedAt" = ${at} WHERE "id" = ${k.id}`;
  }

  await prisma.accessRequest.create({ data: { email: "rejected@x.fr", firstName: "A", lastName: "B", status: "REJECTED", reviewedAt: old("accessRequest") } });
  await prisma.accessRequest.create({ data: { email: "pending@x.fr", firstName: "A", lastName: "B", createdAt: old("accessRequest") } });
  await prisma.accessRequest.create({ data: { email: "recent@x.fr", firstName: "A", lastName: "B", status: "REJECTED", reviewedAt: fresh("accessRequest") } });
  await prisma.accessRequest.create({ data: { email: "invited@x.fr", firstName: "A", lastName: "B", status: "APPROVED", reviewedAt: old("accessRequest"), inviteExpiresAt: new Date(Date.now() + DAY) } });
  await prisma.accessRequest.create({ data: { email: "m@test.local", firstName: "A", lastName: "B", status: "APPROVED", reviewedAt: old("accessRequest"), userId } });

  // Conversations: stale (purged with its 2 messages), stale but reported (kept), recent (kept).
  const stale = await prisma.conversation.create({ data: { userId, creatorId, lastMessageAt: old("conversation") } });
  const reported = await prisma.conversation.create({ data: { userId: otherId, creatorId, lastMessageAt: old("conversation") } });
  const recent = await prisma.conversation.create({ data: { userId: adminId, creatorId, lastMessageAt: fresh("conversation") } });
  for (const c of [stale, stale, reported, recent]) await prisma.message.create({ data: { conversationId: c.id, senderId: c.userId, body: "hi" } });
  await prisma.messageReport.create({ data: { reporterId: otherId, reportedUserId: demo.creator.userId, conversationId: reported.id, reason: "SPAM" } });
  await prisma.messageReport.create({ data: { reporterId: adminId, reportedUserId: demo.creator.userId, conversationId: recent.id, reason: "SPAM", status: "DISMISSED", resolvedAt: old("resolvedReport") } });

  await prisma.report.create({ data: { reporterId: userId, photoId: p1.id, reason: "OTHER", status: "DISMISSED", resolvedAt: old("resolvedReport") } });
  await prisma.report.create({ data: { reporterId: otherId, photoId: p1.id, reason: "OTHER", createdAt: old("resolvedReport") } }); // still open
  await prisma.report.create({ data: { reporterId: userId, photoId: p2.id, reason: "OTHER", status: "ACTIONED", resolvedAt: fresh("resolvedReport") } });
  await prisma.seriesReport.create({ data: { reporterId: userId, seriesId: series.id, reason: "OTHER", status: "ACTIONED", resolvedAt: old("resolvedReport") } });

  const rated = await prisma.feedback.create({ data: { userId, kind: "BUG", message: "rated", status: "RESOLVED", resolvedAt: old("resolvedFeedback") } });
  await prisma.betaPoint.create({ data: { userId, reason: "FEEDBACK", sourceId: rated.id, points: 5 } });
  await prisma.feedback.create({ data: { userId, kind: "BUG", message: "old", status: "RESOLVED", resolvedAt: old("resolvedFeedback") } });
  await prisma.feedback.create({ data: { userId, kind: "IDEA", message: "open", createdAt: old("resolvedFeedback") } });

  const zip = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
  const files: string[] = [];
  for (const [status, at] of [["SHIPPED", old("closedFeatureAttachment")], ["REJECTED", fresh("closedFeatureAttachment")], ["IN_PROGRESS", old("closedFeatureAttachment")]] as const) {
    const saved = await saveAttachment(zip);
    files.push(saved.key);
    await prisma.featureRequest.create({
      data: { userId, title: status, description: "d", status, statusChangedAt: at, attachments: { create: { name: "a.zip", storageKey: saved.key, size: saved.size } } },
    });
  }

  await prisma.budgetRequest.create({ data: { userId, amountCents: 100, justification: "j", status: "APPROVED", reviewedAt: old("decidedBudgetRequest") } });
  await prisma.budgetRequest.create({ data: { userId, amountCents: 100, justification: "j", createdAt: old("decidedBudgetRequest") } }); // pending
  return files;
}

/** What one pass over the rows of seedRows() deletes, per table. */
const EXPECTED = {
  Session: 1, ApiToken: 1, EmailToken: 2, RateLimitHit: 1, EmailLog: 1, ConnectionLog: 1, ServerSeed: 1, KycSession: 1, AccessRequest: 2,
  Message: 2, Conversation: 1, Report: 1, SeriesReport: 1, MessageReport: 1, Feedback: 1, FeatureRequestAttachment: 1, SpendAlert: 1,
  BudgetRequest: 1, ModerationLog: 1,
};
const TOTAL = Object.values(EXPECTED).reduce((a, b) => a + b, 0);

const exists = (key: string) => access(path.join(process.env.STORAGE_DIR!, key)).then(() => true, () => false);

async function snapshot() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const out: Record<string, number> = {};
  for (const { tablename } of tables) out[tablename] = Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${tablename}"`))[0].n);
  return out;
}

describe("retention purge", () => {
  it("never has a rule on invoices, purchases, openings, the shard ledger or accounts", () => {
    for (const t of PROTECTED_TABLES) expect(RULES.map((r) => r.table)).not.toContain(t);
    for (const r of RULES) expect(Object.keys(RETENTION_DAYS)).toContain(r.period);
  });

  it("dry run: counts, table by table, the rows past their period, and deletes nothing", async () => {
    const files = await seedRows();
    const before = await snapshot();
    const r = await purgeExpiredData({ dryRun: true });
    expect(r).toMatchObject({ dryRun: true, total: TOTAL });
    expect(Object.fromEntries(Object.entries(r.counts).filter(([, n]) => n > 0))).toEqual(EXPECTED);
    expect(await snapshot()).toEqual(before);
    expect(await Promise.all(files.map(exists))).toEqual([true, true, true]);
    expect(await prisma.moderationLog.count({ where: { action: "RETENTION_PURGE" } })).toBe(0);
  });

  it("deletes only the rows past their period, spares what is still in use, and is idempotent", async () => {
    const files = await seedRows();
    const before = await snapshot();
    const r = await purgeExpiredData({ dryRun: false, batch: 1 }); // one row per statement: the loop goes on until a batch comes back short
    expect(r.counts).toMatchObject(EXPECTED);
    expect(r.total).toBe(TOTAL);

    const after = await snapshot();
    for (const [table, n] of Object.entries(before)) {
      const purged = EXPECTED[table as keyof typeof EXPECTED] ?? 0;
      // The purge adds its own journal entry.
      expect(after[table], table).toBe(n - purged + (table === "ModerationLog" ? 1 : 0));
    }
    for (const t of PROTECTED_TABLES) expect(after[t], t).toBe(before[t]);

    // What stays is what each rule must spare.
    expect(await prisma.session.count({ where: { expiresAt: { lt: old("session") } } })).toBe(0);
    expect(await prisma.serverSeed.count({ where: { openings: { some: {} } } })).toBe(1);
    expect((await prisma.kycSession.findMany({ select: { status: true }, orderBy: { status: "asc" } })).map((k) => k.status)).toEqual(["APPROVED", "EXPIRED"]);
    expect((await prisma.accessRequest.findMany({ select: { email: true }, orderBy: { email: "asc" } })).map((a) => a.email)).toEqual(["invited@x.fr", "m@test.local", "recent@x.fr"]);
    expect(await prisma.conversation.count()).toBe(2);
    expect(await prisma.messageReport.findMany({ select: { status: true } })).toEqual([{ status: "OPEN" }]);
    expect((await prisma.feedback.findMany({ select: { message: true }, orderBy: { message: "asc" } })).map((f) => f.message)).toEqual(["open", "rated"]);
    expect(await prisma.featureRequest.count()).toBe(3);
    expect(await Promise.all(files.map(exists))).toEqual([false, true, true]);

    const journal = await prisma.moderationLog.findFirstOrThrow({ where: { action: "RETENTION_PURGE" } });
    expect(journal).toMatchObject({ adminId: null, targetType: "retention", targetLabel: "Retention purge" });
    expect(journal.note).toContain(`${TOTAL} rows: Session 1 · ApiToken 1 · EmailToken 2`);

    const again = await purgeExpiredData({ dryRun: false });
    expect(again.total).toBe(0);
    expect(await snapshot()).toEqual(after);
  });

  it("the daily job only counts while the retentionPurge flag is off, and deletes once it is on", async () => {
    await seedRows();
    const before = await snapshot();
    const off = await runDailyRetention();
    expect(off).toMatchObject({ dryRun: true, total: TOTAL });
    expect(await snapshot()).toEqual(before);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("[retention] dry run, would delete: Session 1"));

    await setFlag(adminId, "retentionPurge", true);
    const on = await runDailyRetention();
    expect(on).toMatchObject({ dryRun: false, total: TOTAL });
    expect(await prisma.connectionLog.count()).toBe(1);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("[retention] deleted: Session 1"));
  });

  it("keeps connection logs for a year, to the day", async () => {
    const day = (n: number) => new Date(Date.now() - n * DAY);
    for (const n of [364, 366, 800]) await prisma.connectionLog.create({ data: { ip: "203.0.113.7", method: "google", success: false, reason: "BANNED", createdAt: day(n) } });
    expect(RETENTION_DAYS.connectionLog).toBe(365);
    expect((await purgeExpiredData({ dryRun: false })).counts.ConnectionLog).toBe(2);
    expect((await prisma.connectionLog.findMany()).map((c) => Math.round((Date.now() - c.createdAt.getTime()) / DAY))).toEqual([364]);
  });
});
