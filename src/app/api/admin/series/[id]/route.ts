import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { approveSeries, MAX_NOTE, rejectSeries, restoreSeries, suspendSeries } from "@/server/moderation";
import { readJson } from "@/server/request-body";

const body = z.object({ action: z.enum(["suspend", "restore", "approve", "reject"]), note: z.string().max(MAX_NOTE).nullish() });

export const POST = handle(async (req, ctx: RouteContext<"/api/admin/series/[id]">) => {
  const admin = await requireAdmin();
  const b = body.parse(await readJson(req));
  const { id } = await ctx.params;
  const actions = { suspend: suspendSeries, restore: restoreSeries, approve: approveSeries, reject: rejectSeries };
  await actions[b.action](admin.id, id, b.note);
  return Response.json({ ok: true });
});
