import { z } from "zod";
import { requireUser } from "@/server/auth";
import { createSeries } from "@/server/creator";
import { handle } from "@/server/http";

const body = z.object({ title: z.string().max(120), description: z.string().max(1000).nullish() });

export const POST = handle(async (req) => {
  const user = await requireUser();
  const s = await createSeries(user.id, body.parse(await req.json()));
  return Response.json({ id: s.id, slug: s.slug });
});
