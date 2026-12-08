import { mayModerate } from "./super-admin";

/** A signed-in member, or null when signed out. */
export type ReviewViewer = { id: string; email: string; role: string } | null;

/**
 * A collection submitted for review (IN_REVIEW) has not been approved yet: its case page, odds, collection page, cover and
 * favourites are reachable only by its creator and the moderators reviewing it, so a shared link can't get around the review.
 * Drafts keep each caller's own rule (hidden from everyone on the case page, shown to its creator on the cover).
 * `viewer`: the signed-in member (null when signed out); a bare id when the caller only knows who it is (no moderator access).
 */
export function hiddenInReview(status: string, creatorUserId: string, viewer: ReviewViewer | string) {
  if (status !== "IN_REVIEW") return false;
  if (viewer === null) return true;
  if (typeof viewer === "string") return viewer !== creatorUserId;
  return viewer.id !== creatorUserId && !mayModerate(viewer);
}
