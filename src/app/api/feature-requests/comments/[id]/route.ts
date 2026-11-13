import { requireUser } from "@/server/auth";
import { deleteFeatureComment } from "@/server/feature-requests";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { mayModerate } from "@/server/super-admin";

/** Removes a comment: its author, or a moderator. The replies stay, under a "[deleted]" placeholder. */
export const DELETE = handle(async (_req, ctx: RouteContext<"/api/feature-requests/comments/[id]">) => {
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("featureRequests");
  await deleteFeatureComment(user, (await ctx.params).id);
  return Response.json({ ok: true });
});
