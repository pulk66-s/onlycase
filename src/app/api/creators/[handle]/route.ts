import { requireUser } from "@/server/auth";
import { getCreatorPublic } from "@/server/creator";
import { handle } from "@/server/http";

export const GET = handle(async (_req, ctx: RouteContext<"/api/creators/[handle]">) => {
  await requireUser();
  return Response.json(await getCreatorPublic((await ctx.params).handle));
});
