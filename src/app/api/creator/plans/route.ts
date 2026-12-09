import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { createPlan } from "@/server/subscriptions";
import { readJson } from "@/server/request-body";

const body = z.object({
  caseId: z.string().max(64),
  name: z.string().max(120),
  description: z.string().max(1000).nullish(),
  priceCents: z.number().int(),
  intervalDays: z.number().int(),
  casesPerInterval: z.number().int(),
});

/** Creates a subscription plan on one of the creator's drops. */
export const POST = handle(async (req) => {
  const user = await requireUser();
  const plan = await createPlan(user.id, body.parse(await readJson(req)));
  return Response.json({ id: plan.id });
});
