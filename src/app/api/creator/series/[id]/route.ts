import { z } from "zod";
import { requireUser } from "@/server/auth";
import { deleteSeries, updateSeries } from "@/server/creator";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const body = z.object({ title: z.string().max(120).optional(), description: z.string().max(1000).nullish(), combatAllowed: z.boolean().optional() });

export const PATCH = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]">) => {
  const user = await requireUser();
  await updateSeries(user.id, (await ctx.params).id, body.parse(await readJson(req)));
  return Response.json({ ok: true });
});

export const DELETE = handle(async (_req, ctx: RouteContext<"/api/creator/series/[id]">) => {
  const user = await requireUser();
  await deleteSeries(user.id, (await ctx.params).id);
  return Response.json({ ok: true });
});
