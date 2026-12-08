import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";
import { emergencyTakedown, MAX_REASON, TAKEDOWN_GROUNDS, TAKEDOWN_TARGETS } from "@/server/legal";

const body = z.object({
  targetType: z.enum(TAKEDOWN_TARGETS),
  ref: z.string().min(1).max(200),
  ground: z.enum(TAKEDOWN_GROUNDS),
  requisitionId: z.string().max(40).nullish(),
  facts: z.string().max(1000),
  note: z.string().max(300).nullish(),
  confidential: z.boolean().optional(),
  confidentialReason: z.string().max(MAX_REASON).nullish(),
  notifyAfter: z.string().max(40).nullish(),
  notifyCondition: z.string().max(MAX_REASON).nullish(),
});

/** Emergency takedown of a photo, a collection or an account (CSAM, or an order recorded in the register). */
export const POST = handle(async (req) => {
  const admin = await requireAdmin();
  return Response.json(await emergencyTakedown(admin.id, body.parse(await readJson(req))));
});
