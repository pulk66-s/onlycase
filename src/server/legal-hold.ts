import type { HoldEntity } from "@/generated/prisma/client";
import type { Tx } from "./db";

/**
 * Checks shared by every flow that could destroy or undo evidence (src/server/legal.ts): is this data under an active legal
 * hold, is this content under an active emergency takedown? Kept apart from legal.ts so dsa.ts, moderation.ts and
 * account-deletion.ts can use them without an import cycle. The retention purge applies the same holds in SQL
 * (src/server/retention.ts, `heldBy`). Mirrored in Rust (rust/crates/moderation/src/legal.rs).
 */
type Db = Pick<Tx, "legalHold" | "photo" | "series" | "takedown" | "user">;

const active = (entityType: HoldEntity, entityId: string) => ({ entityType, entityId, endedAt: null });

/** An account is held as a whole (USER), or through its e-mail address (EMAIL). */
export async function isUserHeld(db: Db, userId: string) {
  const u = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  return (await db.legalHold.count({ where: { OR: [active("USER", userId), ...(u ? [active("EMAIL", u.email.toLowerCase())] : [])] } })) > 0;
}

/** A collection is held itself, or through its creator's account. */
export async function isSeriesHeld(db: Db, seriesId: string) {
  if ((await db.legalHold.count({ where: active("SERIES", seriesId) })) > 0) return true;
  const s = await db.series.findUnique({ where: { id: seriesId }, select: { creator: { select: { userId: true } } } });
  return !!s && isUserHeld(db, s.creator.userId);
}

/** A photo is held itself, or through its collection or its creator's account. */
export async function isPhotoHeld(db: Db, photoId: string) {
  if ((await db.legalHold.count({ where: active("PHOTO", photoId) })) > 0) return true;
  const p = await db.photo.findUnique({ where: { id: photoId }, select: { seriesId: true } });
  return !!p && isSeriesHeld(db, p.seriesId);
}

/** A message is held itself, through its conversation, or through either side's account. */
export async function messageHeld(db: Db & Pick<Tx, "message">, messageId: string) {
  const m = await db.message.findUnique({ where: { id: messageId }, select: { senderId: true, conversationId: true, conversation: { select: { userId: true, creator: { select: { userId: true } } } } } });
  if (!m) return false;
  if ((await db.legalHold.count({ where: { OR: [active("MESSAGE", messageId), active("CONVERSATION", m.conversationId)] } })) > 0) return true;
  for (const u of new Set([m.senderId, m.conversation.userId, m.conversation.creator.userId])) if (await isUserHeld(db, u)) return true;
  return false;
}

/** What other members' exports and histories show instead of the title of a photo taken down. */
export const REMOVED_TITLE = "[removed]";

/**
 * A predicate telling whether a photo is under an active emergency takedown (itself, or its collection), for the paths that
 * list photos by title to members (exports, history): they show `REMOVED_TITLE` instead.
 */
export async function takenDownPhoto(db: Pick<Tx, "takedown">) {
  const ids = new Set((await db.takedown.findMany({ where: { targetType: "PHOTO", liftedAt: null }, select: { targetId: true } })).map((t) => t.targetId));
  return (p: { id: string; series: { takenDownAt: Date | null } }) => ids.has(p.id) || p.series.takenDownAt !== null;
}

/** The label of a photo as a member may see it: number and title, or the title replaced when it was taken down. */
export function shownPhoto(isTakenDown: (p: { id: string; series: { takenDownAt: Date | null } }) => boolean, p: { id: string; number: number; title: string; series: { takenDownAt: Date | null } }) {
  return { number: p.number, title: isTakenDown(p) ? REMOVED_TITLE : p.title };
}

/**
 * Is this content under an active emergency takedown (itself, its collection, or its creator's account)? Nothing may show it
 * again (restore, dismiss, complaint reversal, unban) until the takedown is lifted.
 */
export async function underTakedown(db: Db, kind: "photo" | "series" | "user", id: string): Promise<boolean> {
  if (kind === "user") return !!(await db.user.findUnique({ where: { id }, select: { takenDownAt: true } }))?.takenDownAt;
  if (kind === "series") {
    const s = await db.series.findUnique({ where: { id }, select: { takenDownAt: true, creator: { select: { user: { select: { takenDownAt: true } } } } } });
    return !!s && (!!s.takenDownAt || !!s.creator.user.takenDownAt);
  }
  if ((await db.takedown.count({ where: { targetType: "PHOTO", targetId: id, liftedAt: null } })) > 0) return true;
  const p = await db.photo.findUnique({ where: { id }, select: { seriesId: true } });
  return !!p && underTakedown(db, "series", p.seriesId);
}
