import { z } from "zod";
import { decideAccessRequest } from "@/server/access-requests";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const body = z.object({ action: z.enum(["approve", "reject"]) });

export const POST = handle(async (req, ctx: RouteContext<"/api/admin/access-requests/[id]">) => {
  const admin = await requireAdmin();
  const { action } = body.parse(await readJson(req));
  const { id } = await ctx.params;
  return Response.json(await decideAccessRequest(id, action === "approve", admin.id));
});
