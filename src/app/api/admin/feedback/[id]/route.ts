import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { setFeedbackStatus } from "@/server/beta";
import { handle } from "@/server/http";

const body = z.object({ status: z.enum(["OPEN", "RESOLVED"]) });

/** Marks feedback as handled, or reopens it. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/feedback/[id]">) => {
  const admin = await requireAdmin();
  await setFeedbackStatus(admin.id, (await ctx.params).id, body.parse(await req.json()).status);
  return Response.json({ ok: true });
});
