import { z } from "zod";
import { requireUser } from "@/server/auth";
import { createSeries } from "@/server/creator";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const body = z.object({ title: z.string().max(120), description: z.string().max(1000).nullish() });

export const POST = handle(async (req) => {
  await requireFlag("studio");
  const user = await requireUser();
  const s = await createSeries(user.id, body.parse(await readJson(req)));
  return Response.json({ id: s.id, slug: s.slug });
});
