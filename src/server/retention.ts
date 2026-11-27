import { RETENTION_DAYS, type RetentionKey } from "@/lib/retention";
import { prisma } from "./db";
import { isEnabled } from "./flags";
import { eraseKycSessions } from "./kyc";
import { deleteAttachment } from "./storage";

/**
 * Retention purge (docs/RETENTION.md): deletes, table by table, the rows kept longer than RETENTION_DAYS. Runs every day
 * (src/instrumentation.ts) but only deletes with the `retentionPurge` flag on; while it is off, the daily run is a dry run that
 * logs what it would delete. By hand: `npm run retention:purge -- --dry-run` (or `--force` to delete with the flag off).
 *
 * - Batched: each statement deletes at most BATCH rows picked by primary key, so no lock is held for long; it loops until a
 *   batch comes back short. Idempotent: a second run finds nothing more.
 * - Never touches invoices, purchases, openings (append-only trigger), the shard ledger or accounts; a row still in use (a seed
 *   behind an opening, a conversation with a report, a feedback that earned beta points…) is excluded by its rule.
 * - A real run that deleted something writes one RETENTION_PURGE entry in the moderation journal, with the counts.
 *
 * Mirrored in Rust (rust/crates/moderation/src/retention.rs): same rules, same SQL.
 */
export const BATCH = 1000;

/** Tables no rule may ever touch (checked by the tests). */
export const PROTECTED_TABLES = ["Invoice", "InvoiceCounter", "Purchase", "Opening", "ShardTransaction", "User"] as const;

type Rule = {
  table: string;
  period: RetentionKey;
  /** Condition on the row `t`; `$1` is the cutoff (now minus the period). */
  where: string;
  /** Columns to read back from the deleted rows, for clean-up outside the database. */
  returning?: string;
  after?: (rows: Record<string, string>[]) => Promise<void>;
};

const handled = (alias: string) => `${alias}."status" <> 'OPEN' AND COALESCE(${alias}."resolvedAt", ${alias}."createdAt") < $1`;
const noMessageReport = `NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = `;

/** In order: messages go before their conversation. */
export const RULES: Rule[] = [
  { table: "Session", period: "session", where: `t."expiresAt" < $1` },
  { table: "ApiToken", period: "apiToken", where: `t."expiresAt" < $1` },
  { table: "EmailToken", period: "emailToken", where: `(t."expiresAt" < $1 OR t."usedAt" < $1)` },
  { table: "RateLimitHit", period: "rateLimitHit", where: `t."at" < $1` },
  { table: "EmailLog", period: "emailLog", where: `t."createdAt" < $1` },
  { table: "ConnectionLog", period: "connectionLog", where: `t."createdAt" < $1` },
  { table: "ServerSeed", period: "unusedRevealedSeed", where: `t."revealedAt" < $1 AND NOT EXISTS (SELECT 1 FROM "Opening" o WHERE o."serverSeedId" = t."id")` },
  {
    table: "KycSession", period: "kycSession", where: `t."status" <> 'APPROVED' AND t."updatedAt" < $1`,
    // The provider keeps the documents: ask it to erase them too, as on account deletion.
    returning: `"provider", "externalId"`, after: (rows) => eraseKycSessions(rows.map((r) => ({ provider: r.provider, externalId: r.externalId }))),
  },
  {
    table: "AccessRequest", period: "accessRequest",
    where: `t."userId" IS NULL AND COALESCE(t."reviewedAt", t."createdAt") < $1 AND (t."inviteExpiresAt" IS NULL OR t."inviteExpiresAt" < $1)`,
  },
  {
    table: "Message", period: "conversation",
    where: `EXISTS (SELECT 1 FROM "Conversation" c WHERE c."id" = t."conversationId" AND c."lastMessageAt" < $1 AND ${noMessageReport}c."id"))`,
  },
  { table: "Conversation", period: "conversation", where: `t."lastMessageAt" < $1 AND ${noMessageReport}t."id")` },
  { table: "Report", period: "resolvedReport", where: handled("t") },
  { table: "SeriesReport", period: "resolvedReport", where: handled("t") },
  { table: "MessageReport", period: "resolvedReport", where: handled("t") },
  {
    table: "Feedback", period: "resolvedFeedback",
    where: `t."status" = 'RESOLVED' AND t."resolvedAt" < $1 AND NOT EXISTS (SELECT 1 FROM "BetaPoint" b WHERE b."reason" = 'FEEDBACK' AND b."sourceId" = t."id")`,
  },
  {
    table: "FeatureRequestAttachment", period: "closedFeatureAttachment",
    where: `EXISTS (SELECT 1 FROM "FeatureRequest" f WHERE f."id" = t."requestId" AND f."status" IN ('SHIPPED', 'REJECTED') AND f."statusChangedAt" < $1)`,
    returning: `"storageKey"`, after: async (rows) => { await Promise.all(rows.map((r) => deleteAttachment(r.storageKey))); },
  },
  { table: "SpendAlert", period: "spendAlert", where: `t."createdAt" < $1` },
  { table: "BudgetRequest", period: "decidedBudgetRequest", where: `t."status" <> 'PENDING' AND COALESCE(t."reviewedAt", t."createdAt") < $1` },
  { table: "ModerationLog", period: "moderationLog", where: `t."createdAt" < $1` },
];

export type PurgeResult = { dryRun: boolean; counts: Record<string, number>; total: number };

const cutoffOf = (now: Date, period: RetentionKey) => new Date(now.getTime() - RETENTION_DAYS[period] * 86_400_000).toISOString();

async function purgeRule(rule: Rule, cutoff: string, dryRun: boolean, batch: number) {
  const pick = `SELECT t."id" FROM "${rule.table}" t WHERE ${rule.where}`;
  if (dryRun) {
    const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${rule.table}" t WHERE ${rule.where}`, cutoff);
    return n;
  }
  const del = `DELETE FROM "${rule.table}" WHERE "id" IN (${pick} LIMIT ${batch})`;
  let total = 0;
  for (;;) {
    let n: number;
    if (rule.returning) {
      const rows = await prisma.$queryRawUnsafe<Record<string, string>[]>(`${del} RETURNING ${rule.returning}`, cutoff);
      await rule.after?.(rows);
      n = rows.length;
    } else {
      n = await prisma.$executeRawUnsafe(del, cutoff);
    }
    total += n;
    if (n < batch) return total;
  }
}

/** "Session 3 · EmailLog 12" (tables with something to delete only), or "nothing". */
export const summarize = (counts: Record<string, number>) =>
  Object.entries(counts).filter(([, n]) => n > 0).map(([t, n]) => `${t} ${n}`).join(" · ") || "nothing";

/** One pass over every rule. `dryRun` counts without deleting. */
export async function purgeExpiredData(opts: { dryRun: boolean; now?: Date; batch?: number }): Promise<PurgeResult> {
  const now = opts.now ?? new Date();
  const counts: Record<string, number> = {};
  for (const rule of RULES) {
    // Timestamps are stored in UTC without a zone: `$1::timestamp` ignores the trailing Z of the ISO string.
    const r = { ...rule, where: rule.where.replaceAll("$1", "$1::timestamp") };
    counts[rule.table] = (counts[rule.table] ?? 0) + (await purgeRule(r, cutoffOf(now, rule.period), opts.dryRun, opts.batch ?? BATCH));
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const summary = summarize(counts);
  console.log(`[retention] ${opts.dryRun ? "dry run, would delete" : "deleted"}: ${summary}`);
  if (!opts.dryRun && total > 0) {
    await prisma.moderationLog.create({
      data: { adminId: null, action: "RETENTION_PURGE", targetType: "retention", targetId: now.toISOString().slice(0, 10), targetLabel: "Retention purge", note: `${total} rows: ${summary}`.slice(0, 300) },
    });
  }
  return { dryRun: opts.dryRun, counts, total };
}

/** The daily job: deletes with the `retentionPurge` flag on, otherwise only logs what it would delete. */
export async function runDailyRetention(now?: Date) {
  return purgeExpiredData({ dryRun: !(await isEnabled("retentionPurge")), now });
}
