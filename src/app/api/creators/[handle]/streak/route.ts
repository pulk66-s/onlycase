import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { checkInStreak } from "@/server/streaks";

/** Today's check-in on the creator's page: extends the streak and grants the goals it reaches. Idempotent within a day. */
export const POST = handle(async (_req, ctx: RouteContext<"/api/creators/[handle]/streak">) => {
  await requireFlag("streaks");
  const user = await requireUser();
  await rateLimit(`streak-checkin:${user.id}`, 60, 60_000);
  return Response.json(await checkInStreak(user.id, (await ctx.params).handle));
});
