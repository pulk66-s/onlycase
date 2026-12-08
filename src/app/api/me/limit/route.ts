import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { setWeeklyLimit } from "@/server/profile";
import { readJson } from "@/server/request-body";

const body = z.object({ weeklySpendLimitCents: z.number().int().min(0) });

export const PUT = handle(async (req) => {
  const user = await requireUser();
  const { weeklySpendLimitCents } = body.parse(await readJson(req));
  return Response.json(await setWeeklyLimit(user.id, weeklySpendLimitCents));
});
