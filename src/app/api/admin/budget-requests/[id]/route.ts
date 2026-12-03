import { z } from "zod";
import { requireSuperAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { decideBudgetRequest, MAX_REVIEW_NOTE } from "@/server/test-budget";
import { readJson } from "@/server/request-body";

const body = z.object({ action: z.enum(["approve", "reject"]), note: z.string().max(MAX_REVIEW_NOTE).nullish() });

/** Only the super admin approves or refuses a budget request. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/budget-requests/[id]">) => {
  await requireSuperAdmin();
  const { action, note } = body.parse(await readJson(req));
  const { id } = await ctx.params;
  return Response.json(await decideBudgetRequest(id, action === "approve", note));
});
