import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { changeUsername } from "@/server/profile";
import { readJson } from "@/server/request-body";

const body = z.object({ username: z.string().max(40) });

export const PUT = handle(async (req) => {
  const user = await requireUser();
  return Response.json(await changeUsername(user.id, body.parse(await readJson(req)).username.trim()));
});
