import type { ModerationActionType, ReportReason } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";
import { caseCoverUrl, mediaUrls, seriesCoverUrl } from "./media-url";
import { rateLimit } from "./ratelimit";
import { notifyReview } from "./review-alerts";
import { addBan, CONTENT_CLAUSE, noEffects, reportStatementTx, sendStatements } from "./dsa";
import { isPhotoHeld, underTakedown } from "./legal-hold";
import { deleteImage } from "./storage";
import { closeOpenTrades } from "./trades";

export const REPORT_REASONS = ["MINOR", "NON_CONSENSUAL", "COPYRIGHT", "ILLEGAL", "OTHER"] as const satisfies readonly ReportReason[];
export const MAX_REPORT_DETAILS = 500;
export const MAX_NOTE = 300;
/** A single report for these reasons hides the photo right away, pending review; other reasons need several members. */
const URGENT: ReadonlySet<ReportReason> = new Set(["MINOR", "NON_CONSENSUAL", "ILLEGAL"]);
export const AUTO_HIDE_THRESHOLD = 3;
/** Content under an emergency takedown (src/server/legal.ts) is only shown again once the takedown is lifted. */
const TAKEN_DOWN = new AppError("INVALID_INPUT", "Under an emergency takedown: lift it first (Authorities section).");

const note = (raw?: string | null) => {
  const n = raw?.trim().slice(0, MAX_NOTE);
  return n || null;
};

export async function log(tx: Pick<Tx, "moderationLog">, adminId: string | null, action: ModerationActionType, targetType: "photo" | "series" | "user" | "conversation" | "flag" | "access" | "broadcast" | "release" | "notice" | "complaint" | "requisition" | "hold" | "takedown", targetId: string, targetLabel: string, n?: string | null) {
  await tx.moderationLog.create({ data: { adminId, action, targetType, targetId, targetLabel, note: note(n) } });
}

/* ---------- Reporting (any member) ---------- */

/** A member reports a photo they own. Hides it automatically when the report is serious or when enough members agree. */
export async function reportPhoto(userId: string, photoId: string, input: { reason: ReportReason; details?: string | null }) {
  if (!REPORT_REASONS.includes(input.reason)) throw new AppError("INVALID_INPUT", "Pick a reason.");
  const details = input.details?.trim().slice(0, MAX_REPORT_DETAILS) || null;
  if (input.reason === "OTHER" && !details) throw new AppError("INVALID_INPUT", "Tell us what is wrong with this photo.");
  // Only someone who can see the photo can report it (same answer as "does not exist" otherwise).
  const photo = await prisma.photo.findFirst({
    where: { id: photoId, inventory: { some: { userId } }, series: { creator: { userId: { not: userId } } } },
    select: { id: true, number: true, title: true, hiddenAt: true, series: { select: { title: true } } },
  });
  if (!photo) throw new AppError("NOT_FOUND");
  await rateLimit(`report:${userId}`, 10, 3_600_000);

  try {
    await prisma.report.create({ data: { reporterId: userId, photoId, reason: input.reason, details } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError("ALREADY_REPORTED", "You already reported this photo.");
    throw e;
  }

  const result = await hideIfWarranted(photo, input.reason);
  const reporter = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
  const urgent = URGENT.has(input.reason);
  void notifyReview({
    kind: "PHOTO_REPORTED",
    section: "reports",
    subject: (t) => (urgent ? t("Urgent photo report: {photo}", { photo: photo.title }) : t("Photo reported: {photo}", { photo: photo.title })),
    lines: (t) => [
      t("@{user} reported photo #{number} \"{photo}\" ({series}).", { user: reporter?.username ?? "?", number: photo.number, photo: photo.title, series: photo.series.title }),
      t("Reason: {reason}", { reason: t(PHOTO_REASON_LABEL[input.reason]) }),
      details ? `« ${details} »` : null,
      result.hidden ? t("The photo is hidden until you review it.") : null,
    ],
  });
  return result;
}

const PHOTO_REASON_LABEL: Record<ReportReason, string> = {
  MINOR: "A person who looks under 18", NON_CONSENSUAL: "Shared without the person's consent", ILLEGAL: "Illegal content",
  COPYRIGHT: "Stolen or copyrighted image", OTHER: "Something else",
};

/** Hides the photo when the report is serious or when enough members agree. */
async function hideIfWarranted(photo: { id: string; number: number; title: string; hiddenAt: Date | null; series: { title: string } }, reason: ReportReason) {
  if (photo.hiddenAt) return { hidden: true };
  const open = await prisma.report.count({ where: { photoId: photo.id, status: "OPEN" } });
  if (!URGENT.has(reason) && open < AUTO_HIDE_THRESHOLD) return { hidden: false };
  const hidden = await prisma.photo.updateMany({ where: { id: photo.id, hiddenAt: null }, data: { hiddenAt: new Date() } });
  if (hidden.count > 0) await log(prisma, null, "HIDE_PHOTO", "photo", photo.id, `#${photo.number} ${photo.title} (${photo.series.title})`, URGENT.has(reason) ? "Automatic: serious report" : `Automatic: ${open} reports`);
  return { hidden: true };
}

/** A member reports a whole collection: anyone who can see it, owner or not. Never takes it down by itself, a moderator decides. */
export async function reportSeries(userId: string, slug: string, input: { reason: ReportReason; details?: string | null }) {
  if (!REPORT_REASONS.includes(input.reason)) throw new AppError("INVALID_INPUT", "Pick a reason.");
  const details = input.details?.trim().slice(0, MAX_REPORT_DETAILS) || null;
  if (input.reason === "OTHER" && !details) throw new AppError("INVALID_INPUT", "Tell us what is wrong with this collection.");
  // Only collections on public view can be reported (same answer as "does not exist" otherwise).
  const series = await prisma.series.findFirst({
    where: { slug, status: { in: ["LIVE", "ARCHIVED"] } },
    select: { id: true, title: true, creator: { select: { userId: true, handle: true } } },
  });
  if (!series) throw new AppError("NOT_FOUND");
  if (series.creator.userId === userId) throw new AppError("INVALID_INPUT", "You cannot report your own collection.");
  await rateLimit(`report:${userId}`, 10, 3_600_000);

  try {
    await prisma.seriesReport.create({ data: { reporterId: userId, seriesId: series.id, reason: input.reason, details } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError("ALREADY_REPORTED", "You already reported this collection.");
    throw e;
  }

  const reporter = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
  const urgent = URGENT.has(input.reason);
  void notifyReview({
    kind: "SERIES_REPORTED",
    section: "collections",
    subject: (t) => (urgent ? t("Urgent collection report: {series}", { series: series.title }) : t("Collection reported: {series}", { series: series.title })),
    lines: (t) => [
      t("@{user} reported the collection \"{series}\" by @{handle}.", { user: reporter?.username ?? "?", series: series.title, handle: series.creator.handle }),
      t("Reason: {reason}", { reason: t(PHOTO_REASON_LABEL[input.reason]) }),
      details ? `« ${details} »` : null,
    ],
  });
  return { ok: true };
}

/* ---------- Queue ---------- */

export type ReportQueueItem = Awaited<ReturnType<typeof listReportQueue>>[number];

/** One entry per reported photo, with all its reports. `open` = awaiting review, `done` = already handled (latest first). */
/** `viewerId`: the moderator the photo URLs are signed for. */
export async function listReportQueue(view: "open" | "done", viewerId: string) {
  const urls = await mediaUrls(viewerId);
  const photos = await prisma.photo.findMany({
    where: view === "open" ? { reports: { some: { status: "OPEN" } } } : { reports: { some: {} }, NOT: { reports: { some: { status: "OPEN" } } } },
    take: 100,
    orderBy: view === "open" ? { createdAt: "asc" } : { createdAt: "desc" },
    include: {
      reports: { orderBy: { createdAt: "asc" }, include: { reporter: { select: { username: true } } } },
      series: { select: { id: true, slug: true, title: true, status: true, creator: { select: { handle: true, displayName: true, user: { select: { id: true, username: true, bannedAt: true } } } } } },
    },
  });
  const items = photos.map((p) => {
    const reports = p.reports.filter((r) => (view === "open" ? r.status === "OPEN" : true));
    return {
      photo: { id: p.id, number: p.number, title: p.title, hidden: p.hiddenAt !== null, imageUrl: urls.photo(p.id) },
      series: { id: p.series.id, slug: p.series.slug, title: p.series.title, status: p.series.status },
      creator: { handle: p.series.creator.handle, displayName: p.series.creator.displayName, userId: p.series.creator.user.id, banned: p.series.creator.user.bannedAt !== null },
      urgent: reports.some((r) => URGENT.has(r.reason)),
      lastReportAt: reports.at(-1)?.createdAt.toISOString() ?? "",
      reports: reports.map((r) => ({ id: r.id, reason: r.reason, details: r.details, status: r.status, reporter: r.reporter.username, createdAt: r.createdAt.toISOString() })),
    };
  });
  // Most serious first, then oldest first.
  if (view === "open") items.sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.lastReportAt.localeCompare(b.lastReportAt));
  return items;
}

export type SeriesReportQueueItem = Awaited<ReturnType<typeof listSeriesReportQueue>>[number];

/** One entry per reported collection, with all its reports. Same views and order as the photo queue. */
export async function listSeriesReportQueue(view: "open" | "done") {
  const rows = await prisma.series.findMany({
    where: view === "open" ? { reports: { some: { status: "OPEN" } } } : { reports: { some: {} }, NOT: { reports: { some: { status: "OPEN" } } } },
    take: 100,
    orderBy: view === "open" ? { createdAt: "asc" } : { createdAt: "desc" },
    select: {
      id: true, slug: true, title: true, status: true,
      reports: { orderBy: { createdAt: "asc" }, include: { reporter: { select: { username: true } } } },
      creator: { select: { handle: true, displayName: true, user: { select: { id: true, bannedAt: true } } } },
      _count: { select: { photos: true } },
    },
  });
  const items = rows.map((s) => {
    const reports = s.reports.filter((r) => (view === "open" ? r.status === "OPEN" : true));
    return {
      series: { id: s.id, slug: s.slug, title: s.title, status: s.status, photoCount: s._count.photos, coverUrl: seriesCoverUrl(s.slug) },
      creator: { handle: s.creator.handle, displayName: s.creator.displayName, userId: s.creator.user.id, banned: s.creator.user.bannedAt !== null },
      urgent: reports.some((r) => URGENT.has(r.reason)),
      lastReportAt: reports.at(-1)?.createdAt.toISOString() ?? "",
      reports: reports.map((r) => ({ id: r.id, reason: r.reason, details: r.details, status: r.status, reporter: r.reporter.username, createdAt: r.createdAt.toISOString() })),
    };
  });
  if (view === "open") items.sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.lastReportAt.localeCompare(b.lastReportAt));
  return items;
}

export async function moderationCounts() {
  const [photos, collections, hidden, suspended, banned, messages, pending, pendingPhotos] = await Promise.all([
    prisma.photo.count({ where: { reports: { some: { status: "OPEN" } } } }),
    prisma.series.count({ where: { reports: { some: { status: "OPEN" } } } }),
    prisma.photo.count({ where: { hiddenAt: { not: null } } }),
    prisma.series.count({ where: { status: "SUSPENDED" } }),
    prisma.user.count({ where: { bannedAt: { not: null } } }),
    prisma.messageReport.count({ where: { status: "OPEN" } }),
    prisma.series.count({ where: { status: "IN_REVIEW" } }),
    prisma.photo.count({ where: { pendingAt: { not: null } } }),
  ]);
  return { openPhotos: photos, openSeries: collections, hiddenPhotos: hidden, suspendedSeries: suspended, bannedUsers: banned, openMessages: messages, pendingSeries: pending, pendingPhotos };
}

/* ---------- Decisions on a reported photo ---------- */

export type PhotoDecision = "dismiss" | "remove" | "suspend_series" | "ban_creator";

/**
 * Settles the open reports of a photo.
 *  - dismiss: the photo is fine (and is shown again if it had been hidden automatically);
 *  - remove: the photo is hidden for everyone;
 *  - suspend_series: remove + the whole collection is taken down;
 *  - ban_creator: suspend_series + the creator's account is banned.
 */
export async function decideOnPhoto(adminId: string, photoId: string, decision: PhotoDecision, rawNote?: string | null, facts?: string | null) {
  const photo = await prisma.photo.findUnique({
    where: { id: photoId },
    include: { series: { select: { id: true, title: true, creator: { select: { userId: true } } } } },
  });
  if (!photo) throw new AppError("NOT_FOUND");
  const label = `#${photo.number} ${photo.title} (${photo.series.title})`;
  const now = new Date();

  const statement = await prisma.$transaction(async (tx) => {
    const reasons = (await tx.report.findMany({ where: { photoId, status: "OPEN" }, select: { reason: true } })).map((r) => PHOTO_REASON_LABEL[r.reason]);
    const settled = await tx.report.updateMany({
      where: { photoId, status: "OPEN" },
      data: { status: decision === "dismiss" ? "DISMISSED" : "ACTIONED", resolvedById: adminId, resolvedAt: now },
    });
    if (settled.count === 0) throw new AppError("NOT_FOUND", "These reports were already handled.");

    if (decision === "dismiss") {
      if (photo.hiddenAt && (await underTakedown(tx, "photo", photoId))) throw TAKEN_DOWN;
      if (photo.hiddenAt) {
        await tx.photo.update({ where: { id: photoId }, data: { hiddenAt: null } });
        await log(tx, adminId, "RESTORE_PHOTO", "photo", photoId, label, rawNote);
      }
      await log(tx, adminId, "DISMISS_REPORTS", "photo", photoId, label, rawNote);
      return null;
    }
    // The photo is this decision's doing if it hides it now, or if it was hidden automatically by the reports being decided
    // (latest hide by the system). Hidden by an earlier, separate decision: a reversal of this one must not show it again.
    const ownHide = !photo.hiddenAt
      || (await tx.moderationLog.findFirst({ where: { action: "HIDE_PHOTO", targetId: photoId }, orderBy: { createdAt: "desc" }, select: { adminId: true } }))?.adminId === null;
    if (!photo.hiddenAt) await tx.photo.update({ where: { id: photoId }, data: { hiddenAt: now } });
    await log(tx, adminId, "HIDE_PHOTO", "photo", photoId, label, rawNote);
    const userId = photo.series.creator.userId;
    const effects = { ...noEffects(), photos: ownHide ? [photoId] : [] };
    const base = { userId, reasons, clause: CONTENT_CLAUSE, facts };
    if (decision === "remove") return reportStatementTx(tx, adminId, { ...base, decision: "REMOVED", targetType: "photo", targetId: photoId, targetLabel: label, effects });
    const suspended = await suspendSeriesTx(tx, adminId, photo.series.id, rawNote);
    if (suspended) effects.series.push(suspended);
    if (decision === "suspend_series") return reportStatementTx(tx, adminId, { ...base, decision: "RESTRICTED", targetType: "series", targetId: photo.series.id, targetLabel: photo.series.title, effects });
    addBan(effects, await banUserTx(tx, adminId, userId, rawNote));
    return reportStatementTx(tx, adminId, { ...base, decision: "ACCOUNT_SUSPENDED", targetType: "user", targetId: userId, targetLabel: label, effects });
  });
  // Art. 17 DSA: the creator gets the statement of reasons of a decision against their content or account.
  await sendStatements([statement]);
}

export type SeriesDecision = "dismiss" | "suspend_series" | "ban_creator";

/**
 * Settles the open reports of a collection.
 *  - dismiss: the collection is fine;
 *  - suspend_series: the collection is taken down (off sale, restorable from "Taken down");
 *  - ban_creator: suspend_series + the creator's account is banned.
 */
export async function decideOnSeries(adminId: string, seriesId: string, decision: SeriesDecision, rawNote?: string | null, facts?: string | null) {
  const series = await prisma.series.findUnique({ where: { id: seriesId }, select: { id: true, title: true, creator: { select: { userId: true } } } });
  if (!series) throw new AppError("NOT_FOUND");

  const statement = await prisma.$transaction(async (tx) => {
    const reasons = (await tx.seriesReport.findMany({ where: { seriesId, status: "OPEN" }, select: { reason: true } })).map((r) => PHOTO_REASON_LABEL[r.reason]);
    const settled = await tx.seriesReport.updateMany({
      where: { seriesId, status: "OPEN" },
      data: { status: decision === "dismiss" ? "DISMISSED" : "ACTIONED", resolvedById: adminId, resolvedAt: new Date() },
    });
    if (settled.count === 0) throw new AppError("NOT_FOUND", "These reports were already handled.");

    if (decision === "dismiss") {
      await log(tx, adminId, "DISMISS_REPORTS", "series", seriesId, series.title, rawNote);
      return null;
    }
    const effects = noEffects();
    const suspended = await suspendSeriesTx(tx, adminId, seriesId, rawNote);
    if (suspended) effects.series.push(suspended);
    const base = { userId: series.creator.userId, reasons, clause: CONTENT_CLAUSE, facts };
    if (decision === "suspend_series") return reportStatementTx(tx, adminId, { ...base, decision: "RESTRICTED", targetType: "series", targetId: seriesId, targetLabel: series.title, effects });
    addBan(effects, await banUserTx(tx, adminId, series.creator.userId, rawNote));
    return reportStatementTx(tx, adminId, { ...base, decision: "ACCOUNT_SUSPENDED", targetType: "user", targetId: series.creator.userId, targetLabel: series.title, effects });
  });
  await sendStatements([statement]);
}

/* ---------- Direct actions ---------- */

/** Returns the collection and the status it had when this call suspended it (null when it already was). */
export async function suspendSeriesTx(tx: Tx, adminId: string, seriesId: string, rawNote?: string | null): Promise<{ id: string; prev: string } | null> {
  const s = await tx.series.findUnique({ where: { id: seriesId }, select: { title: true, status: true } });
  if (!s) throw new AppError("NOT_FOUND");
  if (s.status === "DRAFT") throw new AppError("INVALID_INPUT", "A draft is not public: there is nothing to suspend.");
  if (s.status === "SUSPENDED") return null;
  await tx.series.update({ where: { id: seriesId }, data: { status: "SUSPENDED" } });
  await log(tx, adminId, "SUSPEND_SERIES", "series", seriesId, s.title, rawNote);
  return { id: seriesId, prev: s.status };
}

export async function suspendSeries(adminId: string, seriesId: string, note?: string | null) {
  await prisma.$transaction((tx) => suspendSeriesTx(tx, adminId, seriesId, note));
}

export async function restoreSeries(adminId: string, seriesId: string, rawNote?: string | null) {
  await prisma.$transaction(async (tx) => {
    const s = await tx.series.findUnique({ where: { id: seriesId }, select: { title: true, status: true, creator: { select: { user: { select: { bannedAt: true } } } } } });
    if (!s || s.status !== "SUSPENDED") throw new AppError("NOT_FOUND");
    if (s.creator.user.bannedAt) throw new AppError("INVALID_INPUT", "The creator is banned: lift the ban first.");
    if (await underTakedown(tx, "series", seriesId)) throw TAKEN_DOWN;
    await tx.series.update({ where: { id: seriesId }, data: { status: "LIVE" } });
    await log(tx, adminId, "RESTORE_SERIES", "series", seriesId, s.title, rawNote);
  });
}

/* ---------- Review before publication ---------- */

/** Collections submitted by their creators, oldest first, with what a reviewer needs to decide. */
export async function listPendingSeries(viewerId: string) {
  const urls = await mediaUrls(viewerId);
  const rows = await prisma.series.findMany({
    where: { status: "IN_REVIEW" },
    orderBy: { createdAt: "asc" },
    select: {
      id: true, title: true, description: true, rightsAttestedAt: true, createdAt: true,
      creator: { select: { handle: true, displayName: true, kycVerifiedAt: true } },
      cases: { select: { slug: true, name: true, priceCents: true, coverKey: true } },
      photos: { orderBy: { number: "asc" }, select: { id: true, number: true, title: true, rarity: true, isBonus: true } },
    },
  });
  return rows.map((s) => ({
    id: s.id, title: s.title, description: s.description, submittedAt: s.rightsAttestedAt, creator: s.creator.handle, creatorName: s.creator.displayName, kycVerified: s.creator.kycVerifiedAt !== null,
    // Each drop's own image (flag `caseCovers`): public once approved, so the reviewer sees it too.
    cases: s.cases.map((c) => ({ name: c.name, priceCents: c.priceCents, coverUrl: c.coverKey ? caseCoverUrl(c.slug) : null })), photos: s.photos.map((p) => ({ ...p, imageUrl: urls.photo(p.id, "thumb"), fullUrl: urls.photo(p.id) })),
  }));
}

/** Approves a submitted collection: it goes on sale. */
export async function approveSeries(adminId: string, seriesId: string, rawNote?: string | null) {
  await prisma.$transaction(async (tx) => {
    const s = await tx.series.findUnique({ where: { id: seriesId }, select: { title: true, status: true, creator: { select: { active: true, user: { select: { bannedAt: true } } } } } });
    if (!s || s.status !== "IN_REVIEW") throw new AppError("NOT_FOUND");
    if (s.creator.user.bannedAt) throw new AppError("INVALID_INPUT", "The creator is banned.");
    if (await underTakedown(tx, "series", seriesId)) throw TAKEN_DOWN;
    await tx.series.update({ where: { id: seriesId }, data: { status: "LIVE", reviewNote: null } });
    await log(tx, adminId, "APPROVE_SERIES", "series", seriesId, s.title, rawNote);
  });
}

/** Sends a submitted collection back to draft; the reason is required and shown to the creator. */
export async function rejectSeries(adminId: string, seriesId: string, rawNote?: string | null) {
  const reason = note(rawNote);
  if (!reason) throw new AppError("INVALID_INPUT", "Give the creator a reason.");
  await prisma.$transaction(async (tx) => {
    const s = await tx.series.findUnique({ where: { id: seriesId }, select: { title: true, status: true } });
    if (!s || s.status !== "IN_REVIEW") throw new AppError("NOT_FOUND");
    await tx.series.update({ where: { id: seriesId }, data: { status: "DRAFT", reviewNote: reason } });
    await log(tx, adminId, "REJECT_SERIES", "series", seriesId, s.title, reason);
  });
}

/* ---------- Photos added to a published collection ---------- */

/** Photos added to live collections and waiting for a moderator, grouped by collection, oldest first. */
export async function listPendingPhotos(viewerId: string) {
  const urls = await mediaUrls(viewerId);
  const rows = await prisma.photo.findMany({
    where: { pendingAt: { not: null } },
    orderBy: { pendingAt: "asc" },
    select: {
      id: true, number: true, title: true, rarity: true, pendingAt: true,
      series: { select: { id: true, title: true, slug: true, rarities: true, creator: { select: { handle: true, displayName: true } } } },
    },
  });
  const bySeries = new Map<string, { id: string; title: string; creator: string; creatorName: string; photos: { id: string; number: number; title: string; rarity: string; addedAt: Date; imageUrl: string; fullUrl: string }[] }>();
  for (const p of rows) {
    const s = bySeries.get(p.series.id) ?? { id: p.series.id, title: p.series.title, creator: p.series.creator.handle, creatorName: p.series.creator.displayName, photos: [] };
    const label = (p.series.rarities as { key: string; label: string }[]).find((t) => t.key === p.rarity)?.label ?? p.rarity;
    s.photos.push({ id: p.id, number: p.number, title: p.title, rarity: label, addedAt: p.pendingAt!, imageUrl: urls.photo(p.id, "thumb"), fullUrl: urls.photo(p.id) });
    bySeries.set(p.series.id, s);
  }
  return [...bySeries.values()];
}

/** The photo enters the draw from now on (fairness verification counts it from `releasedAt`). */
export async function approvePhoto(adminId: string, photoId: string, rawNote?: string | null) {
  await prisma.$transaction(async (tx) => {
    const p = await tx.photo.findUnique({ where: { id: photoId }, include: { series: { select: { title: true } } } });
    if (!p || !p.pendingAt) throw new AppError("NOT_FOUND");
    if (await underTakedown(tx, "photo", photoId)) throw TAKEN_DOWN;
    await tx.photo.update({ where: { id: photoId }, data: { pendingAt: null, releasedAt: new Date() } });
    await log(tx, adminId, "APPROVE_PHOTO", "photo", photoId, `#${p.number} ${p.title} (${p.series.title})`, rawNote);
  });
}

/** Deletes a refused photo (nobody ever drew it); the reason is shown to the creator in their studio. */
export async function rejectPhoto(adminId: string, photoId: string, rawNote?: string | null) {
  const reason = note(rawNote);
  if (!reason) throw new AppError("INVALID_INPUT", "Give the creator a reason.");
  const p = await prisma.photo.findUnique({ where: { id: photoId }, include: { series: { select: { title: true } } } });
  if (!p || !p.pendingAt) throw new AppError("NOT_FOUND");
  if (await isPhotoHeld(prisma, photoId)) throw new AppError("INVALID_INPUT", "Under a legal hold: this photo cannot be deleted. Hide it instead.");
  await prisma.$transaction(async (tx) => {
    await tx.photo.delete({ where: { id: photoId, pendingAt: { not: null } } });
    await tx.series.update({ where: { id: p.seriesId }, data: { reviewNote: `#${p.number} ${p.title}: ${reason}` } });
    await log(tx, adminId, "REJECT_PHOTO", "photo", photoId, `#${p.number} ${p.title} (${p.series.title})`, reason);
  });
  await deleteImage(p.storageKey);
}

export async function restorePhoto(adminId: string, photoId: string, rawNote?: string | null) {
  await prisma.$transaction(async (tx) => {
    const p = await tx.photo.findUnique({ where: { id: photoId }, include: { series: { select: { title: true } } } });
    if (!p || !p.hiddenAt) throw new AppError("NOT_FOUND");
    if (await underTakedown(tx, "photo", photoId)) throw TAKEN_DOWN;
    await tx.photo.update({ where: { id: photoId }, data: { hiddenAt: null } });
    await log(tx, adminId, "RESTORE_PHOTO", "photo", photoId, `#${p.number} ${p.title} (${p.series.title})`, rawNote);
  });
}

/** Bans the account: sessions are revoked, creator mode is switched off and its published collections are suspended. */
/** What a ban changed (nothing when the account already was banned), so a reversed decision can undo exactly that. */
export type BanEffects = { banned: boolean; creatorId: string | null; cases: string[]; series: { id: string; prev: string }[] };

export async function banUserTx(tx: Tx, adminId: string, userId: string, rawNote?: string | null): Promise<BanEffects> {
  const user = await tx.user.findUnique({ where: { id: userId }, include: { creator: { select: { id: true, active: true } } } });
  if (!user) throw new AppError("NOT_FOUND");
  if (user.role === "ADMIN") throw new AppError("FORBIDDEN", "Moderators cannot be banned.");
  if (user.id === adminId) throw new AppError("FORBIDDEN", "You cannot ban yourself.");
  const effects: BanEffects = { banned: false, creatorId: null, cases: [], series: [] };
  if (user.bannedAt) return effects;
  await tx.user.update({ where: { id: userId }, data: { bannedAt: new Date(), banReason: note(rawNote) } });
  effects.banned = true;
  await tx.session.deleteMany({ where: { userId } });
  await tx.apiToken.deleteMany({ where: { userId } });
  await closeOpenTrades(tx, userId);
  if (user.creator) {
    const creatorId = user.creator.id;
    if (user.creator.active) effects.creatorId = creatorId;
    await tx.creator.update({ where: { id: creatorId }, data: { active: false } });
    effects.cases = (await tx.case.findMany({ where: { series: { creatorId }, active: true }, select: { id: true }, orderBy: { id: "asc" } })).map((c) => c.id);
    await tx.case.updateMany({ where: { series: { creatorId } }, data: { active: false } });
    effects.series = (await tx.series.findMany({ where: { creatorId, status: { in: ["LIVE", "ARCHIVED"] } }, select: { id: true, status: true }, orderBy: { id: "asc" } }))
      .map((s) => ({ id: s.id, prev: s.status }));
    await tx.series.updateMany({ where: { creatorId, status: { in: ["LIVE", "ARCHIVED"] } }, data: { status: "SUSPENDED" } });
  }
  await log(tx, adminId, "BAN_USER", "user", userId, user.username, rawNote);
  return effects;
}

export async function banUser(adminId: string, userId: string, note?: string | null) {
  await prisma.$transaction((tx) => banUserTx(tx, adminId, userId, note));
}

/** Lifts a ban. Suspended collections stay suspended: restore them one by one after review. */
export async function unbanUser(adminId: string, userId: string, rawNote?: string | null) {
  await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user || !user.bannedAt) throw new AppError("NOT_FOUND");
    if (user.takenDownAt) throw TAKEN_DOWN;
    await tx.user.update({ where: { id: userId }, data: { bannedAt: null, banReason: null } });
    await log(tx, adminId, "UNBAN_USER", "user", userId, user.username, rawNote);
  });
}

/* ---------- Lookups ---------- */

export const USERS_PAGE = 50;

/**
 * Every account (newest first), or only the banned ones, optionally narrowed by username or email (admin panel).
 * Returns who they are, their state and what they published, a page at a time (`skip`), and how many match in all.
 */
export async function searchUsers(query: string, opts: { banned?: boolean; skip?: number } = {}) {
  const q = query.trim().slice(0, 60);
  const where: Prisma.UserWhereInput = {
    ...(q ? { OR: [{ username: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }] } : {}),
    ...(opts.banned ? { bannedAt: { not: null } } : {}),
  };
  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: opts.banned ? { bannedAt: "desc" } : { createdAt: "desc" },
      skip: Math.max(0, opts.skip ?? 0),
      take: USERS_PAGE,
      select: {
        id: true, username: true, email: true, role: true, bannedAt: true, banReason: true, emailVerifiedAt: true, deletedAt: true, createdAt: true,
        creator: { select: { handle: true, series: { where: { status: { not: "DRAFT" } }, select: { id: true, slug: true, title: true, status: true } } } },
        _count: { select: { reports: true, seriesReports: true } },
      },
    }),
    prisma.user.count({ where }),
  ]);
  return {
    users: users.map((u) => ({
      id: u.id, username: u.username, email: u.email, role: u.role, banned: u.bannedAt !== null, banReason: u.banReason,
      verified: u.emailVerifiedAt !== null, deleted: u.deletedAt !== null, demo: u.email.endsWith("@onlycase.local"), createdAt: u.createdAt,
      reportsMade: u._count.reports + u._count.seriesReports, creator: u.creator ? { handle: u.creator.handle, series: u.creator.series } : null,
    })),
    total,
  };
}

/** Series and photos currently taken down, so they can be reviewed and restored. */
export async function listTakedowns(viewerId: string) {
  const urls = await mediaUrls(viewerId);
  const [series, photos] = await Promise.all([
    prisma.series.findMany({ where: { status: "SUSPENDED" }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, title: true, creator: { select: { handle: true } } } }),
    prisma.photo.findMany({ where: { hiddenAt: { not: null } }, orderBy: { hiddenAt: "desc" }, take: 50, select: { id: true, number: true, title: true, series: { select: { title: true } } } }),
  ]);
  return {
    series: series.map((s) => ({ id: s.id, title: s.title, creator: s.creator.handle })),
    photos: photos.map((p) => ({ id: p.id, label: `#${p.number} ${p.title}`, series: p.series.title, imageUrl: urls.photo(p.id) })),
  };
}

export async function listModerationLog() {
  const rows = await prisma.moderationLog.findMany({ orderBy: { createdAt: "desc" }, take: 100, include: { admin: { select: { username: true } } } });
  return rows.map((r) => ({
    id: r.id, action: r.action, targetType: r.targetType, target: r.targetLabel, note: r.note,
    by: r.admin?.username ?? "system", createdAt: r.createdAt.toISOString(),
  }));
}
