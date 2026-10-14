import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { resumeSubscription } from "@/server/subscriptions";

/** Undoes a cancellation before the current period ends. */
export const POST = handle(async (_req, ctx: RouteContext<"/api/subscriptions/[id]/resume">) => {
  const user = await requireUser();
  await resumeSubscription(user.id, (await ctx.params).id);
  return Response.json({ ok: true });
});
