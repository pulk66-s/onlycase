import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { verifySeed } from "@/server/seeds";

export const GET = handle(async (_req, ctx: RouteContext<"/api/fairness/seeds/[id]/verify">) => {
  const { id } = await ctx.params;
  const user = await requireUser();
  return Response.json(await verifySeed(user.id, id));
});
