import { requireRequisitionAccess } from "@/server/auth";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";
import { createRequisition, listRequisitions } from "@/server/legal";
import { requisitionBody } from "@/server/legal-input";

/** `{ items }`: the register of requisitions and orders, latest first (super admin). */
export const GET = handle(async () => {
  const admin = await requireRequisitionAccess();
  return Response.json({ items: await listRequisitions(admin.id) });
});

/** Records a requisition; the accounts it names are put under a legal hold. */
export const POST = handle(async (req) => {
  const admin = await requireRequisitionAccess();
  return Response.json(await createRequisition(admin.id, requisitionBody.parse(await readJson(req))));
});
