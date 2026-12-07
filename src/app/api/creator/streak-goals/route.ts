import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { createStreakGoal } from "@/server/streaks";
import { readJson } from "@/server/request-body";

const body = z.object({ caseId: z.string().max(64), days: z.number().int(), rewardCases: z.number().int(), repeat: z.boolean() });

/** Creates a streak goal: N days in a row on the creator's page → free cases of one of their drops. */
export const POST = handle(async (req) => {
  const user = await requireUser();
  const goal = await createStreakGoal(user.id, body.parse(await readJson(req)));
  return Response.json({ id: goal.id });
});
