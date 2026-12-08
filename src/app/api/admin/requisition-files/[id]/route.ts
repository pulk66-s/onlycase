import { requireRequisitionAccess } from "@/server/auth";
import { handle } from "@/server/http";
import { requisitionFile } from "@/server/legal";
import { legalContentType } from "@/server/storage";

/** A file of the register: always downloaded, never rendered; every download is journaled (super admin). */
export const GET = handle(async (_req, ctx: RouteContext<"/api/admin/requisition-files/[id]">) => {
  const admin = await requireRequisitionAccess();
  const f = await requisitionFile(admin.id, (await ctx.params).id);
  const ascii = f.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return new Response(new Uint8Array(f.data), {
    headers: {
      "Content-Type": legalContentType(f.key),
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
