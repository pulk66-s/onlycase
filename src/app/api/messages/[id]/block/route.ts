import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { setBlocked } from "@/server/messages";

/** Blocks the other person of this conversation: nobody can send messages in it any more. */
export const PUT = handle(async (_req, ctx: RouteContext<"/api/messages/[id]/block">) => {
  const user = await requireUser();
  return Response.json(await setBlocked(user.id, (await ctx.params).id, true));
});

export const DELETE = handle(async (_req, ctx: RouteContext<"/api/messages/[id]/block">) => {
  const user = await requireUser();
  return Response.json(await setBlocked(user.id, (await ctx.params).id, false));
});
