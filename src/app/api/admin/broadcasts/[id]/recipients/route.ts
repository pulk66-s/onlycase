import { requireSuperAdmin } from "@/server/auth";
import { broadcastRecipients } from "@/server/broadcasts";
import { handle } from "@/server/http";

/** Who one broadcast was sent to, and whether each copy left. Super admin only. */
export const GET = handle(async (_req, ctx: RouteContext<"/api/admin/broadcasts/[id]/recipients">) => {
  await requireSuperAdmin();
  const { id } = await ctx.params;
  return Response.json({ recipients: await broadcastRecipients(id) });
});
