import type { DecisionGround, DsaDecision, NoticeReason, NoticeTarget } from "@/generated/prisma/client";
import { asLocale, type Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import { prisma, type Tx } from "./db";
import { dsaMails, NOTICE_REASON_LABEL } from "./dsa-email";
import { AppError } from "./errors";
import { appUrl, sendMail } from "./mail";
import { banUserTx, log, suspendSeriesTx } from "./moderation";
import { rateLimit } from "./ratelimit";
import { notifyReview } from "./review-alerts";
import { newToken, sha256 } from "./session";

/**
 * Digital Services Act (docs/LEGAL_TODO.md, phase 4):
 *  - art. 16 notice and action: anyone, signed in or not, reports illegal content (a photo, a collection, a creator, a private
 *    message). Name and e-mail are required, except for child sexual abuse material. The notifier gets an acknowledgement, then
 *    the decision with a way to contest it;
 *  - art. 17 statement of reasons: every decision that removes or restricts someone's content or suspends their account is
 *    e-mailed to them with its facts, ground, the absence of automated means and the redress routes;
 *  - art. 20 internal complaint: the person affected (or the notifier) contests a decision within 6 months through the signed
 *    link of that e-mail (no account needed: a suspended member cannot sign in). A moderator upholds or reverses it.
 * Everything lands in the moderation journal. Mirrored in Rust (rust/crates/moderation/src/dsa.rs).
 */

export const NOTICE_REASONS = [
  "CHILD_SEXUAL_ABUSE", "NON_CONSENSUAL_INTIMATE", "HATE_OR_VIOLENCE", "TERRORISM", "INTELLECTUAL_PROPERTY", "PRIVACY", "SCAM_OR_FRAUD", "OTHER_ILLEGAL",
] as const satisfies readonly NoticeReason[];
export const NOTICE_TARGETS = ["photo", "series", "creator", "message"] as const;
export type NoticeTargetKind = (typeof NOTICE_TARGETS)[number];
export const DSA_DECISIONS = ["NO_ACTION", "REMOVED", "RESTRICTED", "ACCOUNT_SUSPENDED"] as const satisfies readonly DsaDecision[];
export const DECISION_GROUNDS = ["ILLEGAL", "TERMS"] as const satisfies readonly DecisionGround[];

/** The only reason a notifier may stay anonymous (art. 16(2)(c)). */
export const ANONYMOUS_REASON: NoticeReason = "CHILD_SEXUAL_ABUSE";
/** Shown first in the queue and flagged "urgent" in the moderators' e-mail. */
export const URGENT_NOTICE_REASONS: readonly NoticeReason[] = ["CHILD_SEXUAL_ABUSE", "NON_CONSENSUAL_INTIMATE", "TERRORISM"];

export const MAX_LOCATION = 500;
export const MAX_EXPLANATION = 2000;
export const MAX_NAME = 120;
export const MAX_CLAUSE = 300;
export const MAX_FACTS = 1000;
export const MAX_COMPLAINT = 2000;
const MAX_EXCERPT = 1000;
/** Notices per address: per hour, and per day. */
export const NOTICES_PER_HOUR = 5;
export const NOTICES_PER_DAY = 20;
/** Complaints per address and per hour. */
export const COMPLAINTS_PER_HOUR = 5;
/** Time to lodge an internal complaint (art. 20(1)): 6 months, counted from the decision. */
export const COMPLAINT_WINDOW_DAYS = 183;

/** Decisions a moderator can take on each kind of target (no-action is always possible). */
export const DECISIONS_BY_TARGET: Record<NoticeTarget, readonly DsaDecision[]> = {
  PHOTO: ["NO_ACTION", "REMOVED", "ACCOUNT_SUSPENDED"],
  SERIES: ["NO_ACTION", "RESTRICTED", "ACCOUNT_SUSPENDED"],
  CREATOR: ["NO_ACTION", "RESTRICTED", "ACCOUNT_SUSPENDED"],
  MESSAGE: ["NO_ACTION", "REMOVED", "ACCOUNT_SUSPENDED"],
};

/** Clauses of our terms relied on by the statements sent after a decision on member reports. */
export const CONTENT_CLAUSE = "Creator terms, art. 2 (Your content) and art. 5 (Moderation and sanctions)";
export const CONDUCT_CLAUSE = "Terms of use, art. 6 (Prohibited behavior)";

const clean = (raw: string | null | undefined, max: number) => raw?.trim().slice(0, max) || null;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const appealLink = (kind: "s" | "n", id: string, token: string) => `${appUrl()}/dsa/complaint?${kind}=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`;

/* ---------- Notices (anyone) ---------- */

/** The identifier in what the notifier pasted: itself, or the last segment of an address (`…/creators/ana` → `ana`), without a leading @. */
export function targetKey(ref: string) {
  const raw = ref.trim();
  const path = raw.includes("/") ? (raw.split(/[?#]/)[0].split("/").filter(Boolean).at(-1) ?? "") : raw;
  return path.replace(/^@/, "");
}

type Resolved = { type: NoticeTarget; id: string; label: string; excerpt: string | null };

/** The reported content, from what the public page shows: a photo id, a collection slug (or id), a creator handle, a message id. */
export async function resolveTarget(kind: NoticeTargetKind, ref: string): Promise<Resolved | null> {
  const key = targetKey(ref);
  if (!key) return null;
  if (kind === "photo") {
    const p = await prisma.photo.findUnique({ where: { id: key }, select: { id: true, number: true, title: true, series: { select: { title: true } } } });
    return p && { type: "PHOTO", id: p.id, label: `#${p.number} ${p.title} (${p.series.title})`, excerpt: null };
  }
  if (kind === "series") {
    const s = await prisma.series.findFirst({ where: { OR: [{ slug: key }, { id: key }], status: { not: "DRAFT" } }, select: { id: true, title: true, creator: { select: { handle: true } } } });
    return s && { type: "SERIES", id: s.id, label: `${s.title} (@${s.creator.handle})`, excerpt: null };
  }
  if (kind === "creator") {
    const c = await prisma.creator.findFirst({ where: { OR: [{ handle: key }, { id: key }] }, select: { id: true, handle: true } });
    return c && { type: "CREATOR", id: c.id, label: `@${c.handle}`, excerpt: null };
  }
  const m = await prisma.message.findUnique({ where: { id: key }, select: { id: true, body: true, sender: { select: { username: true } } } });
  return m && { type: "MESSAGE", id: m.id, label: `Message from @${m.sender.username}`, excerpt: m.body.slice(0, MAX_EXCERPT) };
}

export type NoticeInput = {
  targetType: NoticeTargetKind; targetId: string; location?: string | null; reason: NoticeReason; explanation: string;
  name?: string | null; email?: string | null; goodFaith: boolean;
};

/**
 * Records a notice of illegal content. `ip` is the rate-limit key (the route takes it from the proxy), `userId` the signed-in
 * member if any. Name and e-mail are required unless the reason is child sexual abuse material.
 */
export async function submitNotice(input: NoticeInput, ctx: { ip: string; userId?: string | null; locale: Locale }) {
  if (!NOTICE_TARGETS.includes(input.targetType)) throw new AppError("INVALID_INPUT", "Say what you are reporting.");
  if (!NOTICE_REASONS.includes(input.reason)) throw new AppError("INVALID_INPUT", "Pick a reason.");
  if (input.goodFaith !== true) throw new AppError("INVALID_INPUT", "Confirm that your report is accurate and made in good faith.");
  const explanation = clean(input.explanation, MAX_EXPLANATION);
  if (!explanation) throw new AppError("INVALID_INPUT", "Explain why this content is illegal.");
  const name = clean(input.name, MAX_NAME);
  const email = clean(input.email, 254)?.toLowerCase() ?? null;
  if (email && !EMAIL.test(email)) throw new AppError("INVALID_INPUT", "Enter a valid e-mail address.");
  if (input.reason !== ANONYMOUS_REASON && (!name || !email)) {
    throw new AppError("INVALID_INPUT", "Give your name and e-mail address: only reports of child sexual abuse material can be anonymous.");
  }
  // Abuse protection: an anonymous form, so per address (the route also requires a same-origin request). Counted before the
  // lookup, so the form cannot be used to probe which identifiers exist.
  await rateLimit(`notice-h:${ctx.ip}`, NOTICES_PER_HOUR, 3_600_000);
  await rateLimit(`notice-d:${ctx.ip}`, NOTICES_PER_DAY, 86_400_000);
  const target = await resolveTarget(input.targetType, input.targetId);
  if (!target) throw new AppError("NOT_FOUND", "We could not find this content. Check its address or identifier.");

  const location = clean(input.location, MAX_LOCATION) ?? `${input.targetType}:${input.targetId.trim()}`;
  const notice = await prisma.$transaction(async (tx) => {
    const n = await tx.notice.create({
      data: {
        targetType: target.type, targetId: target.id, targetLabel: target.label, excerpt: target.excerpt, location, reason: input.reason, explanation,
        notifierName: name, notifierEmail: email, notifierId: ctx.userId ?? null, locale: ctx.locale,
      },
    });
    await log(tx, null, "RECEIVE_NOTICE", "notice", n.id, target.label, `${input.reason}${email ? "" : " (anonymous)"}`);
    return n;
  });

  const urgent = URGENT_NOTICE_REASONS.includes(input.reason);
  void notifyReview({
    kind: "NOTICE_RECEIVED",
    section: "notices",
    subject: (t) => (urgent ? t("Urgent notice of illegal content: {target}", { target: target.label }) : t("Notice of illegal content: {target}", { target: target.label })),
    lines: (t) => [
      t("A notice of illegal content was received about {target}.", { target: target.label }),
      t("Reason: {reason}", { reason: t(NOTICE_REASON_LABEL[input.reason]) }),
      `« ${explanation} »`,
    ],
  });
  if (email) {
    try {
      await sendMail(dsaMails.noticeReceived(email, { ref: notice.id, target: target.label, location, reason: input.reason }, appUrl(), ctx.locale));
    } catch (e) {
      console.error("notice acknowledgement failed", e);
    }
  }
  return { id: notice.id, receivedAt: notice.createdAt.toISOString() };
}

/* ---------- Statements of reasons (art. 17) ---------- */

export type StatementInput = {
  userId: string; decision: Exclude<DsaDecision, "NO_ACTION">; targetType: "photo" | "series" | "creator" | "message" | "user"; targetId: string; targetLabel: string;
  ground: DecisionGround; clause: string; facts: string; noticeId?: string | null;
};
type PendingStatement = { id: string; token: string; to: string; locale: Locale; mail: Omit<Parameters<typeof dsaMails.statement>[1], "appealLink" | "ref"> };

/** Records the statement inside the decision's transaction; `sendStatements` e-mails it once committed. Null for an account already deleted. */
export async function createStatementTx(tx: Tx, adminId: string, s: StatementInput): Promise<PendingStatement | null> {
  const user = await tx.user.findUnique({ where: { id: s.userId }, select: { email: true, username: true, locale: true, deletedAt: true } });
  if (!user || user.deletedAt) return null;
  const token = newToken();
  const row = await tx.statement.create({
    data: {
      userId: s.userId, noticeId: s.noticeId ?? null, decision: s.decision, targetType: s.targetType, targetId: s.targetId, targetLabel: s.targetLabel,
      ground: s.ground, clause: s.clause, facts: s.facts, appealTokenHash: sha256(token), createdById: adminId,
    },
  });
  await log(tx, adminId, "SEND_STATEMENT", "user", s.userId, user.username, `${s.decision}: ${s.targetLabel}`);
  return {
    id: row.id, token, to: user.email, locale: asLocale(user.locale),
    mail: { decision: s.decision, target: s.targetLabel, ground: s.ground, clause: s.clause, facts: s.facts, fromNotice: !!s.noticeId },
  };
}

/** E-mails statements recorded by a committed decision. A mail failure is logged, never thrown: the decision stands. */
export async function sendStatements(pending: (PendingStatement | null)[]) {
  for (const s of pending) {
    if (!s) continue;
    try {
      await sendMail(dsaMails.statement(s.to, { ...s.mail, ref: s.id, appealLink: appealLink("s", s.id, s.token) }, appUrl(), s.locale));
    } catch (e) {
      console.error("statement of reasons failed", e);
    }
  }
}

/**
 * Statement for a decision taken on member reports (no notice): ground = our terms, the facts say which reports led to it.
 * `reasons` are the English labels of the report reasons, `clause` one of CONTENT_CLAUSE / CONDUCT_CLAUSE (both translated here).
 */
export async function reportStatementTx(
  tx: Tx, adminId: string,
  s: { userId: string; decision: Exclude<DsaDecision, "NO_ACTION">; targetType: StatementInput["targetType"]; targetId: string; targetLabel: string; reasons: string[]; clause: string; note?: string | null },
) {
  const user = await tx.user.findUnique({ where: { id: s.userId }, select: { locale: true } });
  const t = translator(asLocale(user?.locale ?? "en"));
  const facts = [t("Reported by members ({reasons}) and reviewed by a moderator.", { reasons: [...new Set(s.reasons)].map((r) => t(r)).join(", ") }), s.note?.trim()].filter(Boolean).join(" ").slice(0, MAX_FACTS);
  return createStatementTx(tx, adminId, { ...s, ground: "TERMS", clause: t(s.clause), facts });
}

/* ---------- Moderators: notices ---------- */

export type NoticeQueueItem = Awaited<ReturnType<typeof listNotices>>[number];

/** `open`: awaiting a decision (urgent first, then oldest). `done`: decided (latest first). */
export async function listNotices(view: "open" | "done") {
  const rows = await prisma.notice.findMany({
    where: { status: view === "open" ? "OPEN" : "DECIDED" },
    orderBy: view === "open" ? { createdAt: "asc" } : { resolvedAt: "desc" },
    take: 100,
    include: { notifier: { select: { username: true } }, _count: { select: { complaints: true } } },
  });
  const deciders = await usernames(rows.map((r) => r.resolvedById));
  const items = rows.map((n) => ({
    id: n.id, targetType: n.targetType, targetId: n.targetId, targetLabel: n.targetLabel, location: n.location, excerpt: n.excerpt,
    reason: n.reason, explanation: n.explanation, urgent: URGENT_NOTICE_REASONS.includes(n.reason),
    notifier: { name: n.notifierName, email: n.notifierEmail, member: n.notifier?.username ?? null },
    status: n.status, decision: n.decision, decisionNote: n.decisionNote, decisions: DECISIONS_BY_TARGET[n.targetType],
    receivedAt: n.createdAt.toISOString(), resolvedAt: n.resolvedAt?.toISOString() ?? null, resolvedBy: n.resolvedById ? (deciders.get(n.resolvedById) ?? null) : null,
    complaints: n._count.complaints,
  }));
  if (view === "open") items.sort((a, b) => Number(b.urgent) - Number(a.urgent));
  return items;
}

async function usernames(ids: (string | null)[]) {
  const set = [...new Set(ids.filter((i): i is string => !!i))];
  const users = set.length ? await prisma.user.findMany({ where: { id: { in: set } }, select: { id: true, username: true } }) : [];
  return new Map(users.map((u) => [u.id, u.username]));
}

export type NoticeDecisionInput = { decision: DsaDecision; ground?: DecisionGround | null; clause?: string | null; facts?: string | null; note?: string | null };

/** Who published the reported content: the person a decision on it affects. */
async function ownerOf(tx: Tx, type: NoticeTarget, id: string) {
  if (type === "PHOTO") return (await tx.photo.findUnique({ where: { id }, select: { series: { select: { creator: { select: { userId: true } } } } } }))?.series.creator.userId ?? null;
  if (type === "SERIES") return (await tx.series.findUnique({ where: { id }, select: { creator: { select: { userId: true } } } }))?.creator.userId ?? null;
  if (type === "CREATOR") return (await tx.creator.findUnique({ where: { id }, select: { userId: true } }))?.userId ?? null;
  return (await tx.message.findUnique({ where: { id }, select: { senderId: true } }))?.senderId ?? null;
}

/**
 * Decides on a notice. Any action needs its ground, the clause relied on and the facts: they make the statement of reasons
 * e-mailed to the person affected. The notifier is told the decision either way (when they gave an address).
 *  - photo: REMOVED hides it for everyone; ACCOUNT_SUSPENDED also bans its creator;
 *  - collection: RESTRICTED suspends it (off sale, out of the catalogue); ACCOUNT_SUSPENDED bans its creator;
 *  - creator: RESTRICTED suspends every published collection; ACCOUNT_SUSPENDED bans the account;
 *  - message: REMOVED deletes it (the notice keeps a copy); ACCOUNT_SUSPENDED bans its sender.
 */
export async function decideOnNotice(adminId: string, noticeId: string, input: NoticeDecisionInput) {
  const notice = await prisma.notice.findUnique({ where: { id: noticeId } });
  if (!notice) throw new AppError("NOT_FOUND");
  if (notice.status !== "OPEN") throw new AppError("NOT_FOUND", "This notice was already handled.");
  if (!DECISIONS_BY_TARGET[notice.targetType].includes(input.decision)) throw new AppError("INVALID_INPUT", "This decision does not apply to this content.");
  const acting = input.decision !== "NO_ACTION";
  const clause = clean(input.clause, MAX_CLAUSE);
  const facts = clean(input.facts, MAX_FACTS);
  const note = clean(input.note, 300);
  if (acting && (!input.ground || !DECISION_GROUNDS.includes(input.ground) || !clause || !facts)) {
    throw new AppError("INVALID_INPUT", "Give the ground, the clause relied on and the facts: they are sent to the person concerned.");
  }
  const notifierToken = notice.notifierEmail ? newToken() : null;
  const now = new Date();

  const pending = await prisma.$transaction(async (tx) => {
    const settled = await tx.notice.updateMany({
      where: { id: noticeId, status: "OPEN" },
      data: { status: "DECIDED", decision: input.decision, decisionNote: facts ?? note, resolvedById: adminId, resolvedAt: now, appealTokenHash: notifierToken ? sha256(notifierToken) : null },
    });
    if (settled.count === 0) throw new AppError("NOT_FOUND", "This notice was already handled.");
    await log(tx, adminId, "DECIDE_NOTICE", "notice", noticeId, notice.targetLabel, [input.decision, input.ground, clause, note].filter(Boolean).join(" · "));
    if (!acting) return null;

    const owner = await ownerOf(tx, notice.targetType, notice.targetId);
    if (!owner) throw new AppError("INVALID_INPUT", "This content no longer exists: decide “No action”.");
    const actNote = note ?? `Notice ${noticeId}`;
    let target: Pick<StatementInput, "targetType" | "targetId" | "targetLabel"> = { targetType: notice.targetType.toLowerCase() as StatementInput["targetType"], targetId: notice.targetId, targetLabel: notice.targetLabel };
    if (notice.targetType === "PHOTO") {
      const hidden = await tx.photo.updateMany({ where: { id: notice.targetId, hiddenAt: null }, data: { hiddenAt: now } });
      if (hidden.count > 0) await log(tx, adminId, "HIDE_PHOTO", "photo", notice.targetId, notice.targetLabel, actNote);
    } else if (notice.targetType === "SERIES" && input.decision === "RESTRICTED") {
      await suspendSeriesTx(tx, adminId, notice.targetId, actNote);
    } else if (notice.targetType === "CREATOR" && input.decision === "RESTRICTED") {
      const live = await tx.series.findMany({ where: { creatorId: notice.targetId, status: { in: ["LIVE", "ARCHIVED"] } }, select: { id: true } });
      if (live.length === 0) throw new AppError("INVALID_INPUT", "This creator has no published collection to restrict.");
      for (const s of live) await suspendSeriesTx(tx, adminId, s.id, actNote);
    } else if (notice.targetType === "MESSAGE" && input.decision === "REMOVED") {
      await tx.message.delete({ where: { id: notice.targetId } });
    }
    if (input.decision === "ACCOUNT_SUSPENDED") {
      await banUserTx(tx, adminId, owner, actNote);
      const u = await tx.user.findUniqueOrThrow({ where: { id: owner }, select: { username: true } });
      target = { targetType: "user", targetId: owner, targetLabel: `@${u.username} (${notice.targetLabel})` };
    }
    return createStatementTx(tx, adminId, { userId: owner, decision: input.decision as StatementInput["decision"], ...target, ground: input.ground!, clause: clause!, facts: facts!, noticeId });
  });

  await sendStatements([pending]);
  if (notice.notifierEmail && notifierToken) {
    try {
      await sendMail(dsaMails.noticeDecided(notice.notifierEmail, { ref: notice.id, target: notice.targetLabel, decision: input.decision, appealLink: appealLink("n", notice.id, notifierToken) }, appUrl(), asLocale(notice.locale)));
    } catch (e) {
      console.error("notice decision e-mail failed", e);
    }
  }
}

/* ---------- Internal complaints (art. 20) ---------- */

/**
 * The person affected (`s`: statement id) or the notifier (`n`: notice id) contests a decision with the token of their e-mail,
 * within 6 months. One complaint per decision.
 */
export async function submitComplaint(input: { kind: "s" | "n"; id: string; token: string; body: string }, ctx: { ip: string }) {
  const body = clean(input.body, MAX_COMPLAINT);
  if (!body) throw new AppError("INVALID_INPUT", "Explain why you contest this decision.");
  await rateLimit(`complaint:${ctx.ip}`, COMPLAINTS_PER_HOUR, 3_600_000);
  const invalid = new AppError("INVALID_TOKEN", "This link is invalid or has expired.");
  const hash = sha256(input.token);
  const decided = input.kind === "s"
    ? await prisma.statement.findFirst({ where: { id: input.id, appealTokenHash: hash }, select: { id: true, targetLabel: true, createdAt: true } }).then((s) => s && { label: s.targetLabel, at: s.createdAt })
    : await prisma.notice.findFirst({ where: { id: input.id, appealTokenHash: hash, status: "DECIDED" }, select: { targetLabel: true, resolvedAt: true } }).then((n) => n && { label: n.targetLabel, at: n.resolvedAt! });
  if (!decided) throw invalid;
  if (Date.now() - decided.at.getTime() > COMPLAINT_WINDOW_DAYS * 86_400_000) throw new AppError("INVALID_INPUT", "The 6-month period to contest this decision is over.");
  const where = input.kind === "s" ? { statementId: input.id } : { noticeId: input.id };
  if (await prisma.complaint.findFirst({ where, select: { id: true } })) throw new AppError("ALREADY_REPORTED", "You already contested this decision.");
  const complaint = await prisma.$transaction(async (tx) => {
    const c = await tx.complaint.create({ data: { ...where, body } });
    await log(tx, null, "RECEIVE_COMPLAINT", "complaint", c.id, decided.label, input.kind === "s" ? "By the person affected" : "By the notifier");
    return c;
  });
  void notifyReview({
    kind: "COMPLAINT_RECEIVED",
    section: "complaints",
    subject: (t) => t("Complaint against a moderation decision: {target}", { target: decided.label }),
    lines: (t) => [
      input.kind === "s" ? t("The person affected by a decision about {target} contests it.", { target: decided.label }) : t("The notifier contests the decision about {target}.", { target: decided.label }),
      `« ${body} »`,
    ],
  });
  return { id: complaint.id };
}

export type ComplaintQueueItem = Awaited<ReturnType<typeof listComplaints>>[number];

/** `open`: oldest first. `done`: latest decided first. With the decision contested. */
export async function listComplaints(view: "open" | "done") {
  const rows = await prisma.complaint.findMany({
    where: view === "open" ? { status: "OPEN" } : { status: { not: "OPEN" } },
    orderBy: view === "open" ? { createdAt: "asc" } : { resolvedAt: "desc" },
    take: 100,
    include: {
      statement: { include: { user: { select: { username: true, bannedAt: true } } } },
      notice: { select: { id: true, targetLabel: true, decision: true, decisionNote: true, reason: true, notifierName: true } },
    },
  });
  const deciders = await usernames(rows.map((r) => r.resolvedById));
  return rows.map((c) => {
    const s = c.statement, n = c.notice;
    return {
      id: c.id, by: s ? ("affected" as const) : ("notifier" as const), body: c.body, status: c.status, outcomeNote: c.outcomeNote,
      receivedAt: c.createdAt.toISOString(), resolvedAt: c.resolvedAt?.toISOString() ?? null, resolvedBy: c.resolvedById ? (deciders.get(c.resolvedById) ?? null) : null,
      ref: s?.id ?? n?.id ?? "", decision: s?.decision ?? n?.decision ?? null, targetLabel: s?.targetLabel ?? n?.targetLabel ?? "",
      ground: s?.ground ?? null, clause: s?.clause ?? null, facts: s?.facts ?? n?.decisionNote ?? null,
      complainant: s ? `@${s.user.username}` : (n?.notifierName ?? null),
    };
  });
}

/**
 * Settles a complaint. REVERSED undoes what can be undone automatically (a removed photo is shown again, a restricted
 * collection goes back on sale, a suspended account is unbanned); anything else is restored by hand. The complainant is told.
 */
export async function decideOnComplaint(adminId: string, complaintId: string, input: { outcome: "UPHELD" | "REVERSED"; note: string }) {
  const note = clean(input.note, MAX_FACTS);
  if (!note) throw new AppError("INVALID_INPUT", "Explain the outcome: it is sent to the person who complained.");
  const c = await prisma.complaint.findUnique({
    where: { id: complaintId },
    include: { statement: { include: { user: { select: { email: true, locale: true, deletedAt: true } } } }, notice: true },
  });
  if (!c) throw new AppError("NOT_FOUND");
  const label = c.statement?.targetLabel ?? c.notice?.targetLabel ?? "";
  await prisma.$transaction(async (tx) => {
    const settled = await tx.complaint.updateMany({ where: { id: complaintId, status: "OPEN" }, data: { status: input.outcome, outcomeNote: note, resolvedById: adminId, resolvedAt: new Date() } });
    if (settled.count === 0) throw new AppError("NOT_FOUND", "This complaint was already handled.");
    await log(tx, adminId, "DECIDE_COMPLAINT", "complaint", complaintId, label, `${input.outcome} · ${note}`);
    if (input.outcome === "REVERSED" && c.statement) await reverseTx(tx, adminId, c.statement, note);
  });
  const to = c.statement ? (c.statement.user.deletedAt ? null : c.statement.user.email) : c.notice?.notifierEmail;
  const locale = asLocale(c.statement ? c.statement.user.locale : (c.notice?.locale ?? "en"));
  if (to) {
    try {
      await sendMail(dsaMails.complaintDecided(to, { ref: c.statement?.id ?? c.notice?.id ?? "", reversed: input.outcome === "REVERSED", note }, appUrl(), locale));
    } catch (e) {
      console.error("complaint outcome e-mail failed", e);
    }
  }
}

/** Undoes a decision found wrong on complaint, as far as it can be undone. */
async function reverseTx(tx: Tx, adminId: string, s: { decision: DsaDecision; targetType: string; targetId: string; userId: string }, note: string) {
  if (s.decision === "ACCOUNT_SUSPENDED") {
    const u = await tx.user.findUnique({ where: { id: s.userId }, select: { username: true, bannedAt: true } });
    if (u?.bannedAt) {
      await tx.user.update({ where: { id: s.userId }, data: { bannedAt: null, banReason: null } });
      await log(tx, adminId, "UNBAN_USER", "user", s.userId, u.username, note);
    }
    return;
  }
  if (s.targetType === "photo") {
    const p = await tx.photo.findUnique({ where: { id: s.targetId }, include: { series: { select: { title: true } } } });
    if (p?.hiddenAt) {
      await tx.photo.update({ where: { id: p.id }, data: { hiddenAt: null } });
      await log(tx, adminId, "RESTORE_PHOTO", "photo", p.id, `#${p.number} ${p.title} (${p.series.title})`, note);
    }
  } else if (s.targetType === "series") {
    const sr = await tx.series.findUnique({ where: { id: s.targetId }, select: { title: true, status: true, creator: { select: { user: { select: { bannedAt: true } } } } } });
    if (sr?.status === "SUSPENDED" && !sr.creator.user.bannedAt) {
      await tx.series.update({ where: { id: s.targetId }, data: { status: "LIVE" } });
      await log(tx, adminId, "RESTORE_SERIES", "series", s.targetId, sr.title, note);
    }
  }
}

export async function dsaCounts() {
  const [openNotices, openComplaints] = await Promise.all([prisma.notice.count({ where: { status: "OPEN" } }), prisma.complaint.count({ where: { status: "OPEN" } })]);
  return { openNotices, openComplaints };
}
