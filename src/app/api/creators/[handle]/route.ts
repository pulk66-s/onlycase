import { requireUser } from "@/server/auth";
import { getCreatorPublic } from "@/server/creator";
import { isEnabled } from "@/server/flags";
import { handle } from "@/server/http";
import { getCreatorStreak } from "@/server/streaks";
import { listPublicPlans } from "@/server/subscriptions";

export const GET = handle(async (_req, ctx: RouteContext<"/api/creators/[handle]">) => {
  const user = await requireUser();
  const { creatorId, ...creator } = await getCreatorPublic((await ctx.params).handle);
  const [plans, streak] = await Promise.all([
    listPublicPlans({ creatorId }),
    isEnabled("streaks").then((on) => (on ? getCreatorStreak(creatorId, user.id) : null)),
  ]);
  return Response.json({ ...creator, plans, streak });
});
