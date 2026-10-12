import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { MAX_NOTE, restoreSeries, suspendSeries } from "@/server/moderation";

const body = z.object({ action: z.enum(["suspend", "restore"]), note: z.string().max(MAX_NOTE).nullish() });

export const POST = handle(async (req, ctx: RouteContext<"/api/admin/series/[id]">) => {
  const admin = await requireAdmin();
  const b = body.parse(await req.json());
  const { id } = await ctx.params;
  await (b.action === "suspend" ? suspendSeries(admin.id, id, b.note) : restoreSeries(admin.id, id, b.note));
  return Response.json({ ok: true });
});
