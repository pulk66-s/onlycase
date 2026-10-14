import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { approveAccess, rejectAccess } from "@/server/beta";
import { handle } from "@/server/http";

const body = z.object({ action: z.enum(["approve", "reject"]), note: z.string().max(300).nullish() });

/** Approves a request (emails the invitation, or sends it again) or turns it down. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/access/[id]">) => {
  const admin = await requireAdmin();
  const { id } = await ctx.params;
  const { action, note } = body.parse(await req.json());
  if (action === "approve") await approveAccess(admin.id, id);
  else await rejectAccess(admin.id, id, note);
  return Response.json({ ok: true });
});
