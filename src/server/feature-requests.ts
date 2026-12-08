import type { FeatureRequestStatus } from "@/generated/prisma/client";
import { asLocale } from "@/i18n/config";
import type { ApiCaller } from "./api-tokens";
import { FEED_PAGE } from "./beta";
import { dropFeatureRequestPoints, syncFeatureRequestPoints } from "./beta-score";
import { prisma } from "./db";
import { AppError } from "./errors";
import { appUrl, mails, sendMail } from "./mail";
import { reviewRecipients } from "./review-alerts";
import { attachmentIsImage, deleteAttachment, saveAttachment } from "./storage";
import { openUpload } from "./storage-quota";
import { mayModerate } from "./super-admin";

/*
 * Beta feature requests: members suggest features, the admin answers on a board every member can read. Members vote requests
 * up or down and discuss them in comment threads; whoever follows a request (its author, commenters, up-voters) is emailed
 * when it gets a comment or a new status.
 */

export const MAX_TITLE = 120;
export const MAX_DESCRIPTION = 5000;
export const MAX_RESPONSE = 1000;
export const MAX_ATTACHMENTS = 8;
export const MAX_COMMENT = 2000;
/** A follower gets at most one email per request in this window for new comments (a new status is always sent). */
export const COMMENT_EMAIL_COOLDOWN_MS = 60 * 60 * 1000;
/** For the whole request, every file included. */
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
export const FEATURE_STATUSES = ["SUBMITTED", "ACCEPTED", "IN_PROGRESS", "TESTING", "SHIPPED", "REJECTED"] as const satisfies readonly FeatureRequestStatus[];

type Viewer = { id: string; email: string; role: string };
export type UploadedFile = { name: string; data: Buffer };

export const attachmentUrl = (id: string) => `/api/feature-requests/attachments/${id}`;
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

  const quota = files.length ? await openUpload(userId, "attachment", files.reduce((n, f) => n + f.data.length, 0)) : null;
  const saved: { name: string; storageKey: string; size: number }[] = [];
  try {
    for (const f of files) {
      const { key, size } = await saveAttachment(f.data);
      saved.push({ name: cleanName(f.name), storageKey: key, size });
    }
    if (quota) await quota.commit(saved.reduce((n, s) => n + s.size, 0));
    const created = await prisma.featureRequest.create({
      data: { userId, title, description, attachments: { create: saved }, followers: { create: { userId } } },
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
    for (const a of await reviewRecipients()) await sendMail(mails.featureRequested(a.email, req, `${appUrl()}/#features`, asLocale(a.locale)));
  } catch (e) {
    console.error("feature request notification failed", e);
  }
}

/**
 * The board. Every member sees every request, its status and the answer. Images are shown to everyone; other files (zips) are
 * listed by name to everyone but can only be downloaded by the author and the admins.
 */
/**
 * For an outside tool (the owner's my_world dashboard turns each request into a task), like feedbackFeed: every request
 * created at or after `since` (inclusive: the client dedupes on id), oldest first, FEED_PAGE at most. The caller's `oc_pat_…`
 * token needs the admin:read scope; anything else gets the same answer as a route that does not exist.
 */
export async function featureRequestFeed(caller: ApiCaller, since: Date) {
  if (!caller.scopes.includes("admin:read")) throw new AppError("NOT_FOUND");
  const rows = await prisma.featureRequest.findMany({
    where: { createdAt: { gte: since } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: FEED_PAGE,
    include: { user: { select: { username: true, deletedAt: true } } },
  });
  const ids = rows.map((r) => r.id);
  const [scores, comments] = await Promise.all([
    prisma.featureVote.groupBy({ by: ["requestId"], where: { requestId: { in: ids } }, _sum: { value: true } }),
    prisma.featureComment.groupBy({ by: ["requestId"], where: { requestId: { in: ids }, deletedAt: null }, _count: { _all: true } }),
  ]);
  const score = new Map(scores.map((s) => [s.requestId, s._sum.value ?? 0]));
  const count = new Map(comments.map((c) => [c.requestId, c._count._all]));
  return rows.map((r) => ({
    id: r.id, title: r.title, description: r.description, status: r.status, from: r.user.deletedAt ? null : r.user.username,
    score: score.get(r.id) ?? 0, comments: count.get(r.id) ?? 0, createdAt: r.createdAt.toISOString(), url: `${appUrl()}/#feature=${r.id}`,
  }));
}

export async function listFeatureRequests(viewer: Viewer) {
  const admin = mayModerate(viewer);
  const rows = await prisma.featureRequest.findMany({
    orderBy: { createdAt: "desc" },
    take: 500,
    include: { user: { select: { username: true, deletedAt: true } }, attachments: { orderBy: { createdAt: "asc" } } },
  });
  const ids = rows.map((r) => r.id);
  const [scores, comments, myVotes, myFollows] = await Promise.all([
    prisma.featureVote.groupBy({ by: ["requestId"], where: { requestId: { in: ids } }, _sum: { value: true } }),
    prisma.featureComment.groupBy({ by: ["requestId"], where: { requestId: { in: ids }, deletedAt: null }, _count: { _all: true } }),
    prisma.featureVote.findMany({ where: { userId: viewer.id, requestId: { in: ids } }, select: { requestId: true, value: true } }),
    prisma.featureFollow.findMany({ where: { userId: viewer.id, requestId: { in: ids }, following: true }, select: { requestId: true } }),
  ]);
  const score = new Map(scores.map((s) => [s.requestId, s._sum.value ?? 0]));
  const commentCount = new Map(comments.map((c) => [c.requestId, c._count._all]));
  const vote = new Map(myVotes.map((v) => [v.requestId, v.value]));
  const following = new Set(myFollows.map((f) => f.requestId));
  return rows.map((r) => {
    const mine = r.userId === viewer.id;
    return {
      id: r.id, title: r.title, description: r.description, status: r.status, response: r.response,
      author: r.user.deletedAt ? null : r.user.username, mine,
      score: score.get(r.id) ?? 0, myVote: vote.get(r.id) ?? 0, comments: commentCount.get(r.id) ?? 0, following: following.has(r.id),
      createdAt: r.createdAt.toISOString(), statusChangedAt: r.statusChangedAt?.toISOString() ?? null,
      attachments: r.attachments.map((a) => {
        const image = attachmentIsImage(a.storageKey);
        return { id: a.id, name: a.name, size: a.size, image, url: image || mine || admin ? attachmentUrl(a.id) : null };
      }),
    };
  });
}

/** Admin: moves a request along (or turns it down; a reason is then required, it is shown on the board). Its author's beta score follows. */
export async function updateFeatureRequest(adminId: string, id: string, input: { status: FeatureRequestStatus; response?: string | null }) {
  const given = input.response === undefined ? undefined : input.response?.trim() || null;
  if (given && given.length > MAX_RESPONSE) throw new AppError("INVALID_INPUT", "At most {max} characters.", { max: MAX_RESPONSE });
  const { changed, response } = await prisma.$transaction(async (tx) => {
    const current = await tx.featureRequest.findUnique({ where: { id }, select: { status: true, userId: true, response: true } });
    if (!current) throw new AppError("NOT_FOUND");
    // No `response` at all (an outside tool moving the status along): the answer already on the board stays.
    const response = given === undefined ? current.response : given;
    if (input.status === "REJECTED" && !response) throw new AppError("INVALID_INPUT", "Say why the request is turned down.");
    await tx.featureRequest.update({
      where: { id },
      data: { status: input.status, response, ...(current.status !== input.status ? { statusChangedAt: new Date(), statusChangedById: adminId } : {}) },
    });
    await syncFeatureRequestPoints(tx, { id, userId: current.userId, status: input.status });
    return { changed: current.status !== input.status || current.response !== response, response };
  });
  // Followers hear about a new status or a new answer; saving the same decision again sends nothing. Not awaited, like every
  // notification: the admin's answer must not depend on the mail server.
  if (changed) void notifyFollowers(id, adminId, { kind: "status", status: input.status, response });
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

/* ---------- Votes, comments, followers ---------- */

async function requestOrThrow(id: string) {
  const r = await prisma.featureRequest.findUnique({ where: { id }, select: { userId: true } });
  if (!r) throw new AppError("NOT_FOUND");
  return r;
}

/** Up (1), down (-1) or takes the vote back (0). Voting a request up follows it, unless the member turned that off. */
export async function voteFeatureRequest(userId: string, id: string, value: -1 | 0 | 1) {
  const request = await requestOrThrow(id);
  if (request.userId === userId) throw new AppError("FORBIDDEN", "You can't vote on your own request.");
  if (value === 0) await prisma.featureVote.deleteMany({ where: { requestId: id, userId } });
  else {
    await prisma.featureVote.upsert({ where: { requestId_userId: { requestId: id, userId } }, create: { requestId: id, userId, value }, update: { value } });
    if (value === 1) await prisma.featureFollow.createMany({ data: [{ requestId: id, userId }], skipDuplicates: true });
  }
  const sum = await prisma.featureVote.aggregate({ where: { requestId: id }, _sum: { value: true } });
  return { score: sum._sum.value ?? 0, myVote: value };
}

/** Follows a request (emails on new comments and statuses) or stops following it. */
export async function followFeatureRequest(userId: string, id: string, following: boolean) {
  await requestOrThrow(id);
  await prisma.featureFollow.upsert({ where: { requestId_userId: { requestId: id, userId } }, create: { requestId: id, userId, following }, update: { following } });
  return { following };
}

const COMMENT_INCLUDE = { user: { select: { username: true, role: true, deletedAt: true } } } as const;
type CommentRow = {
  id: string; parentId: string | null; userId: string; body: string; createdAt: Date; deletedAt: Date | null;
  user: { username: string; role: string; deletedAt: Date | null };
};

function commentOut(c: CommentRow, viewerId: string) {
  const gone = c.deletedAt !== null;
  return {
    id: c.id, parentId: c.parentId, body: gone ? "" : c.body, deleted: gone,
    author: gone || c.user.deletedAt ? null : c.user.username, team: !gone && c.user.role === "ADMIN", mine: !gone && c.userId === viewerId,
    createdAt: c.createdAt.toISOString(),
  };
}

/** A request's thread, oldest first (the client nests replies under their parent). Removed comments stay as placeholders. */
export async function listFeatureComments(viewer: Viewer, id: string) {
  await requestOrThrow(id);
  const rows = await prisma.featureComment.findMany({ where: { requestId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: COMMENT_INCLUDE });
  return rows.map((c) => commentOut(c, viewer.id));
}

/** Comments on a request, or answers a comment of its thread. The commenter follows the request; its followers are emailed. */
export async function addFeatureComment(userId: string, id: string, input: { body: string; parentId?: string | null }) {
  const body = input.body.trim();
  if (!body) throw new AppError("INVALID_INPUT", "Write a comment.");
  if (body.length > MAX_COMMENT) throw new AppError("INVALID_INPUT", "At most {max} characters.", { max: MAX_COMMENT });
  await requestOrThrow(id);
  const parentId = input.parentId || null;
  if (parentId) {
    const parent = await prisma.featureComment.findUnique({ where: { id: parentId }, select: { requestId: true, deletedAt: true } });
    if (!parent || parent.requestId !== id || parent.deletedAt) throw new AppError("NOT_FOUND");
  }
  const created = await prisma.featureComment.create({ data: { requestId: id, userId, body, parentId }, include: COMMENT_INCLUDE });
  await prisma.featureFollow.upsert({ where: { requestId_userId: { requestId: id, userId } }, create: { requestId: id, userId }, update: { following: true } });
  // Not awaited: the member's answer must not depend on the mail server.
  void notifyFollowers(id, userId, { kind: "comment", author: created.user.username, body, reply: parentId !== null });
  return commentOut(created, userId);
}

/** Its author or a moderator removes a comment: the text goes, the replies stay. */
export async function deleteFeatureComment(viewer: Viewer, commentId: string) {
  const c = await prisma.featureComment.findUnique({ where: { id: commentId }, select: { userId: true, deletedAt: true } });
  if (!c || c.deletedAt) throw new AppError("NOT_FOUND");
  if (c.userId !== viewer.id && !mayModerate(viewer)) throw new AppError("FORBIDDEN");
  await prisma.featureComment.update({ where: { id: commentId }, data: { body: "", deletedAt: new Date() } });
}

export type FeatureEvent =
  | { kind: "comment"; author: string; body: string; reply: boolean }
  | { kind: "status"; status: FeatureRequestStatus; response: string | null };

/**
 * Emails the request's followers, except the member who acted and deleted or suspended accounts. For comments, a follower gets
 * at most one email per request every COMMENT_EMAIL_COOLDOWN_MS (`notifiedAt` is the last comment email): the slot is claimed
 * in the database first, so two comments at once don't both send it. A new status is always sent and doesn't use up the slot.
 * Failures are logged, never thrown: the comment or the decision is already saved.
 */
export async function notifyFollowers(requestId: string, actorId: string, event: FeatureEvent) {
  try {
    const request = await prisma.featureRequest.findUnique({ where: { id: requestId }, select: { title: true } });
    if (!request) return;
    const followers = await prisma.featureFollow.findMany({
      where: { requestId, following: true, userId: { not: actorId }, user: { deletedAt: null, bannedAt: null } },
      orderBy: { createdAt: "asc" },
      select: { userId: true, user: { select: { email: true, locale: true } } },
    });
    const link = `${appUrl()}/#feature=${requestId}`;
    for (const f of followers) {
      if (event.kind === "comment") {
        const now = new Date();
        const due = { OR: [{ notifiedAt: null }, { notifiedAt: { lt: new Date(now.getTime() - COMMENT_EMAIL_COOLDOWN_MS) } }] };
        const claimed = await prisma.featureFollow.updateMany({ where: { requestId, userId: f.userId, following: true, ...due }, data: { notifiedAt: now } });
        if (claimed.count !== 1) continue;
      }
      const locale = asLocale(f.user.locale);
      try {
        await sendMail(event.kind === "comment"
          ? mails.featureCommented(f.user.email, { title: request.title, author: event.author, body: event.body, reply: event.reply }, link, locale)
          : mails.featureStatusChanged(f.user.email, { title: request.title, status: event.status, response: event.response }, link, locale));
      } catch (e) {
        console.error("feature request notification failed", e);
      }
    }
  } catch (e) {
    console.error("feature request notification failed", e);
  }
}
