import { z } from "zod";
import { requireAdminWriter } from "@/server/api-tokens";
import { requireAdmin } from "@/server/auth";
import { setFeedbackStatus } from "@/server/beta";
import { clientOf } from "@/server/connection-log";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const body = z.object({ status: z.enum(["OPEN", "RESOLVED"]) });

/** Marks feedback as handled, or reopens it. Session or `Bearer oc_pat_…` (admin:write). */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/feedback/[id]">) => {
  const admin = await requireAdminWriter(req.headers.get("authorization"), requireAdmin, clientOf(req));
  await setFeedbackStatus(admin.id, (await ctx.params).id, body.parse(await readJson(req)).status);
  return Response.json({ ok: true });
});
