import type { DecisionGround, DsaDecision, NoticeReason, NoticeTarget } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";
import { asLocale, type Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import { prisma, type Tx } from "./db";
import { dsaMails, receivedAtText } from "./dsa-email";
import { AppError } from "./errors";
import { isEnabled } from "./flags";
import { appUrl, sendMail } from "./mail";
import { isPhotoHeld, isSeriesHeld, isUserHeld, messageHeld, underTakedown } from "./legal-hold";
import { banUserTx, log, suspendSeriesTx, type BanEffects } from "./moderation";
import { rateLimit } from "./ratelimit";
import { notifyReview } from "./review-alerts";
import { newToken, sha256 } from "./session";

/**
 * Digital Services Act (docs/LEGAL_TODO.md, phase 4):
 *  - art. 16 notice and action: anyone, signed in or not, reports illegal content on public view (a photo, a collection, a
 *    creator page), or a private message of a conversation they take part in. Name and e-mail are required, except for child
 *    sexual abuse material. The notifier gets an acknowledgement (reference, category, time: never their own text, so the form
 *    cannot relay a message to an arbitrary address), then the decision with a way to contest it;
 *  - art. 17 statement of reasons: every decision that removes or restricts someone's content or suspends their account is
 *    e-mailed to them with the facts the moderator wrote for them (never the internal journal note), the ground, the absence of
 *    automated means and the redress routes;
 *  - art. 20 internal complaint: the person affected (or the notifier) contests a decision within 6 months through the signed
 *    link of that e-mail (no account needed: a suspended member cannot sign in). A moderator upholds or reverses it; a reversal
 *    undoes only what that decision changed, and only where no later decision changed it again.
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
/** Shown first in the queue and announced to the moderators on their own (throttled) channel. */
export const URGENT_NOTICE_REASONS: readonly NoticeReason[] = ["CHILD_SEXUAL_ABUSE", "NON_CONSENSUAL_INTIMATE", "TERRORISM"];

export const MAX_LOCATION = 500;
export const MAX_EXPLANATION = 2000;
export const MAX_NAME = 120;
export const MAX_CLAUSE = 300;
export const MAX_FACTS = 1000;
export const MAX_COMPLAINT = 2000;
const MAX_EXCERPT = 1000;
/** Notices per address (IPv4, or IPv6 /64): per hour, and per day. */
export const NOTICES_PER_HOUR = 5;
export const NOTICES_PER_DAY = 20;
/** Acknowledgements per recipient address and per day: past it the notice is stored, the e-mail skipped. */
export const ACKS_PER_RECIPIENT_PER_DAY = 3;
/** Acknowledgements per hour on the whole site: past it notices are stored, the e-mails skipped. */
export const ACKS_PER_HOUR_SITE_WIDE = 200;
/** At most one e-mail to the moderators per 10 minutes about new notices (one channel for urgent ones, one for the rest). */
export const NOTICE_ALERT_WINDOW_MS = 600_000;
/** Complaints per address and per hour. */
export const COMPLAINTS_PER_HOUR = 5;
/** Time to lodge an internal complaint (art. 20(1)): 6 months, counted from the decision. */
export const COMPLAINT_WINDOW_DAYS = 183;
/** A later journal entry counts as "another decision" past this margin after the statement (same transaction otherwise). */
const SAME_DECISION_MS = 5_000;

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

/**
 * One mailbox, one key: lower case, no `+tag`, and for Gmail no dots in the local part (`A.n.a+x@googlemail.com` →
 * `ana@gmail.com`), so the per-recipient cap cannot be dodged by spelling one address many ways.
 */
export function mailboxKey(email: string) {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 0) return e;
  let local = e.slice(0, at).split("+")[0];
  let domain = e.slice(at + 1);
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replaceAll(".", "");
    domain = "gmail.com";
  }
  return `${local}@${domain}`;
}

/** `rateLimit` that answers instead of throwing: false once over the limit. */
async function allowed(key: string, max: number, windowMs: number) {
  try {
    await rateLimit(key, max, windowMs);
    return true;
  } catch (e) {
    if (e instanceof AppError && e.code === "RATE_LIMITED") return false;
    throw e;
  }
}

/* ---------- What a decision changed ---------- */

/**
 * Stored on the statement: exactly what the decision changed, so a reversal undoes that and nothing else.
 * `photos` hidden, `series` suspended (with the status they had), `banned` account, `creatorId` profile switched off and
 * `cases` taken off sale by the ban, `messageDeleted` (cannot be undone).
 */
export type Effects = { photos: string[]; series: { id: string; prev: string }[]; banned: boolean; creatorId: string | null; cases: string[]; messageDeleted: boolean };
export const noEffects = (): Effects => ({ photos: [], series: [], banned: false, creatorId: null, cases: [], messageDeleted: false });
export function addBan(e: Effects, ban: BanEffects): Effects {
  e.banned = ban.banned;
  e.creatorId = ban.creatorId;
  e.cases.push(...ban.cases);
  for (const s of ban.series) if (!e.series.some((x) => x.id === s.id)) e.series.push(s);
  return e;
}
const asEffects = (v: unknown): Effects => ({ ...noEffects(), ...(v && typeof v === "object" ? (v as Partial<Effects>) : {}) });

/* ---------- Notices (anyone) ---------- */

/** The identifier in what the notifier pasted: itself, or the last segment of an address (`…/creators/ana` → `ana`), without a leading @. */
export function targetKey(ref: string) {
  const raw = ref.trim();
  const path = raw.includes("/") ? (raw.split(/[?#]/)[0].split("/").filter(Boolean).at(-1) ?? "") : raw;
  return path.replace(/^@/, "");
}

type Resolved = { type: NoticeTarget; id: string; label: string; excerpt: string | null };

/**
 * The reported content, only among what the notifier can see: a photo shown publicly (not hidden, not waiting for review, its
 * collection on sale or archived), a collection on public view (slug or id), an active creator (handle or id), or a message
 * of a conversation the signed-in notifier takes part in. Anything else answers like an unknown identifier.
 */
export async function resolveTarget(kind: NoticeTargetKind, ref: string, userId: string | null): Promise<Resolved | null> {
  const key = targetKey(ref);
  if (!key) return null;
  if (kind === "photo") {
    const p = await prisma.photo.findFirst({
      where: { id: key, hiddenAt: null, pendingAt: null, series: { status: { in: ["LIVE", "ARCHIVED"] } } },
      select: { id: true, number: true, title: true, series: { select: { title: true } } },
    });
    return p && { type: "PHOTO", id: p.id, label: `#${p.number} ${p.title} (${p.series.title})`, excerpt: null };
  }
  if (kind === "series") {
    const s = await prisma.series.findFirst({ where: { OR: [{ slug: key }, { id: key }], status: { in: ["LIVE", "ARCHIVED"] } }, select: { id: true, title: true, creator: { select: { handle: true } } } });
    return s && { type: "SERIES", id: s.id, label: `${s.title} (@${s.creator.handle})`, excerpt: null };
  }
  if (kind === "creator") {
    const c = await prisma.creator.findFirst({ where: { OR: [{ handle: key }, { id: key }], active: true }, select: { id: true, handle: true } });
    return c && { type: "CREATOR", id: c.id, label: `@${c.handle}`, excerpt: null };
  }
  if (!userId) return null;
  const m = await prisma.message.findFirst({
    where: { id: key, conversation: { OR: [{ userId }, { creator: { userId } }] } },
    select: { id: true, body: true, sender: { select: { username: true } } },
  });
  return m && { type: "MESSAGE", id: m.id, label: `Message from @${m.sender.username}`, excerpt: m.body.slice(0, MAX_EXCERPT) };
}

export type NoticeInput = {
  targetType: NoticeTargetKind; targetId: string; location?: string | null; reason: NoticeReason; explanation: string;
  name?: string | null; email?: string | null; goodFaith: boolean;
};

/**
 * Records a notice of illegal content. `ip` is the rate-limit bucket (`ipBucket`: the IPv6 /64), `userId` the signed-in member
 * if any. Name and e-mail are required unless the reason is child sexual abuse material.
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
  // Abuse protection: an anonymous form, so per address (the route also requires our own Origin). Counted before the lookup,
  // so the form cannot be used to probe which identifiers exist.
  await rateLimit(`notice-h:${ctx.ip}`, NOTICES_PER_HOUR, 3_600_000);
  await rateLimit(`notice-d:${ctx.ip}`, NOTICES_PER_DAY, 86_400_000);
  const userId = ctx.userId ?? null;
  const target = await resolveTarget(input.targetType, input.targetId, userId);
  if (!target) throw new AppError("NOT_FOUND", "We could not find this content. Check its address or identifier.");

  const location = clean(input.location, MAX_LOCATION) ?? `${input.targetType}:${input.targetId.trim()}`;
  const notice = await prisma.$transaction(async (tx) => {
    const n = await tx.notice.create({
      data: {
        targetType: target.type, targetId: target.id, targetLabel: target.label, excerpt: target.excerpt, location, reason: input.reason, explanation,
        notifierName: name, notifierEmail: email, notifierId: userId, locale: ctx.locale,
      },
    });
    await log(tx, null, "RECEIVE_NOTICE", "notice", n.id, target.label, `${input.reason}${email ? "" : " (anonymous)"}`);
    return n;
  });

  void alertModerators(URGENT_NOTICE_REASONS.includes(input.reason));
  // The acknowledgement carries no text from the form, and each address gets a few a day at most.
  if (email && (await allowed(`notice-ack:${sha256(mailboxKey(email))}`, ACKS_PER_RECIPIENT_PER_DAY, 86_400_000)) && (await allowed("notice-ack-all", ACKS_PER_HOUR_SITE_WIDE, 3_600_000))) {
    try {
      await sendMail(dsaMails.noticeReceived(email, { ref: notice.id, reason: input.reason, receivedAt: receivedAtText(notice.createdAt) }, appUrl(), ctx.locale));
    } catch (e) {
      console.error("notice acknowledgement failed", e);
    }
  }
  return { id: notice.id, receivedAt: notice.createdAt.toISOString() };
}

/**
 * Tells the moderators there are notices to review: at most one e-mail per 10 minutes per channel (urgent / other), with the
 * counts at that moment, so a flood of notices cannot flood their mailbox. Never throws.
 */
async function alertModerators(urgent: boolean) {
  try {
    if (!(await allowed(urgent ? "notice-alert-urgent" : "notice-alert", 1, NOTICE_ALERT_WINDOW_MS))) return;
    const [open, urgentOpen] = await Promise.all([
      prisma.notice.count({ where: { status: "OPEN" } }),
      prisma.notice.count({ where: { status: "OPEN", reason: { in: [...URGENT_NOTICE_REASONS] } } }),
    ]);
    await notifyReview({
      kind: "NOTICE_RECEIVED",
      section: "notices",
      subject: (t) => (urgent ? t("Urgent notices of illegal content to review: {n}", { n: open }) : t("Notices of illegal content to review: {n}", { n: open })),
      lines: (t) => [t("{n} notices of illegal content are waiting, {urgent} of them urgent.", { n: open, urgent: urgentOpen }), t("You get at most one such e-mail every 10 minutes.")],
    });
  } catch (e) {
    console.error("notice alert failed", e);
  }
}

/* ---------- Statements of reasons (art. 17) ---------- */

export type StatementInput = {
  userId: string; decision: Exclude<DsaDecision, "NO_ACTION">; targetType: "photo" | "series" | "creator" | "message" | "user"; targetId: string; targetLabel: string;
  ground: DecisionGround; clause: string; facts: string; noticeId?: string | null; effects: Effects;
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
      ground: s.ground, clause: s.clause, facts: s.facts, appealTokenHash: sha256(token), effects: s.effects, createdById: adminId,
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
 * Statement for a decision taken on member reports (no notice), only while the dsa flag is on (off: null, nothing required or
 * sent, as before the DSA tools). Ground = our terms. `facts` is what the moderator wrote for
 * the person (required: it is sent to them; the journal note never is), after a line naming the report reasons. `reasons` are
 * the English labels of the report reasons, `clause` one of CONTENT_CLAUSE / CONDUCT_CLAUSE (both translated here).
 */
export async function reportStatementTx(
  tx: Tx, adminId: string,
  s: { userId: string; decision: Exclude<DsaDecision, "NO_ACTION">; targetType: StatementInput["targetType"]; targetId: string; targetLabel: string; reasons: string[]; clause: string; facts?: string | null; effects: Effects },
) {
  // Flag dsa off: decisions on member reports work as before, without facts or a statement of reasons.
  if (!(await isEnabled("dsa"))) return null;
  const written = clean(s.facts, MAX_FACTS);
  if (!written) throw new AppError("INVALID_INPUT", "Describe the facts for the person concerned: they receive them by e-mail.");
  const user = await tx.user.findUnique({ where: { id: s.userId }, select: { locale: true } });
  const t = translator(asLocale(user?.locale ?? "en"));
  const facts = [t("Reported by members ({reasons}) and reviewed by a moderator.", { reasons: [...new Set(s.reasons)].map((r) => t(r)).join(", ") }), written].join(" ").slice(0, MAX_FACTS);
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
 * e-mailed to the person affected (the journal note stays internal). The notifier is told the decision either way.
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
    const effects = noEffects();
    let target: Pick<StatementInput, "targetType" | "targetId" | "targetLabel"> = { targetType: notice.targetType.toLowerCase() as StatementInput["targetType"], targetId: notice.targetId, targetLabel: notice.targetLabel };
    if (notice.targetType === "PHOTO") {
      const hidden = await tx.photo.updateMany({ where: { id: notice.targetId, hiddenAt: null }, data: { hiddenAt: now } });
      if (hidden.count > 0) {
        effects.photos.push(notice.targetId);
        await log(tx, adminId, "HIDE_PHOTO", "photo", notice.targetId, notice.targetLabel, actNote);
      }
    } else if (notice.targetType === "SERIES" && input.decision === "RESTRICTED") {
      const s = await suspendSeriesTx(tx, adminId, notice.targetId, actNote);
      if (s) effects.series.push(s);
    } else if (notice.targetType === "CREATOR" && input.decision === "RESTRICTED") {
      const live = await tx.series.findMany({ where: { creatorId: notice.targetId, status: { in: ["LIVE", "ARCHIVED"] } }, select: { id: true }, orderBy: { id: "asc" } });
      if (live.length === 0) throw new AppError("INVALID_INPUT", "This creator has no published collection to restrict.");
      for (const s of live) {
        const done = await suspendSeriesTx(tx, adminId, s.id, actNote);
        if (done) effects.series.push(done);
      }
    } else if (notice.targetType === "MESSAGE" && input.decision === "REMOVED") {
      if (await messageHeld(tx, notice.targetId)) throw new AppError("INVALID_INPUT", "This message is under a legal hold: it cannot be deleted.");
      await tx.message.delete({ where: { id: notice.targetId } });
      effects.messageDeleted = true;
    }
    if (input.decision === "ACCOUNT_SUSPENDED") {
      addBan(effects, await banUserTx(tx, adminId, owner, actNote));
      const u = await tx.user.findUniqueOrThrow({ where: { id: owner }, select: { username: true } });
      target = { targetType: "user", targetId: owner, targetLabel: `@${u.username} (${notice.targetLabel})` };
    }
    return createStatementTx(tx, adminId, { userId: owner, decision: input.decision as StatementInput["decision"], ...target, ground: input.ground!, clause: clause!, facts: facts!, noticeId, effects });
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
 * within 6 months. One complaint per decision (also enforced by a unique index, for two requests at once).
 */
export async function submitComplaint(input: { kind: "s" | "n"; id: string; token: string; body: string }, ctx: { ip: string }) {
  const body = clean(input.body, MAX_COMPLAINT);
  if (!body) throw new AppError("INVALID_INPUT", "Explain why you contest this decision.");
  await rateLimit(`complaint:${ctx.ip}`, COMPLAINTS_PER_HOUR, 3_600_000);
  const invalid = new AppError("INVALID_TOKEN", "This link is invalid or has expired.");
  const hash = sha256(input.token);
  const decided = input.kind === "s"
    ? await prisma.statement.findFirst({ where: { id: input.id, appealTokenHash: hash }, select: { id: true, targetLabel: true, createdAt: true } }).then((s) => s && { label: s.targetLabel, at: s.createdAt })
    : await prisma.notice.findFirst({ where: { id: input.id, appealTokenHash: hash, status: "DECIDED" }, select: { targetLabel: true, resolvedAt: true } }).then((n) => n && n.resolvedAt && { label: n.targetLabel, at: n.resolvedAt });
  if (!decided) throw invalid;
  if (Date.now() - decided.at.getTime() > COMPLAINT_WINDOW_DAYS * 86_400_000) throw new AppError("INVALID_INPUT", "The 6-month period to contest this decision is over.");
  const where = input.kind === "s" ? { statementId: input.id } : { noticeId: input.id };
  const already = new AppError("ALREADY_REPORTED", "You already contested this decision.");
  if (await prisma.complaint.findFirst({ where, select: { id: true } })) throw already;
  let complaint;
  try {
    complaint = await prisma.$transaction(async (tx) => {
      const c = await tx.complaint.create({ data: { ...where, body } });
      await log(tx, null, "RECEIVE_COMPLAINT", "complaint", c.id, decided.label, input.kind === "s" ? "By the person affected" : "By the notifier");
      return c;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw already;
    throw e;
  }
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
 * Settles a complaint. REVERSED undoes what the contested decision itself changed (`Effects`), each part only where no later
 * decision changed it again: the ban it set, the photos it hid, the collections it suspended (back to their previous status),
 * the creator profile and cases its ban switched off. `restored` is false when something could not be undone (a later
 * decision, a deleted message): the moderator is told, and so is the complainant, in those words.
 * Never undone, whatever the complaint: what is under an active legal hold or an emergency takedown (src/server/legal.ts).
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
  let restored = true;
  await prisma.$transaction(async (tx) => {
    const settled = await tx.complaint.updateMany({ where: { id: complaintId, status: "OPEN" }, data: { status: input.outcome, outcomeNote: note, resolvedById: adminId, resolvedAt: new Date() } });
    if (settled.count === 0) throw new AppError("NOT_FOUND", "This complaint was already handled.");
    if (input.outcome === "REVERSED" && c.statement) restored = await reverseTx(tx, adminId, c.statement, note);
    await log(tx, adminId, "DECIDE_COMPLAINT", "complaint", complaintId, label, `${input.outcome}${restored ? "" : " (partly restored)"} · ${note}`);
  });
  const to = c.statement ? (c.statement.user.deletedAt ? null : c.statement.user.email) : c.notice?.notifierEmail;
  const locale = asLocale(c.statement ? c.statement.user.locale : (c.notice?.locale ?? "en"));
  const outcome = input.outcome === "UPHELD" ? "UPHELD" : restored ? "REVERSED" : "PARTIAL";
  if (to) {
    try {
      await sendMail(dsaMails.complaintDecided(to, { ref: c.statement?.id ?? c.notice?.id ?? "", outcome, note }, appUrl(), locale));
    } catch (e) {
      console.error("complaint outcome e-mail failed", e);
    }
  }
  return { restored: input.outcome === "UPHELD" || restored };
}

/** Undoes, as far as it is still this decision's doing, what a statement's decision changed. True when everything was restored. */
async function reverseTx(tx: Tx, adminId: string, s: { userId: string; createdAt: Date; effects: Prisma.JsonValue }, note: string) {
  // Made before effects were recorded: what it changed is unknown, so nothing is undone automatically (PARTIAL).
  if (!s.effects || typeof s.effects !== "object" || Array.isArray(s.effects) || Object.keys(s.effects).length === 0) return false;
  const e = asEffects(s.effects);
  const since = new Date(s.createdAt.getTime() + SAME_DECISION_MS);
  const later = async (action: "BAN_USER" | "HIDE_PHOTO" | "SUSPEND_SERIES", targetId: string) =>
    (await tx.moderationLog.count({ where: { action, targetId, createdAt: { gt: since } } })) > 0;
  let complete = !e.messageDeleted;
  // Evidence under a legal hold, or content under an emergency takedown, is never restored by a complaint.
  const frozen = {
    user: async (id: string) => (await isUserHeld(tx, id)) || (await underTakedown(tx, "user", id)),
    series: async (id: string) => (await isSeriesHeld(tx, id)) || (await underTakedown(tx, "series", id)),
    photo: async (id: string) => (await isPhotoHeld(tx, id)) || (await underTakedown(tx, "photo", id)),
  };

  let banLifted = false;
  if (e.banned) {
    const u = await tx.user.findUnique({ where: { id: s.userId }, select: { username: true, bannedAt: true } });
    if (u?.bannedAt) {
      const sameBan = Math.abs(u.bannedAt.getTime() - s.createdAt.getTime()) <= SAME_DECISION_MS;
      if (sameBan && !(await later("BAN_USER", s.userId)) && !(await frozen.user(s.userId))) {
        await tx.user.update({ where: { id: s.userId }, data: { bannedAt: null, banReason: null } });
        await log(tx, adminId, "UNBAN_USER", "user", s.userId, u.username, note);
        banLifted = true;
      } else complete = false;
    } else banLifted = true; // already lifted by someone else
  }
  if (e.creatorId || e.cases.length) {
    if (!e.banned || banLifted) {
      if (e.creatorId) await tx.creator.updateMany({ where: { id: e.creatorId, active: false }, data: { active: true } });
      if (e.cases.length) await tx.case.updateMany({ where: { id: { in: e.cases }, active: false }, data: { active: true } });
    } else complete = false;
  }
  for (const x of e.series) {
    const sr = await tx.series.findUnique({ where: { id: x.id }, select: { title: true, status: true, creator: { select: { user: { select: { bannedAt: true } } } } } });
    if (!sr || sr.status !== "SUSPENDED") continue;
    if (sr.creator.user.bannedAt || (await later("SUSPEND_SERIES", x.id)) || (await frozen.series(x.id))) { complete = false; continue; }
    await tx.series.update({ where: { id: x.id }, data: { status: x.prev as "LIVE" | "ARCHIVED" } });
    await log(tx, adminId, "RESTORE_SERIES", "series", x.id, sr.title, note);
  }
  for (const id of e.photos) {
    const p = await tx.photo.findUnique({ where: { id }, include: { series: { select: { title: true } } } });
    if (!p?.hiddenAt) continue;
    if ((await later("HIDE_PHOTO", id)) || (await frozen.photo(id))) { complete = false; continue; }
    await tx.photo.update({ where: { id }, data: { hiddenAt: null } });
    await log(tx, adminId, "RESTORE_PHOTO", "photo", id, `#${p.number} ${p.title} (${p.series.title})`, note);
  }
  return complete;
}

export async function dsaCounts() {
  const [openNotices, openComplaints] = await Promise.all([prisma.notice.count({ where: { status: "OPEN" } }), prisma.complaint.count({ where: { status: "OPEN" } })]);
  return { openNotices, openComplaints };
}
