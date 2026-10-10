import { handle } from "@/server/http";
import { getCaseStats } from "@/server/stats";

export const GET = handle(async (_req, ctx: RouteContext<"/api/cases/[slug]/stats">) => {
  const { slug } = await ctx.params;
  return Response.json(await getCaseStats(slug));
});
