import { z } from "zod";
import { requireUser } from "@/server/auth";
import { deleteCase, updateCase } from "@/server/creator";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const pity = z.object({ topHard: z.number().int().nullable(), guaranteeEvery: z.number().int().nullable(), guaranteeFrom: z.number().int() });
const body = z.object({
  rates: z.array(z.number()).min(2).max(7).optional(),
  pity: pity.optional(),
  name: z.string().max(120).optional(),
  priceCents: z.number().int().optional(),
  bundlePriceCents: z.number().int().optional(),
  active: z.boolean().optional(),
  /** Validated by openingFxSchema in updateCase; null resets to the platform defaults. */
  openingFx: z.unknown().optional(),
});

export const PATCH = handle(async (req, ctx: RouteContext<"/api/creator/cases/[id]">) => {
  const user = await requireUser();
  await updateCase(user.id, (await ctx.params).id, body.parse(await readJson(req)));
  return Response.json({ ok: true });
});

export const DELETE = handle(async (_req, ctx: RouteContext<"/api/creator/cases/[id]">) => {
  const user = await requireUser();
  await deleteCase(user.id, (await ctx.params).id);
  return Response.json({ ok: true });
});
