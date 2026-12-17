import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RETENTION_DAYS, type RetentionKey } from "@/lib/retention";
import { resetDb } from "../../test/db";
import { settleBackground } from "@/server/background";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { setFlag } from "./flags";
import { confirmPayment, createPurchase } from "./purchases";
import { PROTECTED_TABLES, purgeExpiredData, RULES, runDailyRetention, withHolds } from "./retention";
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
  // Sign-ins waiting for their two-factor code: expired 2 days ago (purged), just expired and still live (kept).
  for (const at of [old("twoFactorChallenge"), fresh("twoFactorChallenge"), new Date(Date.now() + 600_000)]) {
    await prisma.twoFactorChallenge.create({ data: { tokenHash: tok(), userId, method: "password", expiresAt: at } });
  }

  for (const k of ["rateLimitHit", "storageUpload", "emailLog", "connectionLog", "spendAlert", "moderationLog"] as const) {
    for (const at of [old(k), fresh(k)]) {
      if (k === "rateLimitHit") await prisma.rateLimitHit.create({ data: { key: `report:${userId}`, at } });
      if (k === "storageUpload") await prisma.storageUpload.create({ data: { userId, kind: "photo", bytes: 1000, createdAt: at } });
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
  await settleBackground(); // its invoice is issued after the answer
  await rotateSeed(userId); // reveals the seed behind the openings
  await rotateSeed(userId); // reveals one never used
  await rotateSeed(userId); // and another, kept fresh
  const revealed = await prisma.serverSeed.findMany({ where: { revealedAt: { not: null } }, orderBy: { createdAt: "asc" } });
  expect(revealed).toHaveLength(3);
  await prisma.serverSeed.updateMany({ where: { id: { in: [revealed[0].id, revealed[1].id] } }, data: { revealedAt: old("unusedRevealedSeed") } });
  await prisma.serverSeed.update({ where: { id: revealed[2].id }, data: { revealedAt: fresh("unusedRevealedSeed") } });
  // The invoice and the openings are older than every period: never touched.
  await prisma.$executeRaw`UPDATE "Purchase" SET "createdAt" = ${old("moderationLog")}`;

  for (const [status, at] of [["DECLINED", old("kycSession")], ["EXPIRED", fresh("kycSession")], ["APPROVED", old("kycSession")], ["PENDING", new Date()]] as const) {
    const k = await prisma.kycSession.create({ data: { creatorId, provider: "test", externalId: tok(), url: "https://kyc.test", status } });
    await prisma.$executeRaw`UPDATE "KycSession" SET "updatedAt" = ${at} WHERE "id" = ${k.id}`;
  }
  for (const [status, at] of [["DECLINED", old("kycSession")], ["EXPIRED", fresh("kycSession")], ["APPROVED", old("kycSession")], ["PENDING", new Date()]] as const) {
    const a = await prisma.ageCheckSession.create({ data: { userId, provider: "test", externalId: tok(), url: "https://age.test", status } });
    await prisma.$executeRaw`UPDATE "AgeCheckSession" SET "updatedAt" = ${at} WHERE "id" = ${a.id}`;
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
  // About a threat or a minor: evidence kept 5 years, not 1.
  await prisma.messageReport.create({ data: { reporterId: userId, reportedUserId: demo.creator.userId, conversationId: recent.id, reason: "THREAT", status: "ACTIONED", resolvedAt: old("resolvedReport") } });
  await prisma.messageReport.create({ data: { reporterId: otherId, reportedUserId: demo.creator.userId, conversationId: recent.id, reason: "MINOR", status: "ACTIONED", resolvedAt: old("seriousMessageReport") } });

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

  // DSA: a decided notice past its period goes, an open one stays; a statement past its period goes unless a complaint about it
  // is open; a decided complaint past its period goes.
  const notice = (data: object) => prisma.notice.create({ data: { targetType: "PHOTO", targetId: p1.id, targetLabel: "p", location: "x", reason: "PRIVACY", explanation: "e", ...data } });
  await notice({ status: "DECIDED", decision: "NO_ACTION", resolvedAt: old("resolvedReport") });
  await notice({ status: "DECIDED", decision: "NO_ACTION", resolvedAt: fresh("resolvedReport") });
  await notice({ createdAt: old("resolvedReport") });
  const statement = (createdAt: Date) => prisma.statement.create({
    data: { userId, decision: "REMOVED", targetType: "photo", targetId: p1.id, targetLabel: "p", ground: "TERMS", clause: "c", facts: "f", appealTokenHash: tok(), createdAt },
  });
  await statement(old("resolvedReport"));
  await statement(fresh("resolvedReport"));
  // One complaint per statement: an open one keeps an old statement; decided ones go after their own period.
  const contested = await statement(old("resolvedReport"));
  await prisma.complaint.create({ data: { statementId: contested.id, body: "b", createdAt: old("resolvedReport") } });
  await prisma.complaint.create({ data: { statementId: (await statement(fresh("resolvedReport"))).id, body: "b", status: "UPHELD", resolvedAt: old("resolvedReport") } });
  await prisma.complaint.create({ data: { statementId: (await statement(fresh("resolvedReport"))).id, body: "b", status: "UPHELD", resolvedAt: fresh("resolvedReport") } });

  await prisma.budgetRequest.create({ data: { userId, amountCents: 100, justification: "j", status: "APPROVED", reviewedAt: old("decidedBudgetRequest") } });
  await prisma.budgetRequest.create({ data: { userId, amountCents: 100, justification: "j", createdAt: old("decidedBudgetRequest") } }); // pending

  await prisma.combatGame.create({ data: { userId, trainerLevel: 1, rulesVersion: "combat-v1", seedHash: "h", decks: {}, status: "WON", finishedAt: old("finishedCombatGame") } });
  await prisma.combatGame.create({ data: { userId, trainerLevel: 1, rulesVersion: "combat-v1", seedHash: "h", decks: {}, status: "LOST", finishedAt: fresh("finishedCombatGame") } });
  await prisma.combatGame.create({ data: { userId, trainerLevel: 1, rulesVersion: "combat-v1", seedHash: "h", decks: {}, createdAt: old("finishedCombatGame") } }); // in progress, played today
  await prisma.combatGame.create({ data: { userId, trainerLevel: 1, rulesVersion: "combat-v1", seedHash: "h", decks: {}, updatedAt: old("idleCombatGame") } }); // left idle
  await prisma.combatGame.create({ data: { userId, trainerLevel: 1, rulesVersion: "combat-v1", seedHash: "h", decks: {}, updatedAt: fresh("idleCombatGame") } });

  for (const [fingerprint, at] of [["old", old("clientError")], ["fresh", fresh("clientError")]] as const) {
    await prisma.clientError.create({ data: { fingerprint, day: at, kind: "error", message: "TypeError: x", frames: [], path: "/", browser: "Chrome 131", firstSeen: at, lastSeen: at } });
  }
  // Identity of closed accounts (flag retainDeletedIdentity), counted from the deletion.
  // Their (pseudonymised) accounts exist, so a hold on the account covers the row.
  for (const [id, at] of [["old", old("retainedIdentity")], ["fresh", fresh("retainedIdentity")]] as const) {
    await prisma.user.create({ data: { id: `u-${id}`, email: `deleted-u-${id}@deleted.invalid`, username: `deleted-u-${id}`, deletedAt: at } });
    await prisma.retainedIdentity.create({ data: { userId: `u-${id}`, deletedAt: at, keyId: "k", ciphertext: Buffer.from([0]) } });
  }
  return files;
}

/** What one pass over the rows of seedRows() deletes, per table. */
const EXPECTED = {
  Session: 1, ApiToken: 1, EmailToken: 2, TwoFactorChallenge: 1, RateLimitHit: 1, StorageUpload: 1, EmailLog: 1, ConnectionLog: 1,
  ServerSeed: 1, KycSession: 1, AgeCheckSession: 1, AccessRequest: 1,
  Message: 2, Conversation: 1, Report: 1, SeriesReport: 1, MessageReport: 2, Complaint: 1, Statement: 1, Notice: 1, Feedback: 1, FeatureRequestAttachment: 1, SpendAlert: 1,
  BudgetRequest: 1, CombatGame: 2, ClientError: 1, RetainedIdentity: 1, ModerationLog: 1,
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
    expect(await prisma.twoFactorChallenge.count()).toBe(2); // the one just expired and the live one
    expect(await prisma.storageUpload.count()).toBe(1); // the one of yesterday
    expect(await prisma.serverSeed.count({ where: { openings: { some: {} } } })).toBe(1);
    expect((await prisma.kycSession.findMany({ select: { status: true } })).map((k) => k.status).sort()).toEqual(["APPROVED", "EXPIRED", "PENDING"]);
    expect((await prisma.ageCheckSession.findMany({ select: { status: true } })).map((k) => k.status).sort()).toEqual(["APPROVED", "EXPIRED", "PENDING"]);
    expect((await prisma.accessRequest.findMany({ select: { email: true }, orderBy: { email: "asc" } })).map((a) => a.email)).toEqual(["invited@x.fr", "m@test.local", "pending@x.fr", "recent@x.fr"]);
    expect(await prisma.conversation.count()).toBe(2);
    expect((await prisma.messageReport.findMany()).map((r) => `${r.reason} ${r.status}`).sort()).toEqual(["SPAM OPEN", "THREAT ACTIONED"]);
    expect((await prisma.feedback.findMany({ select: { message: true }, orderBy: { message: "asc" } })).map((f) => f.message)).toEqual(["open", "rated"]);
    expect(await prisma.featureRequest.count()).toBe(3);
    expect((await prisma.retainedIdentity.findMany()).map((r) => r.userId)).toEqual(["u-fresh"]);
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

  it("skips what another transaction is changing: a stale conversation getting a message keeps it all", async () => {
    const demo = await createDemoSeries();
    const c = await prisma.conversation.create({ data: { userId, creatorId: demo.creator.id, lastMessageAt: old("conversation") } });
    for (const body of ["a", "b"]) await prisma.message.create({ data: { conversationId: c.id, senderId: userId, body } });
    let release!: () => void, locked!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const isLocked = new Promise<void>((r) => { locked = r; });
    // A member replies while the purge runs: the conversation row is being updated, not committed yet.
    const reply = prisma.$transaction(async (tx) => {
      await tx.conversation.update({ where: { id: c.id }, data: { lastMessageAt: new Date() } });
      await tx.message.create({ data: { conversationId: c.id, senderId: userId, body: "new" } });
      locked();
      await held;
    }, { timeout: 30_000 });
    await isLocked;
    const r = await purgeExpiredData({ dryRun: false });
    release();
    await reply;
    expect([r.counts.Message, r.counts.Conversation]).toEqual([0, 0]);
    expect(await prisma.message.count({ where: { conversationId: c.id } })).toBe(3);
    // Once the reply is in, the conversation is recent: the next run spares it too.
    expect((await purgeExpiredData({ dryRun: false })).counts.Conversation).toBe(0);
  });

  it("deletes an identity check only once the provider erased it, and retries a failure on the next run", async () => {
    const demo = await createDemoSeries();
    Object.assign(process.env, { DIDIT_API_KEY: "k", DIDIT_WORKFLOW_ID: "w", DIDIT_WEBHOOK_SECRET: "s", DIDIT_API_URL: "http://didit.test" });
    let failing = true;
    const calls: string[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      calls.push(String(url));
      return new Response(null, { status: failing && String(url).includes("fail") ? 500 : 204 });
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const externalId of ["ok-1", "fail-1"]) {
        const k = await prisma.kycSession.create({ data: { creatorId: demo.creator.id, provider: "didit", externalId, url: "https://kyc.test", status: "DECLINED" } });
        await prisma.$executeRaw`UPDATE "KycSession" SET "updatedAt" = ${old("kycSession")} WHERE "id" = ${k.id}`;
      }
      const first = await purgeExpiredData({ dryRun: false });
      expect([first.counts.KycSession, first.failed]).toEqual([1, { KycSession: 1 }]);
      expect((await prisma.kycSession.findMany()).map((k) => k.externalId)).toEqual(["fail-1"]);
      expect(calls.sort()).toEqual(["http://didit.test/v3/session/fail-1/delete/", "http://didit.test/v3/session/ok-1/delete/"]);
      const journal = await prisma.moderationLog.findFirstOrThrow({ where: { action: "RETENTION_PURGE" } });
      expect(journal.note).toBe("1 rows: KycSession 1 · KycSession erasure failed 1");

      failing = false;
      const second = await purgeExpiredData({ dryRun: false });
      expect([second.counts.KycSession, second.failed]).toEqual([1, {}]);
      expect(await prisma.kycSession.count()).toBe(0);
      // A dry run never calls the provider.
      calls.length = 0;
      await purgeExpiredData({ dryRun: true });
      expect(calls).toEqual([]);
    } finally {
      fetchMock.mockRestore();
      for (const k of ["DIDIT_API_KEY", "DIDIT_WORKFLOW_ID", "DIDIT_WEBHOOK_SECRET", "DIDIT_API_URL"]) delete process.env[k];
    }
  });

  it("the CLI: --dry-run exits 0 and deletes nothing; without the flag or --force it refuses (exit 1); --force deletes", async () => {
    await prisma.session.create({ data: { tokenHash: "h", userId, expiresAt: old("session") } });
    const cli = (...args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
      execFile("npx", ["tsx", "prisma/retention-purge.ts", ...args], { env: process.env }, (e, stdout, stderr) =>
        resolve({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
    });
    const dry = await cli("--dry-run");
    expect(dry.code).toBe(0);
    expect(dry.out).toMatch(/Session\s+1/);
    expect(await prisma.session.count()).toBe(1);
    const refused = await cli();
    expect(refused.code).toBe(1);
    expect(refused.out).toContain("The retentionPurge flag is off: nothing deleted.");
    expect(await prisma.session.count()).toBe(1);
    expect((await cli("--force")).code).toBe(0);
    expect(await prisma.session.count()).toBe(0);
  }, 60_000);

  describe("legal holds (src/server/legal.ts)", () => {
    /** An active hold on every account, every address and every photo of seedRows(): everything is someone's held data. */
    async function holdEverything() {
      const users = await prisma.user.findMany({ select: { id: true } });
      const emails = await prisma.accessRequest.findMany({ select: { email: true } });
      const photos = await prisma.photo.findMany({ select: { id: true } });
      await prisma.legalHold.createMany({
        data: [
          ...users.map((u) => ({ entityType: "USER" as const, entityId: u.id, label: "u", reason: "test" })),
          ...emails.map((e) => ({ entityType: "EMAIL" as const, entityId: e.email.toLowerCase(), label: e.email, reason: "test" })),
          ...photos.map((p) => ({ entityType: "PHOTO" as const, entityId: p.id, label: "p", reason: "test" })),
        ],
      });
    }

    it("every rule declares which holds cover its rows, and goes through the same exclusion", () => {
      for (const rule of RULES) {
        expect(rule.heldBy.length, rule.table).toBeGreaterThan(0);
        expect(withHolds(rule), rule.table).toContain(`NOT EXISTS (SELECT 1 FROM "LegalHold" h WHERE h."endedAt" IS NULL AND ${rule.heldBy})`);
      }
    });

    it("the purge deletes nothing that is held, rule by rule, and lifting the holds makes it purgeable again", async () => {
      const files = await seedRows();
      // Every rule has something to delete in seedRows(), so the test covers all of them.
      for (const rule of RULES) expect(EXPECTED[rule.table as keyof typeof EXPECTED], rule.table).toBeGreaterThan(0);
      // Browser errors (ClientError) carry no personal data: no hold can name them (heldBy FALSE), so they are left out here.
      expect(RULES.filter((r) => r.heldBy === "FALSE").map((r) => r.table)).toEqual(["ClientError"]);
      await prisma.clientError.deleteMany();
      await holdEverything();
      const before = await snapshot();
      const dry = await purgeExpiredData({ dryRun: true });
      const real = await purgeExpiredData({ dryRun: false, batch: 1 });
      for (const rule of RULES) {
        expect(dry.counts[rule.table], rule.table).toBe(0);
        expect(real.counts[rule.table], rule.table).toBe(0);
      }
      expect(real.total).toBe(0);
      expect(await snapshot()).toEqual(before);
      expect(await Promise.all(files.map(exists))).toEqual([true, true, true]);

      // An ended hold no longer protects anything.
      await prisma.legalHold.updateMany({ data: { endedAt: new Date() } });
      const after = await purgeExpiredData({ dryRun: false });
      expect(after.counts).toMatchObject({ ...EXPECTED, ClientError: 0 });
      expect(after.total).toBe(TOTAL - EXPECTED.ClientError);
    });

    it("a narrow hold keeps only what it covers", async () => {
      await seedRows();
      const stale = await prisma.conversation.findFirstOrThrow({ where: { userId } });
      const rejected = "rejected@x.fr";
      await prisma.legalHold.createMany({
        data: [
          { entityType: "CONVERSATION", entityId: stale.id, label: "c", reason: "test" },
          { entityType: "EMAIL", entityId: rejected, label: rejected, reason: "test" },
          { entityType: "CONNECTION_LOGS", entityId: userId, label: "logs", reason: "test" },
        ],
      });
      const r = await purgeExpiredData({ dryRun: false });
      expect(r.counts).toMatchObject({ ...EXPECTED, Message: 0, Conversation: 0, AccessRequest: 0, ConnectionLog: 0 });
      expect(await prisma.message.count({ where: { conversationId: stale.id } })).toBe(2);
    });
  });

  it("keeps connection logs for a year, to the day", async () => {
    const day = (n: number) => new Date(Date.now() - n * DAY);
    for (const n of [364, 366, 800]) await prisma.connectionLog.create({ data: { ip: "203.0.113.7", method: "google", success: false, reason: "BANNED", createdAt: day(n) } });
    expect(RETENTION_DAYS.connectionLog).toBe(365);
    expect((await purgeExpiredData({ dryRun: false })).counts.ConnectionLog).toBe(2);
    expect((await prisma.connectionLog.findMany()).map((c) => Math.round((Date.now() - c.createdAt.getTime()) / DAY))).toEqual([364]);
  });
});
