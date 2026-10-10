import { requireUser } from "@/server/auth";
import { getCollection } from "@/server/collection";
import { handle } from "@/server/http";

export const GET = handle(async (_req, ctx: RouteContext<"/api/series/[slug]/collection">) => {
  const { slug } = await ctx.params;
  const user = await requireUser();
  return Response.json(await getCollection(user.id, slug));
});
