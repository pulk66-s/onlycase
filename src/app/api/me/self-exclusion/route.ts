import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { selfExclude } from "@/server/profile";
import { readJson } from "@/server/request-body";

const body = z.object({ days: z.number().int() });

export const POST = handle(async (req) => {
  const user = await requireUser();
  const { days } = body.parse(await readJson(req));
  return Response.json(await selfExclude(user.id, days));
});
