import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { decideOnComplaint, MAX_FACTS } from "@/server/dsa";
import { readJson } from "@/server/request-body";
import { handle } from "@/server/http";

const body = z.object({ outcome: z.enum(["UPHELD", "REVERSED"]), note: z.string().max(MAX_FACTS) });

/** Upholds or reverses the contested decision; the complainant is told. `restored: false`: a reversal could not undo everything. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/complaints/[id]">) => {
  const admin = await requireAdmin();
  const r = await decideOnComplaint(admin.id, (await ctx.params).id, body.parse(await readJson(req)));
  return Response.json({ ok: true, restored: r.restored });
});
