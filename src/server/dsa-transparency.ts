import { prisma } from "./db";
import { DECISION_GROUNDS, DSA_DECISIONS, NOTICE_REASONS, type Effects } from "./dsa";
import { AppError } from "./errors";

/**
 * DSA transparency report (art. 15 and 24): what the moderation did over a period, from the notices, statements of reasons,
 * complaints and the moderation journal. Mirrored in Rust (rust/crates/moderation/src/dsa_transparency.rs).
 *
 * Counts and durations only: no id, name, e-mail, label or free text ever goes in. A small count could still point at someone
 * (one notice of a rare category in a quiet month), so every count from 1 to 4 is shown as "<5" (MIN_CELL). In a breakdown,
 * when a single cell is hidden that way, the smallest other non-zero cell is hidden too, so the hidden one can't be found back
 * by subtracting from the total. Zero is shown as is. Medians and P90 are left out (null) below MIN_CELL durations.
 *
 * Period: `from` and `to` are calendar days (UTC), both included.
 */
export const MIN_CELL = 5;
export type Cell = number | "<5";
const MAX_DAYS = 3 * 366;
const DAY = 86_400_000;

const SMALL = (n: number) => n > 0 && n < MIN_CELL;
export const cell = (n: number): Cell => (SMALL(n) ? "<5" : n);

/** A breakdown with the small-count floor, plus the secondary suppression described above. Keys keep their order. */
export function breakdown<K extends string>(counts: Record<K, number>): Record<K, Cell> {
  const keys = Object.keys(counts) as K[];
  const hidden = new Set(keys.filter((k) => SMALL(counts[k])));
  if (hidden.size === 1) {
    const next = keys.filter((k) => !hidden.has(k) && counts[k] > 0).sort((a, b) => counts[a] - counts[b])[0];
    if (next) hidden.add(next);
  }
  return Object.fromEntries(keys.map((k) => [k, hidden.has(k) ? "<5" : counts[k]])) as Record<K, Cell>;
}

/** Median (mean of the two middle values for an even count) and P90 (nearest rank), in hours with one decimal; null below MIN_CELL. */
export function durations(ms: number[]) {
  if (ms.length < MIN_CELL) return { median: null, p90: null };
  const s = [...ms].sort((a, b) => a - b);
  const mid = s.length >> 1;
  const median = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  const p90 = s[Math.ceil(0.9 * s.length) - 1];
  const hours = (v: number) => Math.round(v / 360_000) / 10;
  return { median: hours(median), p90: hours(p90) };
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const parseDay = (raw: string, field: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  if (!d || isoDay(d) !== raw) throw new AppError("INVALID_INPUT", `${field}: expected a date (YYYY-MM-DD).`);
  return d;
};

/** The previous calendar year, and the current year up to today (the two periods offered by default). */
export function defaultPeriods(now = new Date()) {
  const y = now.getUTCFullYear();
  return { previousYear: { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` }, yearToDate: { from: `${y}-01-01`, to: isoDay(now) } };
}

/** `?from=&to=` (both included, UTC days); the previous calendar year when both are missing. */
export function parsePeriod(fromRaw: string | null, toRaw: string | null, now = new Date()) {
  const def = defaultPeriods(now).previousYear;
  const from = parseDay(fromRaw || def.from, "from");
  const to = parseDay(toRaw || (fromRaw ? isoDay(now) : def.to), "to");
  if (to < from) throw new AppError("INVALID_INPUT", "The period ends before it starts.");
  if ((to.getTime() - from.getTime()) / DAY >= MAX_DAYS) throw new AppError("INVALID_INPUT", "The period is limited to three years.");
  return { from, to };
}

const zeros = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
const asEffects = (v: unknown): Partial<Effects> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Partial<Effects>) : {});

/** Own-initiative actions reported, by journal action. */
const OWN_ACTIONS = ["HIDE_PHOTO", "SUSPEND_SERIES", "BAN_USER", "REJECT_PHOTO", "REJECT_SERIES", "ACTION_MESSAGE_REPORT"] as const;

/** The raw figures of a period (exact counts, durations in ms). Never sent as is: see `transparencyReport`. */
export async function transparencyCounts({ from, to }: { from: Date; to: Date }) {
  const range = { gte: from, lt: new Date(to.getTime() + DAY) };

  // Notices received (art. 15(1)(b)): by category, by kind of notifier.
  const received = await prisma.notice.groupBy({ by: ["reason"], where: { createdAt: range }, _count: { _all: true } });
  const byCategory = zeros(NOTICE_REASONS);
  for (const r of received) byCategory[r.reason] = r._count._all;

  // Decisions on notices: by type, by ground (from their statement of reasons; "no action" has none), time to decide.
  const decided = await prisma.notice.findMany({
    where: { status: "DECIDED", resolvedAt: range },
    select: { decision: true, createdAt: true, resolvedAt: true, statements: { select: { ground: true } } },
  });
  const decisionsByType = zeros(DSA_DECISIONS);
  const decisionsByGround = { ...zeros(DECISION_GROUNDS), NONE: 0 };
  for (const n of decided) {
    if (n.decision) decisionsByType[n.decision]++;
    const ground = n.statements[0]?.ground;
    if (ground) decisionsByGround[ground]++;
    else decisionsByGround.NONE++;
  }

  // Statements of reasons sent in the period. Those of notice decisions say what the decision did, so the journal entries it
  // made can be told apart from the moderators' own initiatives: photos hidden, collections suspended (RESTRICTED: the ones a
  // ban suspends are not journaled one by one), account banned.
  const statements = await prisma.statement.findMany({ where: { createdAt: range }, select: { noticeId: true, decision: true, ground: true, effects: true } });
  const fromNotices = { HIDE_PHOTO: 0, SUSPEND_SERIES: 0, BAN_USER: 0 };
  const ownStatementsByType = zeros(DSA_DECISIONS.filter((d) => d !== "NO_ACTION"));
  const ownStatementsByGround = zeros(DECISION_GROUNDS);
  for (const s of statements) {
    if (s.noticeId) {
      const e = asEffects(s.effects);
      fromNotices.HIDE_PHOTO += e.photos?.length ?? 0;
      if (s.decision === "RESTRICTED") fromNotices.SUSPEND_SERIES += e.series?.length ?? 0;
      if (e.banned) fromNotices.BAN_USER++;
    } else {
      if (s.decision !== "NO_ACTION") ownStatementsByType[s.decision]++;
      ownStatementsByGround[s.ground]++;
    }
  }

  // Own-initiative moderation (art. 15(1)(c)), from the journal: what notice decisions did is taken out.
  const logs = await prisma.moderationLog.groupBy({ by: ["action"], where: { createdAt: range, action: { in: [...OWN_ACTIONS] } }, _count: { _all: true } });
  const logged = zeros(OWN_ACTIONS);
  for (const l of logs) logged[l.action as (typeof OWN_ACTIONS)[number]] = l._count._all;
  const automaticHides = await prisma.moderationLog.count({ where: { createdAt: range, action: "HIDE_PHOTO", adminId: null, note: { startsWith: "Automatic" } } });
  const own = {
    HIDE_PHOTO: Math.max(0, logged.HIDE_PHOTO - fromNotices.HIDE_PHOTO - automaticHides),
    AUTOMATIC_HIDE_PHOTO: automaticHides,
    SUSPEND_SERIES: Math.max(0, logged.SUSPEND_SERIES - fromNotices.SUSPEND_SERIES),
    BAN_USER: Math.max(0, logged.BAN_USER - fromNotices.BAN_USER),
    REJECT_PHOTO: logged.REJECT_PHOTO,
    REJECT_SERIES: logged.REJECT_SERIES,
    MESSAGE_REPORT_ACTIONED: logged.ACTION_MESSAGE_REPORT,
  };

  // Internal complaints (art. 15(1)(d)): received, outcome of those decided, time to decide.
  const complaintsIn = await prisma.complaint.findMany({ where: { createdAt: range }, select: { statementId: true, status: true } });
  const complaintsDone = await prisma.complaint.findMany({ where: { resolvedAt: range, status: { not: "OPEN" } }, select: { id: true, status: true, createdAt: true, resolvedAt: true } });
  // A reversal that could not undo everything (a later decision, a deleted message) is journaled "(partly restored)".
  const partial = new Set(
    (await prisma.moderationLog.findMany({
      where: { action: "DECIDE_COMPLAINT", targetId: { in: complaintsDone.filter((c) => c.status === "REVERSED").map((c) => c.id) }, note: { contains: "(partly restored)" } },
      select: { targetId: true },
    })).map((l) => l.targetId),
  );
  const outcomes = { MAINTAINED: 0, REVERSED: 0, PARTIALLY_REVERSED: 0 };
  for (const c of complaintsDone) {
    if (c.status === "UPHELD") outcomes.MAINTAINED++;
    else if (partial.has(c.id)) outcomes.PARTIALLY_REVERSED++;
    else outcomes.REVERSED++;
  }
  const byComplainant = { PERSON_AFFECTED: complaintsIn.filter((c) => c.statementId).length, NOTIFIER: complaintsIn.filter((c) => !c.statementId).length };

  return {
    noticesByCategory: byCategory,
    decisionsByType,
    decisionsByGround,
    decisionDurations: decided.map((n) => n.resolvedAt!.getTime() - n.createdAt.getTime()),
    own,
    ownStatementsByType,
    ownStatementsByGround,
    complaintsByComplainant: byComplainant,
    complaintsOpen: complaintsIn.filter((c) => c.status === "OPEN").length,
    outcomes,
    complaintDurations: complaintsDone.map((c) => c.resolvedAt!.getTime() - c.createdAt.getTime()),
    suspensions: { ON_NOTICES: fromNotices.BAN_USER, OWN_INITIATIVE: own.BAN_USER },
  };
}

const total = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);

/** The report of a period, as published: counts with the small-count floor, durations in hours. */
export async function transparencyReport(period: { from: Date; to: Date }, now = new Date()) {
  const c = await transparencyCounts(period);
  const { from, to } = period;
  const noticesReceived = total(c.noticesByCategory);
  const toDecision = durations(c.decisionDurations);

  return {
    period: { from: isoDay(from), to: isoDay(to) },
    generatedAt: now.toISOString(),
    smallCountFloor: MIN_CELL,
    notices: {
      received: cell(noticesReceived),
      byCategory: breakdown(c.noticesByCategory),
      bySource: breakdown({ INDIVIDUALS: noticesReceived, TRUSTED_FLAGGERS: 0, AUTHORITIES: 0 }),
      /** Orders from authorities (art. 9 and 10): no channel receives them yet, so none. */
      authorityOrders: 0,
    },
    noticeDecisions: {
      total: cell(c.decisionDurations.length),
      byType: breakdown(c.decisionsByType),
      byGround: breakdown(c.decisionsByGround),
      medianHours: toDecision.median,
      p90Hours: toDecision.p90,
    },
    ownInitiative: {
      total: cell(total(c.own)),
      byType: breakdown(c.own),
      statementsOfReasons: { total: cell(total(c.ownStatementsByGround)), byType: breakdown(c.ownStatementsByType), byGround: breakdown(c.ownStatementsByGround) },
    },
    complaints: {
      received: cell(total(c.complaintsByComplainant)),
      byComplainant: breakdown(c.complaintsByComplainant),
      stillOpen: cell(c.complaintsOpen),
      decided: cell(c.complaintDurations.length),
      outcomes: breakdown(c.outcomes),
      medianHours: durations(c.complaintDurations).median,
    },
    accountSuspensions: { total: cell(total(c.suspensions)), ...breakdown(c.suspensions) },
    /**
     * Facts only. No automated analysis of content. Automated hiding exists: a photo is hidden at once, pending a moderator's
     * review, when one report gives a serious reason (MINOR, NON_CONSENSUAL, ILLEGAL) or three reports are open on it
     * (src/server/moderation.ts, hideIfWarranted). Those hides are counted separately (`automaticHides`, the same number as
     * ownInitiative.byType.AUTOMATIC_HIDE_PHOTO). The decision that follows the review is a moderator's.
     */
    automatedMeans: {
      contentAnalysis: "none",
      automatedHiding: "pending human review",
      automaticHides: cell(c.own.AUTOMATIC_HIDE_PHOTO),
      decisionAfterReview: "moderator",
    },
  };
}

export type TransparencyReport = Awaited<ReturnType<typeof transparencyReport>>;
