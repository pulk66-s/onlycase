import { z } from "zod";
import { requireUser } from "@/server/auth";
import { createCase } from "@/server/creator";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const pity = z.object({ topHard: z.number().int().nullable(), guaranteeEvery: z.number().int().nullable(), guaranteeFrom: z.number().int() });
const rates = z.array(z.number()).min(2).max(7);
const body = z.object({ name: z.string().max(120), priceCents: z.number().int(), bundlePriceCents: z.number().int(), rates: rates.optional(), pity: pity.optional() });

export const POST = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/cases">) => {
  const user = await requireUser();
  const c = await createCase(user.id, (await ctx.params).id, body.parse(await readJson(req)));
  return Response.json({ id: c.id, slug: c.slug });
});
