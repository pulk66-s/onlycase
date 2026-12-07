import { z } from "zod";
import { requireUser } from "@/server/auth";
import { enableCreator } from "@/server/creator";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const body = z.object({ handle: z.string().max(40), displayName: z.string().max(80), bio: z.string().max(400).nullish(), acceptTerms: z.boolean() });

export const POST = handle(async (req) => {
  await requireFlag("studio");
  const user = await requireUser();
  await enableCreator(user.id, body.parse(await readJson(req)));
  return Response.json({ ok: true });
});
