import { z } from "zod";
import { requireRequisitionAccess } from "@/server/auth";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";
import { liftHold, MAX_REASON } from "@/server/legal";

const body = z.object({ note: z.string().max(MAX_REASON) });

/** Lifts a legal hold: the data returns to its normal retention, and erasures it deferred complete. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/legal/holds/[id]">) => {
  const admin = await requireRequisitionAccess();
  await liftHold(admin.id, (await ctx.params).id, body.parse(await readJson(req)).note);
  return Response.json({ ok: true });
});
