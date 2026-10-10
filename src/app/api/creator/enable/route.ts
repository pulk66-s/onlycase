import { z } from "zod";
import { requireUser } from "@/server/auth";
import { enableCreator } from "@/server/creator";
import { handle } from "@/server/http";

const body = z.object({ handle: z.string().max(40), displayName: z.string().max(80), bio: z.string().max(400).nullish(), acceptTerms: z.boolean() });

export const POST = handle(async (req) => {
  const user = await requireUser();
  await enableCreator(user.id, body.parse(await req.json()));
  return Response.json({ ok: true });
});
