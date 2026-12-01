import { createHash } from "node:crypto";
import type { HoldEntity, Prisma, RequisitionStatus, TakedownGround, TakedownTarget } from "@/generated/prisma/client";
import { asLocale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import { completeDeferredErasures } from "./account-deletion";
import { prisma, type Tx } from "./db";
import { addBan, createStatementTx, noEffects, sendStatements, type Effects, type StatementInput } from "./dsa";
import { AppError } from "./errors";
import { banUserTx, log, suspendSeriesTx } from "./moderation";
import { readLegalFile, saveLegalFile, deleteLegalFile } from "./storage";

/**
 * Authorities (docs/LEGAL_TODO.md, « Retrait immédiat et gestion des réquisitions des autorités », docs/AUTHORITIES.md):
 *  - emergency takedown: a photo, a collection or an account hidden everywhere at once (CSAM, or an order of an authority).
 *    It reuses the moderation primitives (photo hidden, collection suspended, account banned) and adds `takenDownAt` on the
 *    collection / account, which every read path checks, creator included. Its evidence is put under a legal hold; the person
 *    concerned gets the statement of reasons (art. 17 DSA) at once, unless the authority requires confidentiality: then the
 *    reason and a date or a condition are recorded, and the statement is sent later by hand;
 *  - legal holds: data concerned by a requisition or a CSAM takedown is kept past its retention period (src/server/retention.ts),
 *    past its owner's erasure request (src/server/account-deletion.ts) and out of complaint reversals (src/server/dsa.ts);
 *  - the register of requisitions and orders, with private attachments, and the data package for an authority (one JSON file
 *    with its SHA-256, recorded in the register). Register, holds and exports: super admin only, every view and export journaled.
 * No automatic report to PHAROS: the procedure is documented (docs/AUTHORITIES.md, admin page).
 * Mirrored in Rust (rust/crates/moderation/src/legal.rs).
 */

export const HOLD_ENTITIES = ["USER", "PHOTO", "SERIES", "MESSAGE", "CONVERSATION", "CONNECTION_LOGS", "EMAIL"] as const satisfies readonly HoldEntity[];
export const TAKEDOWN_TARGETS = ["PHOTO", "SERIES", "USER"] as const satisfies readonly TakedownTarget[];
export const TAKEDOWN_GROUNDS = ["CSAM", "AUTHORITY_ORDER"] as const satisfies readonly TakedownGround[];
export const REQUISITION_STATUSES = ["RECEIVED", "IN_PROGRESS", "ANSWERED", "CLOSED"] as const satisfies readonly RequisitionStatus[];
/** What an export may contain besides the identity of the accounts (always there). */
/** "messages": only the conversations the requisition names; "allMessages": every conversation of the accounts. */
export const REQUESTED_DATA = ["connectionLogs", "purchases", "openings", "messages", "allMessages", "moderation"] as const;
export type RequestedData = (typeof REQUESTED_DATA)[number];

export const MAX_SHORT = 200;
export const MAX_TEXT = 4000;
export const MAX_REASON = 500;
export const MAX_ACCOUNTS = 20;
export const MAX_CONVERSATIONS = 50;
export const MAX_FILES_PER_REQUISITION = 20;
/** The PHAROS reporting platform (Ministry of the Interior), for illegal content and CSAM in particular. */
export const PHAROS_URL = "https://www.internet-signalement.gouv.fr";

/** Clauses of the statement of reasons, translated in the person's language. */
export const CSAM_CLAUSE = "French Criminal Code, art. 227-23 (child sexual abuse material)";
export const ORDER_CLAUSE = "Order of a competent authority (art. 9 DSA, art. 6 LCEN)";

const clean = (raw: string | null | undefined, max: number) => raw?.trim().slice(0, max) || null;
const need = (raw: string | null | undefined, max: number, message: string) => {
  const v = clean(raw, max);
  if (!v) throw new AppError("INVALID_INPUT", message);
  return v;
};
const photoLabel = (p: { number: number; title: string; series: { title: string } }) => `#${p.number} ${p.title} (${p.series.title})`;

/* ---------- What a reference points to ---------- */

type Account = { id: string; label: string };

/** An account by id, username, e-mail address or creator handle (with or without @). */
export async function findAccount(db: Pick<Tx, "user">, ref: string): Promise<Account | null> {
  const key = ref.trim().replace(/^@/, "");
  if (!key) return null;
  const u = await db.user.findFirst({
    where: { OR: [{ id: key }, { username: key }, { email: key.toLowerCase() }, { creator: { handle: key } }] },
    select: { id: true, username: true },
  });
  return u && { id: u.id, label: `@${u.username}` };
}

/** The entity a hold names, by id (or, for accounts, any reference `findAccount` takes; for e-mails, the address). */
async function resolveHoldEntity(tx: Tx, type: HoldEntity, ref: string): Promise<{ id: string; label: string }> {
  const key = ref.trim();
  const missing = new AppError("NOT_FOUND", "Nothing matches this identifier.");
  if (type === "EMAIL") {
    const email = key.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError("INVALID_INPUT", "Enter a valid e-mail address.");
    return { id: email, label: email };
  }
  if (type === "USER" || type === "CONNECTION_LOGS") {
    const a = await findAccount(tx, key);
    if (!a) throw missing;
    return { id: a.id, label: type === "USER" ? a.label : `${a.label} (connection logs)` };
  }
  if (type === "PHOTO") {
    const p = await tx.photo.findUnique({ where: { id: key }, select: { id: true, number: true, title: true, series: { select: { title: true } } } });
    if (!p) throw missing;
    return { id: p.id, label: photoLabel(p) };
  }
  if (type === "SERIES") {
    const s = await tx.series.findFirst({ where: { OR: [{ id: key }, { slug: key }] }, select: { id: true, title: true } });
    if (!s) throw missing;
    return { id: s.id, label: s.title };
  }
  if (type === "MESSAGE") {
    const m = await tx.message.findUnique({ where: { id: key }, select: { id: true, sender: { select: { username: true } } } });
    if (!m) throw missing;
    return { id: m.id, label: `Message from @${m.sender.username}` };
  }
  const c = await tx.conversation.findUnique({ where: { id: key }, select: { id: true, user: { select: { username: true } }, creator: { select: { handle: true } } } });
  if (!c) throw missing;
  return { id: c.id, label: `@${c.user.username} ↔ @${c.creator.handle}` };
}

/* ---------- Legal holds ---------- */

export type HoldInput = { entityType: HoldEntity; ref: string; reason: string; requisitionId?: string | null; takedownId?: string | null };

/** Places a hold (or returns the active one already placed on the same entity for the same requisition / takedown). */
export async function placeHoldTx(tx: Tx, adminId: string, input: HoldInput) {
  if (!HOLD_ENTITIES.includes(input.entityType)) throw new AppError("INVALID_INPUT", "Pick what the hold applies to.");
  const reason = need(input.reason, MAX_REASON, "Give the reason of the hold.");
  const entity = await resolveHoldEntity(tx, input.entityType, input.ref);
  if (input.requisitionId && !(await tx.requisition.findUnique({ where: { id: input.requisitionId }, select: { id: true } }))) throw new AppError("NOT_FOUND");
  const same = await tx.legalHold.findFirst({
    where: { entityType: input.entityType, entityId: entity.id, endedAt: null, requisitionId: input.requisitionId ?? null, takedownId: input.takedownId ?? null },
  });
  if (same) return same;
  const h = await tx.legalHold.create({
    data: { entityType: input.entityType, entityId: entity.id, label: entity.label, reason, requisitionId: input.requisitionId ?? null, takedownId: input.takedownId ?? null, createdById: adminId },
  });
  await log(tx, adminId, "PLACE_HOLD", "hold", h.id, `${input.entityType} ${entity.label}`, reason);
  return h;
}

export async function placeHold(adminId: string, input: HoldInput) {
  const h = await prisma.$transaction((tx) => placeHoldTx(tx, adminId, input));
  return { id: h.id };
}

/** Ends a hold. The data goes back to its normal retention, and erasures it deferred complete if nothing else holds them. */
export async function liftHold(adminId: string, holdId: string, rawNote: string) {
  const note = need(rawNote, MAX_REASON, "Say why the hold ends.");
  await prisma.$transaction(async (tx) => {
    const h = await tx.legalHold.findUnique({ where: { id: holdId } });
    if (!h) throw new AppError("NOT_FOUND");
    const ended = await tx.legalHold.updateMany({ where: { id: holdId, endedAt: null }, data: { endedAt: new Date(), endedById: adminId, endNote: note } });
    if (ended.count === 0) throw new AppError("NOT_FOUND", "This hold was already lifted.");
    await log(tx, adminId, "LIFT_HOLD", "hold", holdId, `${h.entityType} ${h.label}`, note);
  });
  await completeDeferredErasures();
}

export async function listHolds() {
  const rows = await prisma.legalHold.findMany({
    orderBy: [{ endedAt: { sort: "desc", nulls: "first" } }, { startedAt: "desc" }],
    take: 200,
    include: { requisition: { select: { reference: true, authority: true } }, takedown: { select: { targetLabel: true, ground: true } } },
  });
  return rows.map((h) => ({
    id: h.id, entityType: h.entityType, entityId: h.entityId, label: h.label, reason: h.reason, active: h.endedAt === null,
    requisition: h.requisition ? `${h.requisition.authority} · ${h.requisition.reference}` : null, takedown: h.takedown ? h.takedown.targetLabel : null,
    startedAt: h.startedAt.toISOString(), endedAt: h.endedAt?.toISOString() ?? null, endNote: h.endNote,
  }));
}

/* ---------- Emergency takedown ---------- */

export type TakedownInput = {
  targetType: TakedownTarget; ref: string; ground: TakedownGround; requisitionId?: string | null; facts: string; note?: string | null;
  confidential?: boolean; confidentialReason?: string | null; notifyAfter?: string | null; notifyCondition?: string | null;
};

type Target = { type: TakedownTarget; id: string; label: string; ownerId: string };

/** The content to take down: a photo (id), a collection (id or slug) or an account (`findAccount`). */
export async function resolveTakedownTarget(type: TakedownTarget, ref: string): Promise<Target> {
  const key = ref.trim();
  const missing = new AppError("NOT_FOUND", "Nothing matches this identifier.");
  if (type === "PHOTO") {
    const p = await prisma.photo.findUnique({ where: { id: key }, select: { id: true, number: true, title: true, series: { select: { title: true, creator: { select: { userId: true } } } } } });
    if (!p) throw missing;
    return { type, id: p.id, label: photoLabel(p), ownerId: p.series.creator.userId };
  }
  if (type === "SERIES") {
    const s = await prisma.series.findFirst({ where: { OR: [{ id: key }, { slug: key }] }, select: { id: true, title: true, creator: { select: { userId: true, handle: true } } } });
    if (!s) throw missing;
    return { type, id: s.id, label: `${s.title} (@${s.creator.handle})`, ownerId: s.creator.userId };
  }
  const a = await findAccount(prisma, key);
  if (!a) throw missing;
  return { type, id: a.id, label: a.label, ownerId: a.id };
}

/** Hides every photo of these collections (not hidden yet) and returns their ids. */
async function hideAllPhotos(tx: Tx, adminId: string, seriesIds: string[], note: string) {
  const photos = await tx.photo.findMany({ where: { seriesId: { in: seriesIds }, hiddenAt: null }, select: { id: true, number: true, title: true, series: { select: { title: true } } }, orderBy: { id: "asc" } });
  if (photos.length === 0) return [];
  await tx.photo.updateMany({ where: { id: { in: photos.map((p) => p.id) } }, data: { hiddenAt: new Date() } });
  for (const p of photos) await log(tx, adminId, "HIDE_PHOTO", "photo", p.id, photoLabel(p), note);
  return photos.map((p) => p.id);
}

/** A collection taken down: suspended (when published), marked, all its photos hidden. */
async function takeDownSeries(tx: Tx, adminId: string, seriesId: string, effects: Effects, note: string) {
  const s = await tx.series.findUniqueOrThrow({ where: { id: seriesId }, select: { status: true } });
  if (s.status !== "DRAFT") {
    const done = await suspendSeriesTx(tx, adminId, seriesId, note);
    if (done && !effects.series.some((x) => x.id === done.id)) effects.series.push(done);
  }
  await tx.series.update({ where: { id: seriesId }, data: { takenDownAt: new Date() } });
  effects.photos.push(...(await hideAllPhotos(tx, adminId, [seriesId], note)));
}

/**
 * Emergency takedown: hides the content everywhere in one transaction, places the holds that keep its evidence, writes the
 * journal and records the takedown. Holds: the content itself, the connection logs of the person concerned, and their whole
 * account for CSAM. The statement of reasons goes out at once unless the authority requires confidentiality (then the reason
 * and a date or a condition are required, and `sendDeferredStatement` sends it later).
 */
export async function emergencyTakedown(adminId: string, input: TakedownInput) {
  if (!TAKEDOWN_TARGETS.includes(input.targetType)) throw new AppError("INVALID_INPUT", "Pick what to take down.");
  if (!TAKEDOWN_GROUNDS.includes(input.ground)) throw new AppError("INVALID_INPUT", "Pick the ground of the takedown.");
  const facts = need(input.facts, 1000, "Describe the facts: they make the statement of reasons sent to the person concerned.");
  const note = clean(input.note, 300);
  const confidential = input.confidential === true;
  const confidentialReason = confidential ? need(input.confidentialReason, MAX_REASON, "Say which authority requires confidentiality, and why.") : null;
  const notifyAfter = confidential && input.notifyAfter ? new Date(input.notifyAfter) : null;
  if (notifyAfter && Number.isNaN(notifyAfter.getTime())) throw new AppError("INVALID_INPUT", "Invalid date.");
  const notifyCondition = confidential ? clean(input.notifyCondition, MAX_REASON) : null;
  if (confidential && !notifyAfter && !notifyCondition) throw new AppError("INVALID_INPUT", "Give a date or a condition for sending the statement of reasons later.");
  if (input.ground === "AUTHORITY_ORDER" && !input.requisitionId) throw new AppError("INVALID_INPUT", "Link the order in the register of requisitions first.");

  const target = await resolveTakedownTarget(input.targetType, input.ref);
  const requisition = input.requisitionId ? await prisma.requisition.findUnique({ where: { id: input.requisitionId }, select: { id: true, reference: true, authority: true } }) : null;
  if (input.requisitionId && !requisition) throw new AppError("NOT_FOUND");
  const journal = [input.ground === "CSAM" ? "CSAM" : `Order ${requisition!.authority} ${requisition!.reference}`, note].filter(Boolean).join(" · ");

  const { id, pending } = await prisma.$transaction(async (tx) => {
    if (await tx.takedown.findFirst({ where: { targetType: target.type, targetId: target.id, liftedAt: null }, select: { id: true } })) {
      throw new AppError("INVALID_INPUT", "This content is already under an emergency takedown.");
    }
    const effects = noEffects();
    if (target.type === "PHOTO") {
      const hidden = await tx.photo.updateMany({ where: { id: target.id, hiddenAt: null }, data: { hiddenAt: new Date() } });
      if (hidden.count > 0) {
        effects.photos.push(target.id);
        await log(tx, adminId, "HIDE_PHOTO", "photo", target.id, target.label, journal);
      }
    } else if (target.type === "SERIES") {
      await takeDownSeries(tx, adminId, target.id, effects, journal);
    } else {
      addBan(effects, await banUserTx(tx, adminId, target.id, journal));
      await tx.user.update({ where: { id: target.id }, data: { takenDownAt: new Date() } });
      const series = await tx.series.findMany({ where: { creator: { userId: target.id } }, select: { id: true }, orderBy: { id: "asc" } });
      for (const s of series) await takeDownSeries(tx, adminId, s.id, effects, journal);
    }
    const t = await tx.takedown.create({
      data: {
        targetType: target.type, targetId: target.id, targetLabel: target.label, ground: input.ground, requisitionId: requisition?.id ?? null, facts,
        effects, userId: target.ownerId, confidential, confidentialReason, notifyAfter, notifyCondition, createdById: adminId,
      },
    });
    await log(tx, adminId, "EMERGENCY_TAKEDOWN", "takedown", t.id, target.label, journal);

    const reason = input.ground === "CSAM" ? "Emergency takedown: child sexual abuse material" : `Emergency takedown: order ${requisition!.reference}`;
    const holds: HoldInput[] = [
      { entityType: target.type, ref: target.id, reason },
      ...(target.type !== "USER" ? [{ entityType: "CONNECTION_LOGS" as const, ref: target.ownerId, reason }] : []),
      ...(target.type !== "USER" && input.ground === "CSAM" ? [{ entityType: "USER" as const, ref: target.ownerId, reason }] : []),
    ];
    for (const h of holds) await placeHoldTx(tx, adminId, { ...h, requisitionId: requisition?.id ?? null, takedownId: t.id });

    if (confidential) return { id: t.id, pending: null };
    const pending = await takedownStatementTx(tx, adminId, t.id);
    return { id: t.id, pending };
  });
  await sendStatements([pending]);
  return { id, statementSent: pending !== null };
}

/** Records the statement of reasons of a takedown (inside the transaction; `sendStatements` e-mails it once committed). */
async function takedownStatementTx(tx: Tx, adminId: string, takedownId: string) {
  const t = await tx.takedown.findUniqueOrThrow({ where: { id: takedownId } });
  if (!t.userId) return null;
  const user = await tx.user.findUnique({ where: { id: t.userId }, select: { locale: true } });
  const tr = translator(asLocale(user?.locale ?? "en"));
  const decision: StatementInput["decision"] = t.targetType === "USER" ? "ACCOUNT_SUSPENDED" : "REMOVED";
  const targetType = t.targetType.toLowerCase() as StatementInput["targetType"];
  const pending = await createStatementTx(tx, adminId, {
    userId: t.userId, decision, targetType, targetId: t.targetId, targetLabel: t.targetLabel, ground: "ILLEGAL",
    clause: tr(t.ground === "CSAM" ? CSAM_CLAUSE : ORDER_CLAUSE), facts: t.facts, effects: { ...noEffects(), ...(t.effects as Partial<Effects>) },
  });
  if (pending) await tx.takedown.update({ where: { id: takedownId }, data: { statementId: pending.id } });
  return pending;
}

/** Sends the statement of reasons that confidentiality held back, once the moderator judges it may go. */
export async function sendDeferredStatement(adminId: string, takedownId: string) {
  const pending = await prisma.$transaction(async (tx) => {
    const t = await tx.takedown.findUnique({ where: { id: takedownId } });
    if (!t) throw new AppError("NOT_FOUND");
    if (t.statementId) throw new AppError("INVALID_INPUT", "The statement of reasons was already sent.");
    const p = await takedownStatementTx(tx, adminId, takedownId);
    if (!p) throw new AppError("INVALID_INPUT", "The account concerned no longer exists: there is nobody to notify.");
    return p;
  });
  await sendStatements([pending]);
}

/**
 * Lifts a takedown: the collection / account is no longer marked as taken down. Nothing is shown again by itself: the
 * moderators restore the photos, collections and account with the usual tools, after review. The holds stay until lifted.
 */
export async function liftTakedown(adminId: string, takedownId: string, rawNote: string) {
  const note = need(rawNote, 300, "Say why the takedown is lifted.");
  await prisma.$transaction(async (tx) => {
    const t = await tx.takedown.findUnique({ where: { id: takedownId } });
    if (!t) throw new AppError("NOT_FOUND");
    const lifted = await tx.takedown.updateMany({ where: { id: takedownId, liftedAt: null }, data: { liftedAt: new Date(), liftedById: adminId, liftNote: note } });
    if (lifted.count === 0) throw new AppError("NOT_FOUND", "This takedown was already lifted.");
    const stillUser = (userId: string) => tx.takedown.count({ where: { targetType: "USER", targetId: userId, liftedAt: null } });
    const stillSeries = (seriesId: string) => tx.takedown.count({ where: { targetType: "SERIES", targetId: seriesId, liftedAt: null } });
    if (t.targetType === "USER" && (await stillUser(t.targetId)) === 0) {
      await tx.user.update({ where: { id: t.targetId }, data: { takenDownAt: null } });
      for (const s of await tx.series.findMany({ where: { creator: { userId: t.targetId }, takenDownAt: { not: null } }, select: { id: true } })) {
        if ((await stillSeries(s.id)) === 0) await tx.series.update({ where: { id: s.id }, data: { takenDownAt: null } });
      }
    }
    if (t.targetType === "SERIES" && (await stillSeries(t.targetId)) === 0) {
      const s = await tx.series.findUnique({ where: { id: t.targetId }, select: { creator: { select: { user: { select: { takenDownAt: true } } } } } });
      if (s && !s.creator.user.takenDownAt) await tx.series.update({ where: { id: t.targetId }, data: { takenDownAt: null } });
    }
    await log(tx, adminId, "LIFT_TAKEDOWN", "takedown", takedownId, t.targetLabel, note);
  });
}

export async function listTakedowns() {
  const rows = await prisma.takedown.findMany({ orderBy: [{ liftedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }], take: 100, include: { requisition: { select: { reference: true, authority: true } } } });
  const now = Date.now();
  return rows.map((t) => ({
    id: t.id, targetType: t.targetType, targetId: t.targetId, targetLabel: t.targetLabel, ground: t.ground, facts: t.facts,
    requisition: t.requisition ? `${t.requisition.authority} · ${t.requisition.reference}` : null, active: t.liftedAt === null,
    statementSent: t.statementId !== null, confidential: t.confidential, confidentialReason: t.confidentialReason,
    notifyAfter: t.notifyAfter?.toISOString() ?? null, notifyCondition: t.notifyCondition,
    /** Confidential, not sent yet, and its date has come: to review. */
    statementDue: t.confidential && !t.statementId && !!t.notifyAfter && t.notifyAfter.getTime() <= now,
    createdAt: t.createdAt.toISOString(), liftedAt: t.liftedAt?.toISOString() ?? null, liftNote: t.liftNote,
  }));
}

/* ---------- Register of requisitions ---------- */

export type RequisitionInput = {
  authority: string; reference: string; receivedAt: string; subject: string; dataConcerned: string; accounts?: string[]; conversations?: string[]; requested?: string[];
  deadline?: string | null; confidential?: boolean; responseText?: string | null; respondedAt?: string | null; status?: RequisitionStatus;
};

const date = (raw: string | null | undefined, required: boolean) => {
  if (!raw) {
    if (required) throw new AppError("INVALID_INPUT", "Give the date it was received.");
    return null;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new AppError("INVALID_INPUT", "Invalid date.");
  return d;
};

/** Resolves the accounts named by the authority (ids, usernames, addresses or handles); an unknown one is refused. */
async function accountIds(tx: Tx, refs: string[] = []) {
  const list = [...new Set(refs.map((r) => r.trim()).filter(Boolean))];
  if (list.length > MAX_ACCOUNTS) throw new AppError("INVALID_INPUT", "At most {max} accounts.", { max: MAX_ACCOUNTS });
  const out: Account[] = [];
  for (const ref of list) {
    const a = await findAccount(tx, ref);
    if (!a) throw new AppError("NOT_FOUND", "Unknown account: {ref}", { ref });
    if (!out.some((x) => x.id === a.id)) out.push(a);
  }
  return out;
}

/** The conversations named by the authority (ids); an unknown one is refused. */
async function conversationIds(tx: Tx, refs: string[] = []) {
  const list = [...new Set(refs.map((r) => r.trim()).filter(Boolean))];
  if (list.length > MAX_CONVERSATIONS) throw new AppError("INVALID_INPUT", "At most {max} conversations.", { max: MAX_CONVERSATIONS });
  const found = await tx.conversation.findMany({ where: { id: { in: list } }, select: { id: true } });
  const missing = list.find((id) => !found.some((c) => c.id === id));
  if (missing) throw new AppError("NOT_FOUND", "Unknown conversation: {ref}", { ref: missing });
  return list;
}

function fields(input: RequisitionInput) {
  return {
    authority: need(input.authority, MAX_SHORT, "Name the authority."),
    reference: need(input.reference, MAX_SHORT, "Give the authority's reference."),
    receivedAt: date(input.receivedAt, true)!,
    subject: need(input.subject, MAX_TEXT, "Describe what the requisition is about."),
    dataConcerned: clean(input.dataConcerned, MAX_TEXT) ?? "",
    requested: [...new Set((input.requested ?? []).filter((r): r is RequestedData => (REQUESTED_DATA as readonly string[]).includes(r)))],
    deadline: date(input.deadline, false),
    confidential: input.confidential === true,
    responseText: clean(input.responseText, MAX_TEXT),
    respondedAt: date(input.respondedAt, false),
    status: input.status && REQUISITION_STATUSES.includes(input.status) ? input.status : undefined,
  };
}

/**
 * Records a requisition. The accounts it names are put under a legal hold right away (their data stays, whatever its
 * retention period or an erasure request), until the hold is lifted by hand.
 */
export async function createRequisition(adminId: string, input: RequisitionInput) {
  const f = fields(input);
  const r = await prisma.$transaction(async (tx) => {
    const accounts = await accountIds(tx, input.accounts);
    const conversations = await conversationIds(tx, input.conversations);
    const r = await tx.requisition.create({ data: { ...f, status: f.status ?? "RECEIVED", userIds: accounts.map((a) => a.id), conversationIds: conversations, createdById: adminId } });
    await log(tx, adminId, "RECORD_REQUISITION", "requisition", r.id, `${f.authority} · ${f.reference}`, null);
    for (const a of accounts) await placeHoldTx(tx, adminId, { entityType: "USER", ref: a.id, reason: `Requisition ${f.reference}`, requisitionId: r.id });
    for (const c of conversations) await placeHoldTx(tx, adminId, { entityType: "CONVERSATION", ref: c, reason: `Requisition ${f.reference}`, requisitionId: r.id });
    return r;
  });
  return { id: r.id };
}

/** Updates a requisition (answer, status…). Newly named accounts get a hold; accounts removed keep theirs until lifted. */
export async function updateRequisition(adminId: string, id: string, input: RequisitionInput) {
  const f = fields(input);
  await prisma.$transaction(async (tx) => {
    const before = await tx.requisition.findUnique({ where: { id } });
    if (!before) throw new AppError("NOT_FOUND");
    const accounts = await accountIds(tx, input.accounts);
    const conversations = await conversationIds(tx, input.conversations);
    await tx.requisition.update({ where: { id }, data: { ...f, status: f.status ?? before.status, userIds: accounts.map((a) => a.id), conversationIds: conversations } });
    for (const a of accounts.filter((a) => !before.userIds.includes(a.id))) {
      await placeHoldTx(tx, adminId, { entityType: "USER", ref: a.id, reason: `Requisition ${f.reference}`, requisitionId: id });
    }
    for (const c of conversations.filter((c) => !before.conversationIds.includes(c))) {
      await placeHoldTx(tx, adminId, { entityType: "CONVERSATION", ref: c, reason: `Requisition ${f.reference}`, requisitionId: id });
    }
    await log(tx, adminId, "UPDATE_REQUISITION", "requisition", id, `${f.authority} · ${f.reference}`, f.status ?? before.status);
  });
}

/** The register (latest first): what identifies each requisition and where it stands; the detail is `getRequisition`. Journaled. */
export async function listRequisitions(adminId: string) {
  await log(prisma, adminId, "VIEW_REQUISITION", "requisition", "register", "Register of requisitions", null);
  const rows = await prisma.requisition.findMany({ orderBy: { receivedAt: "desc" }, take: 200, include: { _count: { select: { attachments: true, exports: true } } } });
  const now = Date.now();
  return rows.map((r) => ({
    id: r.id, authority: r.authority, reference: r.reference, receivedAt: r.receivedAt.toISOString(), deadline: r.deadline?.toISOString() ?? null,
    status: r.status, confidential: r.confidential, attachments: r._count.attachments, exports: r._count.exports,
    overdue: !!r.deadline && r.deadline.getTime() < now && (r.status === "RECEIVED" || r.status === "IN_PROGRESS"),
  }));
}

/** One requisition with its accounts, files, exports, holds and takedowns. Every view is journaled. */
export async function getRequisition(adminId: string, id: string) {
  const r = await prisma.requisition.findUnique({
    where: { id },
    include: {
      attachments: { orderBy: { createdAt: "asc" } }, exports: { orderBy: { createdAt: "desc" } },
      holds: { orderBy: { startedAt: "desc" } }, takedowns: { orderBy: { createdAt: "desc" }, select: { id: true, targetLabel: true, ground: true, liftedAt: true } },
    },
  });
  if (!r) throw new AppError("NOT_FOUND");
  await log(prisma, adminId, "VIEW_REQUISITION", "requisition", id, `${r.authority} · ${r.reference}`, null);
  const users = await prisma.user.findMany({ where: { id: { in: r.userIds } }, select: { id: true, username: true, email: true } });
  const names = await usernames([...r.exports.map((e) => e.createdById), ...r.attachments.map((a) => a.createdById)]);
  return {
    id: r.id, authority: r.authority, reference: r.reference, receivedAt: r.receivedAt.toISOString(), subject: r.subject, dataConcerned: r.dataConcerned,
    requested: r.requested, conversations: r.conversationIds, deadline: r.deadline?.toISOString() ?? null, confidential: r.confidential, responseText: r.responseText,
    respondedAt: r.respondedAt?.toISOString() ?? null, status: r.status, createdAt: r.createdAt.toISOString(),
    accounts: r.userIds.map((uid) => {
      const u = users.find((x) => x.id === uid);
      return { id: uid, username: u?.username ?? null, email: u?.email ?? null };
    }),
    attachments: r.attachments.map((a) => ({ id: a.id, name: a.name, size: a.size, sha256: a.sha256, createdAt: a.createdAt.toISOString(), by: a.createdById ? (names.get(a.createdById) ?? null) : null })),
    exports: r.exports.map((e) => ({ id: e.id, fileName: e.fileName, sha256: e.sha256, size: e.size, createdAt: e.createdAt.toISOString(), by: e.createdById ? (names.get(e.createdById) ?? null) : null })),
    holds: r.holds.map((h) => ({ id: h.id, entityType: h.entityType, label: h.label, active: h.endedAt === null, startedAt: h.startedAt.toISOString() })),
    takedowns: r.takedowns.map((t) => ({ id: t.id, targetLabel: t.targetLabel, ground: t.ground, active: t.liftedAt === null })),
  };
}

async function usernames(ids: (string | null)[]) {
  const set = [...new Set(ids.filter((i): i is string => !!i))];
  const users = set.length ? await prisma.user.findMany({ where: { id: { in: set } }, select: { id: true, username: true } }) : [];
  return new Map(users.map((u) => [u.id, u.username]));
}

/** Attaches a file (PDF, JPEG or PNG, 20 MB at most, stored as received, privately). */
export async function addRequisitionFile(adminId: string, requisitionId: string, file: { name: string; data: Buffer }) {
  const r = await prisma.requisition.findUnique({ where: { id: requisitionId }, select: { authority: true, reference: true, _count: { select: { attachments: true } } } });
  if (!r) throw new AppError("NOT_FOUND");
  if (r._count.attachments >= MAX_FILES_PER_REQUISITION) throw new AppError("INVALID_INPUT", "At most {max} files.", { max: MAX_FILES_PER_REQUISITION });
  const name = (clean(file.name, 200) ?? "file").replace(/[\\/]/g, "_");
  const saved = await saveLegalFile(file.data);
  try {
    const a = await prisma.$transaction(async (tx) => {
      const a = await tx.requisitionAttachment.create({ data: { requisitionId, name, storageKey: saved.key, size: saved.size, sha256: createHash("sha256").update(file.data).digest("hex"), createdById: adminId } });
      await log(tx, adminId, "UPDATE_REQUISITION", "requisition", requisitionId, `${r.authority} · ${r.reference}`, `File added: ${name}`);
      return a;
    });
    return { id: a.id };
  } catch (e) {
    await deleteLegalFile(saved.key);
    throw e;
  }
}

/** A file of the register, for download. Every download is journaled. */
export async function requisitionFile(adminId: string, fileId: string) {
  const a = await prisma.requisitionAttachment.findUnique({ where: { id: fileId }, include: { requisition: { select: { id: true, authority: true, reference: true } } } });
  if (!a) throw new AppError("NOT_FOUND");
  const data = await readLegalFile(a.storageKey);
  await log(prisma, adminId, "VIEW_REQUISITION_FILE", "requisition", a.requisition.id, `${a.requisition.authority} · ${a.requisition.reference}`, a.name);
  return { name: a.name, key: a.storageKey, data };
}

/* ---------- Data package for an authority ---------- */

export const EXPORT_FORMAT = "onlycase-requisition-export/1";

/** What the package holds about one account. Identity always; the rest as the requisition requests it. */
async function accountData(userId: string, requested: readonly string[], namedConversations: readonly string[]) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, email: true, username: true, role: true, createdAt: true, emailVerifiedAt: true, bannedAt: true, banReason: true, deletedAt: true, erasureDeferredAt: true, takenDownAt: true,
      creator: { select: { id: true, handle: true, displayName: true, kycVerifiedAt: true, kycSessions: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true, provider: true, updatedAt: true } } } },
    },
  });
  if (!u) return { id: userId, missing: true };
  const kyc = u.creator?.kycSessions[0];
  const out: Record<string, unknown> = {
    identity: {
      id: u.id, email: u.email, username: u.username, role: u.role, createdAt: u.createdAt, emailVerifiedAt: u.emailVerifiedAt, bannedAt: u.bannedAt, banReason: u.banReason,
      deletedAt: u.deletedAt, erasureDeferredAt: u.erasureDeferredAt, takenDownAt: u.takenDownAt,
      // KYC: the status only, never the documents (they stay at the provider).
      creator: u.creator ? { handle: u.creator.handle, displayName: u.creator.displayName, kycVerifiedAt: u.creator.kycVerifiedAt, kycStatus: kyc?.status ?? null, kycProvider: kyc?.provider ?? null, kycUpdatedAt: kyc?.updatedAt ?? null } : null,
    },
  };
  if (requested.includes("connectionLogs")) {
    out.connectionLogs = await prisma.connectionLog.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { createdAt: true, ip: true, userAgent: true, method: true, success: true, reason: true } });
  }
  if (requested.includes("purchases")) {
    out.purchases = await prisma.purchase.findMany({
      where: { userId }, orderBy: { createdAt: "asc" },
      select: { id: true, createdAt: true, paidAt: true, status: true, kind: true, amountCents: true, currency: true, quantity: true, provider: true, providerRef: true, case: { select: { slug: true } }, invoice: { select: { number: true } } },
    });
  }
  if (requested.includes("openings")) {
    out.openings = (await prisma.opening.findMany({
      where: { userId }, orderBy: { createdAt: "asc" },
      select: { id: true, createdAt: true, purchaseId: true, rarity: true, case: { select: { slug: true } }, photo: { select: { id: true, number: true, title: true, series: { select: { slug: true } } } } },
    })).map((o) => ({ id: o.id, createdAt: o.createdAt, purchaseId: o.purchaseId, case: o.case.slug, rarity: o.rarity, photo: { id: o.photo.id, number: o.photo.number, title: o.photo.title, series: o.photo.series.slug } }));
  }
  // Minimisation: only the conversations the requisition names, unless every message was explicitly requested.
  const all = requested.includes("allMessages");
  if (all || (requested.includes("messages") && namedConversations.length > 0)) {
    const convs = await prisma.conversation.findMany({
      where: { OR: [{ userId }, { creator: { userId } }], ...(all ? {} : { id: { in: [...namedConversations] } }) }, orderBy: { createdAt: "asc" },
      select: { id: true, createdAt: true, user: { select: { id: true, username: true } }, creator: { select: { handle: true, userId: true } }, messages: { orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true, senderId: true, body: true } } },
    });
    out.conversations = convs.map((c) => ({
      id: c.id, createdAt: c.createdAt, member: { id: c.user.id, username: c.user.username }, creator: { userId: c.creator.userId, handle: c.creator.handle },
      messages: c.messages.map((m) => ({ id: m.id, at: m.createdAt, senderId: m.senderId, body: m.body })),
    }));
  }
  if (requested.includes("moderation")) {
    const content = u.creator ? await prisma.series.findMany({ where: { creatorId: u.creator.id }, select: { id: true, photos: { select: { id: true } } } }) : [];
    const ids = [userId, ...content.map((s) => s.id), ...content.flatMap((s) => s.photos.map((p) => p.id))];
    out.moderation = {
      journal: await prisma.moderationLog.findMany({ where: { targetId: { in: ids } }, orderBy: { createdAt: "asc" }, select: { createdAt: true, action: true, targetType: true, targetId: true, targetLabel: true, note: true } }),
      statements: await prisma.statement.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true, decision: true, targetType: true, targetId: true, targetLabel: true, ground: true, clause: true, facts: true } }),
      messageReports: await prisma.messageReport.findMany({ where: { reportedUserId: userId }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true, reason: true, status: true, bodySnapshot: true, conversationId: true } }),
      notices: await prisma.notice.findMany({ where: { targetId: { in: ids } }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true, targetType: true, targetId: true, targetLabel: true, reason: true, status: true, decision: true } }),
    };
  }
  return out;
}

/**
 * Builds the package for an authority: one JSON file with the requisition's reference, the identity of each account it names
 * and the data it requests, the takedowns linked to it. Its SHA-256 and the time are recorded in the register, and the export
 * is journaled. Returns the exact bytes to hand over.
 */
export async function exportRequisition(adminId: string, requisitionId: string) {
  const r = await prisma.requisition.findUnique({ where: { id: requisitionId }, include: { takedowns: { orderBy: { createdAt: "asc" } } } });
  if (!r) throw new AppError("NOT_FOUND");
  if (r.userIds.length === 0 && r.takedowns.length === 0) throw new AppError("INVALID_INPUT", "Name the accounts concerned first: the package would be empty.");
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { username: true } });
  const now = new Date();
  const pkg = {
    format: EXPORT_FORMAT,
    generatedAt: now.toISOString(),
    generatedBy: admin?.username ?? null,
    controller: "OnlyCase",
    requisition: {
      id: r.id, authority: r.authority, reference: r.reference, receivedAt: r.receivedAt, subject: r.subject, dataConcerned: r.dataConcerned, requested: ["identity", ...r.requested],
      // Which messages the package holds: every conversation of the accounts, only those named, or none.
      messages: r.requested.includes("allMessages") ? { scope: "all" } : r.requested.includes("messages") ? { scope: "named", conversations: r.conversationIds } : { scope: "none" },
    },
    accounts: [] as unknown[],
    takedowns: r.takedowns.map((t) => ({ id: t.id, at: t.createdAt, targetType: t.targetType, targetId: t.targetId, targetLabel: t.targetLabel, ground: t.ground, facts: t.facts })),
  };
  for (const id of r.userIds) pkg.accounts.push(await accountData(id, r.requested, r.conversationIds));
  const body = `${JSON.stringify(pkg, null, 2)}\n`;
  const bytes = Buffer.from(body, "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const fileName = `requisition-${r.reference.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60)}-${stamp}.json`;
  await prisma.$transaction(async (tx) => {
    await tx.requisitionExport.create({ data: { requisitionId, fileName, sha256, size: bytes.length, createdById: adminId, createdAt: now } });
    await log(tx, adminId, "EXPORT_REQUISITION", "requisition", requisitionId, `${r.authority} · ${r.reference}`, `sha256 ${sha256}`);
  });
  return { fileName, sha256, bytes };
}

/** Counts for the admin overview: active takedowns and holds, open requisitions (and how many are past their deadline). */
export async function legalCounts() {
  const now = new Date();
  const [takedowns, holds, open, overdue, statementsDue] = await Promise.all([
    prisma.takedown.count({ where: { liftedAt: null } }),
    prisma.legalHold.count({ where: { endedAt: null } }),
    prisma.requisition.count({ where: { status: { in: ["RECEIVED", "IN_PROGRESS"] } } }),
    prisma.requisition.count({ where: { status: { in: ["RECEIVED", "IN_PROGRESS"] }, deadline: { lt: now } } }),
    prisma.takedown.count({ where: { confidential: true, statementId: null, notifyAfter: { lte: now } } }),
  ]);
  return { takedowns, holds, openRequisitions: open, overdueRequisitions: overdue, statementsDue };
}

export type { Prisma };
