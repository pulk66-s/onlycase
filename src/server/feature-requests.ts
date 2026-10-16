import type { FeatureRequestStatus } from "@/generated/prisma/client";
import { asLocale } from "@/i18n/config";
import { dropFeatureRequestPoints, syncFeatureRequestPoints } from "./beta-score";
import { prisma } from "./db";
import { AppError } from "./errors";
import { appUrl, mails, sendMail } from "./mail";
import { attachmentIsImage, deleteAttachment, saveAttachment } from "./storage";
import { mayModerate, superAdminEmail } from "./super-admin";

/* Beta feature requests: members suggest features, the admin answers on a board every member can read. */

export const MAX_TITLE = 120;
export const MAX_DESCRIPTION = 5000;
export const MAX_RESPONSE = 1000;
export const MAX_COMMENT = 1000;
export const MAX_ATTACHMENTS = 8;
/** For the whole request, every file included. */
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
export const FEATURE_STATUSES = ["SUBMITTED", "ACCEPTED", "IN_PROGRESS", "TESTING", "SHIPPED", "REJECTED"] as const satisfies readonly FeatureRequestStatus[];

type Viewer = { id: string; email: string; role: string };
export type UploadedFile = { name: string; data: Buffer };

export const attachmentUrl = (id: string) => `/api/feature-requests/attachments/${id}`;
/** Members can upvote a request until it is shipped or turned down; the votes it got stay shown. */
const VOTABLE: FeatureRequestStatus[] = ["SUBMITTED", "ACCEPTED", "IN_PROGRESS", "TESTING"];
/** Keeps a displayable name: no path, no control characters. */
const cleanName = (name: string) => (name.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120) || "file";

export async function createFeatureRequest(userId: string, input: { title: string; description: string }, files: UploadedFile[]) {
  const title = input.title.trim();
  const description = input.description.trim();
  if (!title) throw new AppError("INVALID_INPUT", "Give your request a title.");
  if (!description) throw new AppError("INVALID_INPUT", "Describe the feature you would like.");
  if (title.length > MAX_TITLE || description.length > MAX_DESCRIPTION) throw new AppError("INVALID_INPUT", "At most {max} characters.", { max: title.length > MAX_TITLE ? MAX_TITLE : MAX_DESCRIPTION });
  if (files.length > MAX_ATTACHMENTS) throw new AppError("INVALID_INPUT", "At most {max} files.", { max: MAX_ATTACHMENTS });
  if (files.reduce((n, f) => n + f.data.length, 0) > MAX_TOTAL_BYTES) throw new AppError("INVALID_INPUT", "Attachments are too large (50 MB in total).");

  const saved: { name: string; storageKey: string; size: number }[] = [];
  try {
    for (const f of files) {
      const { key, size } = await saveAttachment(f.data);
      saved.push({ name: cleanName(f.name), storageKey: key, size });
    }
    const created = await prisma.featureRequest.create({
      data: { userId, title, description, attachments: { create: saved } },
      include: { user: { select: { username: true } } },
    });
    // Not awaited: the member's answer must not depend on the mail server.
    void notifyAdmins({ title, description, author: created.user.username, files: saved.map((s) => s.name) });
    return { id: created.id };
  } catch (e) {
    await Promise.all(saved.map((s) => deleteAttachment(s.storageKey)));
    throw e;
  }
}

/** Emails the super admin (SUPER_ADMIN_EMAIL), or every admin when it isn't set. */
export async function notifyAdmins(req: { title: string; description: string; author: string; files: string[] }) {
  try {
    const only = superAdminEmail();
    const admins = await prisma.user.findMany({ where: only ? { email: only } : { role: "ADMIN", deletedAt: null }, select: { email: true, locale: true } });
    const to = admins.length ? admins : only ? [{ email: only, locale: "fr" }] : [];
    for (const a of to) await sendMail(mails.featureRequested(a.email, req, `${appUrl()}/#features`, asLocale(a.locale)));
  } catch (e) {
    console.error("feature request notification failed", e);
  }
}

/**
 * The board. Every member sees every request, its status and the answer. Images are shown to everyone; other files (zips) are
 * listed by name to everyone but can only be downloaded by the author and the admins.
 */
export async function listFeatureRequests(viewer: Viewer) {
  const admin = mayModerate(viewer);
  const rows = await prisma.featureRequest.findMany({
    orderBy: { createdAt: "desc" },
    take: 500,
    include: {
      user: { select: { username: true, deletedAt: true } }, attachments: { orderBy: { createdAt: "asc" } },
      votes: { where: { userId: viewer.id }, select: { userId: true } },
      _count: { select: { votes: true, comments: true } },
    },
  });
  return rows.map((r) => {
    const mine = r.userId === viewer.id;
    return {
      id: r.id, title: r.title, description: r.description, status: r.status, response: r.response,
      author: r.user.deletedAt ? null : r.user.username, mine,
      votes: r._count.votes, voted: r.votes.length > 0, votable: VOTABLE.includes(r.status), comments: r._count.comments,
      createdAt: r.createdAt.toISOString(), statusChangedAt: r.statusChangedAt?.toISOString() ?? null,
      attachments: r.attachments.map((a) => {
        const image = attachmentIsImage(a.storageKey);
        return { id: a.id, name: a.name, size: a.size, image, url: image || mine || admin ? attachmentUrl(a.id) : null };
      }),
    };
  });
}

/** Adds or withdraws the member's upvote (idempotent both ways). Returns the new count. */
export async function voteFeatureRequest(userId: string, id: string, vote: boolean) {
  const request = await prisma.featureRequest.findUnique({ where: { id }, select: { status: true } });
  if (!request) throw new AppError("NOT_FOUND");
  if (vote) {
    if (!VOTABLE.includes(request.status)) throw new AppError("INVALID_INPUT", "This request is closed to votes.");
    await prisma.featureRequestVote.createMany({ data: { requestId: id, userId }, skipDuplicates: true });
  } else {
    await prisma.featureRequestVote.deleteMany({ where: { requestId: id, userId } });
  }
  return { votes: await prisma.featureRequestVote.count({ where: { requestId: id } }), voted: vote };
}

/** The discussion under a request, oldest first. A member can delete their own comments, an admin any of them. */
export async function listFeatureComments(viewer: Viewer, id: string) {
  const request = await prisma.featureRequest.findUnique({ where: { id }, select: { userId: true } });
  if (!request) throw new AppError("NOT_FOUND");
  const admin = mayModerate(viewer);
  const rows = await prisma.featureRequestComment.findMany({
    where: { requestId: id },
    orderBy: { createdAt: "asc" },
    take: 500,
    include: { user: { select: { username: true, email: true, role: true, deletedAt: true } } },
  });
  return rows.map((c) => ({
    id: c.id, body: c.body, createdAt: c.createdAt.toISOString(),
    author: c.user.deletedAt ? null : c.user.username,
    mine: c.userId === viewer.id, byAuthor: c.userId === request.userId, byTeam: mayModerate(c.user),
    deletable: c.userId === viewer.id || admin,
  }));
}

/** A member comments on a request (any status: a turned-down one can still be argued). */
export async function addFeatureComment(userId: string, id: string, input: { body: string }) {
  const body = input.body.trim();
  if (!body) throw new AppError("INVALID_INPUT", "Write a comment first.");
  if (body.length > MAX_COMMENT) throw new AppError("INVALID_INPUT", "At most {max} characters.", { max: MAX_COMMENT });
  if (!(await prisma.featureRequest.count({ where: { id } }))) throw new AppError("NOT_FOUND");
  const c = await prisma.featureRequestComment.create({ data: { requestId: id, userId, body } });
  return { id: c.id };
}

/** Removes a comment: its author, or an admin (moderation). Anyone else is told it does not exist. */
export async function deleteFeatureComment(viewer: Viewer, commentId: string) {
  const done = await prisma.featureRequestComment.deleteMany({ where: { id: commentId, ...(mayModerate(viewer) ? {} : { userId: viewer.id }) } });
  if (done.count !== 1) throw new AppError("NOT_FOUND");
}

/** Admin: moves a request along (or turns it down; a reason is then required, it is shown on the board). Its author's beta score follows. */
export async function updateFeatureRequest(id: string, input: { status: FeatureRequestStatus; response?: string | null }) {
  const response = input.response?.trim() || null;
  if (response && response.length > MAX_RESPONSE) throw new AppError("INVALID_INPUT", "At most {max} characters.", { max: MAX_RESPONSE });
  if (input.status === "REJECTED" && !response) throw new AppError("INVALID_INPUT", "Say why the request is turned down.");
  await prisma.$transaction(async (tx) => {
    const current = await tx.featureRequest.findUnique({ where: { id }, select: { status: true, userId: true } });
    if (!current) throw new AppError("NOT_FOUND");
    await tx.featureRequest.update({
      where: { id },
      data: { status: input.status, response, ...(current.status !== input.status ? { statusChangedAt: new Date() } : {}) },
    });
    await syncFeatureRequestPoints(tx, { id, userId: current.userId, status: input.status });
  });
}

/** Admin: removes a request (spam, duplicate) and its files. */
export async function deleteFeatureRequest(id: string) {
  const attachments = await prisma.featureRequestAttachment.findMany({ where: { requestId: id }, select: { storageKey: true } });
  const done = await prisma.$transaction(async (tx) => {
    await dropFeatureRequestPoints(tx, id);
    return tx.featureRequest.deleteMany({ where: { id } });
  });
  if (done.count !== 1) throw new AppError("NOT_FOUND");
  await Promise.all(attachments.map((a) => deleteAttachment(a.storageKey)));
}

/** The attachment, if this member may download it (images: any member; other files: the author and the admins). */
export async function attachmentFor(viewer: Viewer, id: string) {
  const a = await prisma.featureRequestAttachment.findUnique({ where: { id }, include: { request: { select: { userId: true } } } });
  if (!a) throw new AppError("NOT_FOUND");
  const image = attachmentIsImage(a.storageKey);
  if (!image && a.request.userId !== viewer.id && !mayModerate(viewer)) throw new AppError("NOT_FOUND");
  return { name: a.name, storageKey: a.storageKey, image };
}

/** Account deletion: the storage keys to remove once the rows are gone. */
export async function featureRequestFilesOf(userId: string) {
  const rows = await prisma.featureRequestAttachment.findMany({ where: { request: { userId } }, select: { storageKey: true } });
  return rows.map((r) => r.storageKey);
}
