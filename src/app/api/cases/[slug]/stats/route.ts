import { getCurrentUser } from "@/server/auth";
import { handle } from "@/server/http";
import { getCaseStats } from "@/server/stats";

/** Public odds of a case (signed out too); a case in review only for its creator and the moderators. */
export const GET = handle(async (_req, ctx: RouteContext<"/api/cases/[slug]/stats">) => {
  const { slug } = await ctx.params;
  return Response.json(await getCaseStats(slug, await getCurrentUser()));
});
