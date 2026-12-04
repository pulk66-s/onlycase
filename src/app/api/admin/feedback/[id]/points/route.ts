import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { rateFeedback } from "@/server/beta-score";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const body = z.object({ points: z.number().int().min(0) });

/** Rates a bug report or an idea: the beta points its author earns (0 takes them back). Rating it marks it handled. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/feedback/[id]/points">) => {
  const admin = await requireAdmin();
  await rateFeedback(admin.id, (await ctx.params).id, body.parse(await readJson(req)).points);
  return Response.json({ ok: true });
});
