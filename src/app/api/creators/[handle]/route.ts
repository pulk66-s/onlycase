import { requireUser } from "@/server/auth";
import { getCreatorPublic } from "@/server/creator";
import { handle } from "@/server/http";
import { listPublicPlans } from "@/server/subscriptions";

export const GET = handle(async (_req, ctx: RouteContext<"/api/creators/[handle]">) => {
  await requireUser();
  const { creatorId, ...creator } = await getCreatorPublic((await ctx.params).handle);
  return Response.json({ ...creator, plans: await listPublicPlans({ creatorId }) });
});
