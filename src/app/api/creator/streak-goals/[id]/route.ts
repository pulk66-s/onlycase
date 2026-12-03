import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { deleteStreakGoal, updateStreakGoal } from "@/server/streaks";
import { readJson } from "@/server/request-body";

const body = z.object({
  days: z.number().int().optional(),
  rewardCases: z.number().int().optional(),
  repeat: z.boolean().optional(),
  active: z.boolean().optional(),
});

/** Edits a streak goal (rewards already earned are kept) or withdraws / reopens it with `active`. */
export const PATCH = handle(async (req, ctx: RouteContext<"/api/creator/streak-goals/[id]">) => {
  const user = await requireUser();
  await updateStreakGoal(user.id, (await ctx.params).id, body.parse(await readJson(req)));
  return Response.json({ ok: true });
});

export const DELETE = handle(async (_req, ctx: RouteContext<"/api/creator/streak-goals/[id]">) => {
  const user = await requireUser();
  await deleteStreakGoal(user.id, (await ctx.params).id);
  return Response.json({ ok: true });
});
