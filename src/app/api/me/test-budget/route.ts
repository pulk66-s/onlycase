import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { getTestBudget, requestTestBudget } from "@/server/test-budget";
import { readJson } from "@/server/request-body";

const body = z.object({ amountCents: z.number().int(), justification: z.string() });

export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json(await getTestBudget(user.id));
});

/** Asks the super admin for play money (TEST_BUDGET=1 only). */
export const POST = handle(async (req) => {
  const user = await requireUser();
  const { amountCents, justification } = body.parse(await readJson(req));
  await requestTestBudget(user.id, amountCents, justification);
  return Response.json(await getTestBudget(user.id), { status: 201 });
});
