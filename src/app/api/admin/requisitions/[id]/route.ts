import { requireRequisitionAccess } from "@/server/auth";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";
import { getRequisition, updateRequisition } from "@/server/legal";
import { requisitionBody } from "@/server/legal-input";

/** One requisition with its files, exports, holds and takedowns. Every view is journaled (super admin). */
export const GET = handle(async (_req, ctx: RouteContext<"/api/admin/requisitions/[id]">) => {
  const admin = await requireRequisitionAccess();
  return Response.json(await getRequisition(admin.id, (await ctx.params).id));
});

/** Updates a requisition (answer, date, status, accounts…). */
export const PUT = handle(async (req, ctx: RouteContext<"/api/admin/requisitions/[id]">) => {
  const admin = await requireRequisitionAccess();
  await updateRequisition(admin.id, (await ctx.params).id, requisitionBody.parse(await readJson(req)));
  return Response.json({ ok: true });
});
