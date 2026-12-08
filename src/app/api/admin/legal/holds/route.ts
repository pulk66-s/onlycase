import { z } from "zod";
import { requireRequisitionAccess } from "@/server/auth";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";
import { HOLD_ENTITIES, listHolds, MAX_REASON, placeHold } from "@/server/legal";

const body = z.object({
  entityType: z.enum(HOLD_ENTITIES),
  ref: z.string().min(1).max(200),
  reason: z.string().max(MAX_REASON),
  requisitionId: z.string().max(40).nullish(),
});

/** `{ items }`: legal holds, active ones first (super admin). */
export const GET = handle(async () => {
  await requireRequisitionAccess();
  return Response.json({ items: await listHolds() });
});

/** Places a legal hold on an account, its connection logs, an address, a photo, a collection, a message or a conversation. */
export const POST = handle(async (req) => {
  const admin = await requireRequisitionAccess();
  return Response.json(await placeHold(admin.id, body.parse(await readJson(req))));
});
