import { RETENTION_DAYS, type RetentionKey } from "@/lib/retention";
import { completeDeferredErasures } from "./account-deletion";
import { prisma } from "./db";
import { isEnabled } from "./flags";
import { eraseKycSession } from "./kyc";
import { deleteAttachment } from "./storage";

/**
 * Retention purge (docs/RETENTION.md): deletes, table by table, the rows kept longer than RETENTION_DAYS. Runs every day
 * (src/instrumentation.ts) but only deletes with the `retentionPurge` flag on; while it is off, the daily run is a dry run that
 * logs what it would delete. By hand: `npm run retention:purge -- --dry-run` (or `--force` to delete with the flag off).
 *
 * - Batched: each statement deletes at most BATCH rows picked by primary key, so no lock is held for long; it loops until a
 *   batch comes back short. Idempotent: a second run finds nothing more.
 * - Safe against concurrent writes: the batch is picked `FOR UPDATE … SKIP LOCKED` (a row another transaction is changing is
 *   left for the next run, and a locked row is re-checked against the rule) and the DELETE repeats the rule. Messages also lock
 *   their conversation, so a conversation getting a message or a report right now keeps its messages.
 * - Never touches invoices, purchases, openings (append-only trigger), the shard ledger or accounts; a row still in use (a seed
 *   behind an opening, a conversation with a report, a feedback that earned beta points…) is excluded by its rule.
 * - Identity checks: the row goes only once the provider confirmed the erasure; a failure keeps it for the next run.
 * - A real run that deleted something (or failed to) writes one RETENTION_PURGE entry in the moderation journal, with the counts.
 * - Legal holds (src/server/legal.ts) override every period: each rule says which holds cover its rows (`heldBy`), and
 *   `withHolds` adds the exclusion to every rule in one place, so a held row is never deleted (nor counted by a dry run).
 *
 * Mirrored in Rust (rust/crates/moderation/src/retention.rs): same rules, same SQL.
 */
export const BATCH = 1000;

/** Tables no rule may ever touch (checked by the tests). */
export const PROTECTED_TABLES = ["Invoice", "InvoiceCounter", "Purchase", "Opening", "ShardTransaction", "User"] as const;

/** Message reports kept as evidence for the longer `seriousMessageReport` period. */
export const SERIOUS_MESSAGE_REASONS = ["MINOR", "THREAT"] as const;

type Rule = {
  table: string;
  period: RetentionKey;
  /** Condition on the row `t`; `$1` is the cutoff (now minus the period). */
  where: string;
  /**
   * Legal holds (src/server/legal.ts): a condition on the row `t` and an active hold `h`, true when that hold covers the row.
   * Required on every rule: `purgeExpiredData` adds `AND NOT EXISTS (active hold covering t)` to each one (`withHolds`).
   */
  heldBy: string;
  /** A conversation `c` joined and locked along with the row (messages). */
  lockConversation?: boolean;
  /** The row's stored file, deleted along with it. */
  file?: "storageKey";
  /** Erased at the identity provider before the row is deleted. */
  kyc?: boolean;
};

const handled = `t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1`;
const noMessageReport = (alias: string) => `NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = ${alias}."id")`;
const noOpenComplaint = (column: "statementId" | "noticeId") => `NOT EXISTS (SELECT 1 FROM "Complaint" k WHERE k."${column}" = t."id" AND k."status" = 'OPEN')`;
const serious = `t."reason" IN (${SERIOUS_MESSAGE_REASONS.map((r) => `'${r}'`).join(", ")})`;

/*
 * What an active hold `h` covers, given SQL expressions for the ids of the row. A USER hold covers everything about the
 * account (its content, conversations, e-mail address); an EMAIL hold that address, with or without an account;
 * CONNECTION_LOGS only the account's connection logs; a SERIES hold its photos; a CONVERSATION hold its messages, and a held
 * MESSAGE keeps its conversation.
 */
export const hold = {
  user: (id: string) => `(h."entityType" = 'USER' AND h."entityId" = ${id})`,
  /** An address: held itself, or the account that has it. */
  email: (addr: string) =>
    `((h."entityType" = 'EMAIL' AND h."entityId" = lower(${addr})) OR (h."entityType" = 'USER' AND EXISTS (SELECT 1 FROM "User" hu WHERE hu."id" = h."entityId" AND lower(hu."email") = lower(${addr}))))`,
  /** An account: held itself, or through its address. */
  account: (id: string) => `(${hold.user(id)} OR (h."entityType" = 'EMAIL' AND EXISTS (SELECT 1 FROM "User" hu WHERE hu."id" = ${id} AND lower(hu."email") = h."entityId")))`,
  creator: (creatorId: string) => `EXISTS (SELECT 1 FROM "Creator" hc WHERE hc."id" = ${creatorId} AND ${hold.account('hc."userId"')})`,
  series: (id: string) => `((h."entityType" = 'SERIES' AND h."entityId" = ${id}) OR EXISTS (SELECT 1 FROM "Series" hs WHERE hs."id" = ${id} AND ${hold.creator('hs."creatorId"')}))`,
  photo: (id: string) => `((h."entityType" = 'PHOTO' AND h."entityId" = ${id}) OR EXISTS (SELECT 1 FROM "Photo" hp WHERE hp."id" = ${id} AND ${hold.series('hp."seriesId"')}))`,
  conversation: (id: string) =>
    `((h."entityType" = 'CONVERSATION' AND h."entityId" = ${id}) OR EXISTS (SELECT 1 FROM "Conversation" hv WHERE hv."id" = ${id} AND (${hold.account('hv."userId"')} OR ${hold.creator('hv."creatorId"')}`
    + ` OR (h."entityType" = 'MESSAGE' AND EXISTS (SELECT 1 FROM "Message" hm WHERE hm."conversationId" = hv."id" AND hm."id" = h."entityId")))))`,
  message: (id: string) =>
    `((h."entityType" = 'MESSAGE' AND h."entityId" = ${id}) OR EXISTS (SELECT 1 FROM "Message" hm2 WHERE hm2."id" = ${id} AND (${hold.account('hm2."senderId"')} OR ${hold.conversation('hm2."conversationId"')})))`,
  /** A DSA or journal target: `type` is "photo", "series", "user", "creator", "message" or "conversation" (any case). */
  target: (type: string, id: string) =>
    `((lower(${type}::text) = 'photo' AND ${hold.photo(id)}) OR (lower(${type}::text) = 'series' AND ${hold.series(id)}) OR (lower(${type}::text) = 'user' AND ${hold.account(id)})`
    + ` OR (lower(${type}::text) = 'creator' AND ${hold.creator(id)}) OR (lower(${type}::text) = 'message' AND ${hold.message(id)}) OR (lower(${type}::text) = 'conversation' AND ${hold.conversation(id)}))`,
};
const noticeHeld = (n: string) => `(${hold.target(`${n}."targetType"`, `${n}."targetId"`)} OR ${hold.account(`${n}."notifierId"`)} OR ${hold.email(`${n}."notifierEmail"`)})`;
const statementHeld = (s: string) => `(${hold.account(`${s}."userId"`)} OR ${hold.target(`${s}."targetType"`, `${s}."targetId"`)})`;
const messageReportHeld = `(${hold.conversation('t."conversationId"')} OR ${hold.account('t."reporterId"')} OR ${hold.account('t."reportedUserId"')} OR (t."messageId" IS NOT NULL AND ${hold.message('t."messageId"')}))`;

/** In order: messages go before their conversation. */
export const RULES: Rule[] = [
  { table: "Session", period: "session", where: `t."expiresAt" < $1`, heldBy: hold.account('t."userId"') },
  { table: "ApiToken", period: "apiToken", where: `t."expiresAt" < $1`, heldBy: hold.account('t."userId"') },
  { table: "EmailToken", period: "emailToken", where: `(t."expiresAt" < $1 OR t."usedAt" < $1)`, heldBy: hold.account('t."userId"') },
  {
    // Keys hold an account id, an address or an IP: kept when they name a held account or address.
    table: "RateLimitHit", period: "rateLimitHit", where: `t."at" < $1`,
    heldBy: `((h."entityType" IN ('USER', 'EMAIL') AND strpos(lower(t."key"), lower(h."entityId")) > 0) OR (h."entityType" = 'USER' AND EXISTS (SELECT 1 FROM "User" hu WHERE hu."id" = h."entityId" AND strpos(lower(t."key"), lower(hu."email")) > 0)))`,
  },
  { table: "EmailLog", period: "emailLog", where: `t."createdAt" < $1`, heldBy: hold.email('t."to"') },
  { table: "ConnectionLog", period: "connectionLog", where: `t."createdAt" < $1`, heldBy: `(${hold.account('t."userId"')} OR (h."entityType" = 'CONNECTION_LOGS' AND h."entityId" = t."userId"))` },
  { table: "ServerSeed", period: "unusedRevealedSeed", where: `t."revealedAt" < $1 AND NOT EXISTS (SELECT 1 FROM "Opening" o WHERE o."serverSeedId" = t."id")`, heldBy: hold.account('t."userId"') },
  { table: "KycSession", period: "kycSession", where: `t."status" <> 'APPROVED' AND t."updatedAt" < $1`, heldBy: hold.creator('t."creatorId"'), kyc: true },
  {
    table: "AccessRequest", period: "accessRequest",
    where: `t."status" <> 'PENDING' AND t."userId" IS NULL AND COALESCE(t."reviewedAt", t."createdAt") < $1 AND (t."inviteExpiresAt" IS NULL OR t."inviteExpiresAt" < $1)`,
    heldBy: hold.email('t."email"'),
  },
  {
    table: "Message", period: "conversation", lockConversation: true,
    where: `EXISTS (SELECT 1 FROM "Conversation" c WHERE c."id" = t."conversationId" AND c."lastMessageAt" < $1 AND ${noMessageReport("c")})`,
    heldBy: hold.message('t."id"'),
  },
  { table: "Conversation", period: "conversation", where: `t."lastMessageAt" < $1 AND ${noMessageReport("t")}`, heldBy: hold.conversation('t."id"') },
  { table: "Report", period: "resolvedReport", where: handled, heldBy: `(${hold.photo('t."photoId"')} OR ${hold.account('t."reporterId"')})` },
  { table: "SeriesReport", period: "resolvedReport", where: handled, heldBy: `(${hold.series('t."seriesId"')} OR ${hold.account('t."reporterId"')})` },
  { table: "MessageReport", period: "resolvedReport", where: `NOT ${serious} AND ${handled}`, heldBy: messageReportHeld },
  { table: "MessageReport", period: "seriousMessageReport", where: `${serious} AND ${handled}`, heldBy: messageReportHeld },
  // DSA (src/server/dsa.ts): complaints first, then the statements and notices they point to, none while a complaint is open.
  {
    table: "Complaint", period: "resolvedReport", where: handled,
    heldBy: `(EXISTS (SELECT 1 FROM "Statement" hst WHERE hst."id" = t."statementId" AND ${statementHeld("hst")}) OR EXISTS (SELECT 1 FROM "Notice" hn WHERE hn."id" = t."noticeId" AND ${noticeHeld("hn")}))`,
  },
  { table: "Statement", period: "resolvedReport", where: `t."createdAt" < $1 AND ${noOpenComplaint("statementId")}`, heldBy: statementHeld("t") },
  { table: "Notice", period: "resolvedReport", where: `${handled} AND ${noOpenComplaint("noticeId")}`, heldBy: noticeHeld("t") },
  {
    table: "Feedback", period: "resolvedFeedback",
    where: `t."status" = 'RESOLVED' AND t."resolvedAt" < $1 AND NOT EXISTS (SELECT 1 FROM "BetaPoint" b WHERE b."reason" = 'FEEDBACK' AND b."sourceId" = t."id")`,
    heldBy: hold.account('t."userId"'),
  },
  {
    table: "FeatureRequestAttachment", period: "closedFeatureAttachment", file: "storageKey",
    where: `EXISTS (SELECT 1 FROM "FeatureRequest" f WHERE f."id" = t."requestId" AND f."status" IN ('SHIPPED', 'REJECTED') AND f."statusChangedAt" < $1)`,
    heldBy: `EXISTS (SELECT 1 FROM "FeatureRequest" hf WHERE hf."id" = t."requestId" AND ${hold.account('hf."userId"')})`,
  },
  { table: "SpendAlert", period: "spendAlert", where: `t."createdAt" < $1`, heldBy: hold.account('t."userId"') },
  { table: "BudgetRequest", period: "decidedBudgetRequest", where: `t."status" <> 'PENDING' AND COALESCE(t."reviewedAt", t."createdAt") < $1`, heldBy: hold.account('t."userId"') },
  {
    table: "ModerationLog", period: "moderationLog", where: `t."createdAt" < $1`,
    heldBy: `(${hold.target('t."targetType"', 't."targetId"')} OR (t."targetType" = 'notice' AND EXISTS (SELECT 1 FROM "Notice" hn WHERE hn."id" = t."targetId" AND ${noticeHeld("hn")})))`,
  },
];

/** The rule's condition, plus: no active legal hold covers the row. Every rule goes through it (purge, dry run, identity checks). */
export const withHolds = (rule: Pick<Rule, "where" | "heldBy">) =>
  `${rule.where} AND NOT EXISTS (SELECT 1 FROM "LegalHold" h WHERE h."endedAt" IS NULL AND ${rule.heldBy})`;

export type PurgeResult = { dryRun: boolean; counts: Record<string, number>; total: number; failed: Record<string, number> };

const cutoffOf = (now: Date, period: RetentionKey) => new Date(now.getTime() - RETENTION_DAYS[period] * 86_400_000).toISOString();

/** The DELETE of one batch: picked and locked by the subquery (skipping rows locked elsewhere), the rule checked again. */
export function batchDelete(rule: Pick<Rule, "table" | "where" | "lockConversation">, batch: number) {
  const join = rule.lockConversation ? ` JOIN "Conversation" c ON c."id" = t."conversationId"` : "";
  const pick = `SELECT t."id" FROM "${rule.table}" t${join} WHERE ${rule.where} LIMIT ${batch} FOR UPDATE OF t${join ? ", c" : ""} SKIP LOCKED`;
  return `DELETE FROM "${rule.table}" t WHERE ${rule.where} AND t."id" IN (${pick})`;
}

/** Identity checks: erased at the provider one by one, the row deleted only after a confirmed erasure. */
async function purgeKyc(rule: Rule, cutoff: string, batch: number) {
  let deleted = 0, failed = 0, after = "";
  for (;;) {
    const rows = await prisma.$queryRawUnsafe<{ id: string; provider: string; externalId: string }[]>(
      `SELECT t."id", t."provider", t."externalId" FROM "${rule.table}" t WHERE ${rule.where} AND t."id" > $2 ORDER BY t."id" LIMIT ${batch}`, cutoff, after,
    );
    for (const r of rows) {
      if (await eraseKycSession(r)) deleted += await prisma.$executeRawUnsafe(`DELETE FROM "${rule.table}" t WHERE ${rule.where} AND t."id" = $2`, cutoff, r.id);
      else failed++;
    }
    if (rows.length < batch) return { deleted, failed };
    after = rows[rows.length - 1].id;
  }
}

async function purgeRule(rule: Rule, cutoff: string, dryRun: boolean, batch: number) {
  if (dryRun) {
    const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${rule.table}" t WHERE ${rule.where}`, cutoff);
    return { deleted: n, failed: 0 };
  }
  if (rule.kyc) return purgeKyc(rule, cutoff, batch);
  const del = batchDelete(rule, batch);
  let deleted = 0;
  for (;;) {
    let n: number;
    if (rule.file) {
      const rows = await prisma.$queryRawUnsafe<Record<string, string>[]>(`${del} RETURNING t."${rule.file}" AS "file"`, cutoff);
      await Promise.all(rows.map((r) => deleteAttachment(r.file)));
      n = rows.length;
    } else {
      n = await prisma.$executeRawUnsafe(del, cutoff);
    }
    deleted += n;
    if (n < batch) return { deleted, failed: 0 };
  }
}

/** "Session 3 · EmailLog 12" (tables with something to delete only), then the failures, or "nothing". */
export const summarize = (counts: Record<string, number>, failed: Record<string, number> = {}) =>
  [
    ...Object.entries(counts).filter(([, n]) => n > 0).map(([t, n]) => `${t} ${n}`),
    ...Object.entries(failed).filter(([, n]) => n > 0).map(([t, n]) => `${t} erasure failed ${n}`),
  ].join(" · ") || "nothing";

/** One pass over every rule. `dryRun` counts without deleting (and without calling any provider). */
export async function purgeExpiredData(opts: { dryRun: boolean; now?: Date; batch?: number }): Promise<PurgeResult> {
  const now = opts.now ?? new Date();
  const counts: Record<string, number> = {};
  const failed: Record<string, number> = {};
  for (const rule of RULES) {
    // Timestamps are stored in UTC without a zone: `$1::timestamp` ignores the trailing Z of the ISO string.
    // Legal holds are applied here, once for every rule: a held row is never deleted, nor counted by a dry run.
    const r = { ...rule, where: withHolds(rule).replaceAll("$1", "$1::timestamp") };
    const out = await purgeRule(r, cutoffOf(now, rule.period), opts.dryRun, opts.batch ?? BATCH);
    counts[rule.table] = (counts[rule.table] ?? 0) + out.deleted;
    if (out.failed) failed[rule.table] = (failed[rule.table] ?? 0) + out.failed;
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const summary = summarize(counts, failed);
  console.log(`[retention] ${opts.dryRun ? "dry run, would delete" : "deleted"}: ${summary}`);
  if (!opts.dryRun && (total > 0 || Object.keys(failed).length > 0)) {
    await prisma.moderationLog.create({
      data: { adminId: null, action: "RETENTION_PURGE", targetType: "retention", targetId: now.toISOString().slice(0, 10), targetLabel: "Retention purge", note: `${total} rows: ${summary}`.slice(0, 300) },
    });
  }
  return { dryRun: opts.dryRun, counts, total, failed };
}

/** The daily job: deletes with the `retentionPurge` flag on, otherwise only logs what it would delete. */
export async function runDailyRetention(now?: Date) {
  // Erasures requested by members and deferred by a legal hold that has ended since (not a retention matter: always run).
  await completeDeferredErasures();
  return purgeExpiredData({ dryRun: !(await isEnabled("retentionPurge")), now });
}
