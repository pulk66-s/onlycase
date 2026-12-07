import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { deletePlan, updatePlan } from "@/server/subscriptions";
import { readJson } from "@/server/request-body";

const body = z.object({
  name: z.string().max(120).optional(),
  description: z.string().max(1000).nullish(),
  priceCents: z.number().int().optional(),
  intervalDays: z.number().int().optional(),
  casesPerInterval: z.number().int().optional(),
  active: z.boolean().optional(),
});

/** Edits a plan (current subscribers keep their terms) or withdraws / reopens it with `active`. */
export const PATCH = handle(async (req, ctx: RouteContext<"/api/creator/plans/[id]">) => {
  const user = await requireUser();
  await updatePlan(user.id, (await ctx.params).id, body.parse(await readJson(req)));
  return Response.json({ ok: true });
});

export const DELETE = handle(async (_req, ctx: RouteContext<"/api/creator/plans/[id]">) => {
  const user = await requireUser();
  await deletePlan(user.id, (await ctx.params).id);
  return Response.json({ ok: true });
});
