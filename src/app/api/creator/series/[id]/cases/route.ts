import { z } from "zod";
import { requireUser } from "@/server/auth";
import { createCase } from "@/server/creator";
import { handle } from "@/server/http";

const body = z.object({ name: z.string().max(120), priceCents: z.number().int(), bundlePriceCents: z.number().int() });

export const POST = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/cases">) => {
  const user = await requireUser();
  const c = await createCase(user.id, (await ctx.params).id, body.parse(await req.json()));
  return Response.json({ id: c.id, slug: c.slug });
});
