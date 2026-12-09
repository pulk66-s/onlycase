import { requireRequisitionAccess } from "@/server/auth";
import { handle } from "@/server/http";
import { exportRequisition } from "@/server/legal";

/**
 * Builds and downloads the data package for the authority (one JSON file). Its SHA-256 (also in `X-Content-SHA256`) and the
 * time are recorded in the register, and the export is journaled. POST: it records something (super admin).
 */
export const POST = handle(async (_req, ctx: RouteContext<"/api/admin/requisitions/[id]/export">) => {
  const admin = await requireRequisitionAccess();
  const out = await exportRequisition(admin.id, (await ctx.params).id);
  return new Response(new Uint8Array(out.bytes), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${out.fileName}"`,
      "X-Content-SHA256": out.sha256,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
