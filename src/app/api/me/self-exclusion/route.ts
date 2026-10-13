import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { selfExclude } from "@/server/profile";

const body = z.object({ days: z.number().int() });

export const POST = handle(async (req) => {
  const user = await requireUser();
  const { days } = body.parse(await req.json());
  return Response.json(await selfExclude(user.id, days));
});
