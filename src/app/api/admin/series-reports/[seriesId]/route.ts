import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { MAX_FACTS } from "@/server/dsa";
import { handle } from "@/server/http";
import { decideOnSeries, MAX_NOTE } from "@/server/moderation";
import { readJson } from "@/server/request-body";

const body = z.object({ decision: z.enum(["dismiss", "suspend_series", "ban_creator"]), note: z.string().max(MAX_NOTE).nullish(), facts: z.string().max(MAX_FACTS).nullish() });

/** Settles all the open reports of a collection. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/series-reports/[seriesId]">) => {
  const admin = await requireAdmin();
  const b = body.parse(await readJson(req));
  await decideOnSeries(admin.id, (await ctx.params).seriesId, b.decision, b.note, b.facts);
  return Response.json({ ok: true });
});
