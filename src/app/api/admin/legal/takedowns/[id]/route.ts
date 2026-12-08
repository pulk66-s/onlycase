import { z } from "zod";
import { requireAdmin, requireRequisitionAccess } from "@/server/auth";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";
import { liftTakedown, sendDeferredStatement } from "@/server/legal";

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("lift"), note: z.string().max(300) }),
  z.object({ action: z.literal("send_statement") }),
]);

/**
 * `send_statement`: sends the statement of reasons held back by confidentiality (any moderator). `lift`: ends the takedown
 * (super admin only; nothing is shown again by itself).
 */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/legal/takedowns/[id]">) => {
  const { id } = await ctx.params;
  const admin = await requireAdmin();
  const input = body.parse(await readJson(req));
  if (input.action === "send_statement") await sendDeferredStatement(admin.id, id);
  else await liftTakedown((await requireRequisitionAccess()).id, id, input.note);
  return Response.json({ ok: true });
});
