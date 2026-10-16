import { requireUser } from "@/server/auth";
import { deleteFeatureComment } from "@/server/feature-requests";
import { handle } from "@/server/http";

/** Deletes a comment: its author, or an admin. */
export const DELETE = handle(async (_req, ctx: RouteContext<"/api/feature-requests/comments/[id]">) => {
  const user = await requireUser();
  await deleteFeatureComment(user, (await ctx.params).id);
  return Response.json({ ok: true });
});
