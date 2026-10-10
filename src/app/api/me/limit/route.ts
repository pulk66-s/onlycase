import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { setWeeklyLimit } from "@/server/profile";

const body = z.object({ weeklySpendLimitCents: z.number().int().min(0) });

export const PUT = handle(async (req) => {
  const user = await requireUser();
  const { weeklySpendLimitCents } = body.parse(await req.json());
  await setWeeklyLimit(user.id, weeklySpendLimitCents);
  return Response.json({ weeklySpendLimitCents });
});
