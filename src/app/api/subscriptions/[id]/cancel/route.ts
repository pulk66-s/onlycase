import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { cancelSubscription } from "@/server/subscriptions";

/** Stops renewals: the subscription ends with its current period, the cases already credited stay available. */
export const POST = handle(async (_req, ctx: RouteContext<"/api/subscriptions/[id]/cancel">) => {
  const user = await requireUser();
  await cancelSubscription(user.id, (await ctx.params).id);
  return Response.json({ ok: true });
});
