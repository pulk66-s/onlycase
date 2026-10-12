import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { getReportContext } from "@/server/message-safety";

/** The messages around a reported one. A POST because it has a side effect: the access to private messages is journaled. */
export const POST = handle(async (_req, ctx: RouteContext<"/api/admin/message-reports/[id]/context">) => {
  const admin = await requireAdmin();
  return Response.json(await getReportContext(admin.id, (await ctx.params).id));
});
