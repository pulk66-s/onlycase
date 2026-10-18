import { requireAdmin } from "@/server/auth";
import { adminBetaPoints } from "@/server/beta-score";
import { handle } from "@/server/http";

/** Every row of a member's beta score: what it rewards and who validated it. */
export const GET = handle(async (_req, ctx: RouteContext<"/api/admin/beta-score/[id]">) => {
  await requireAdmin();
  return Response.json(await adminBetaPoints((await ctx.params).id));
});
