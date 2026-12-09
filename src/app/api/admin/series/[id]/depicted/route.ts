import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { listDepictedForModeration } from "@/server/model-releases";

/** Moderators: the people depicted in a collection and their releases (metadata only, never the files). */
export const GET = handle(async (_req, ctx: RouteContext<"/api/admin/series/[id]/depicted">) => {
  await requireAdmin();
  return Response.json({ people: await listDepictedForModeration((await ctx.params).id) }, { headers: { "Cache-Control": "no-store" } });
});
