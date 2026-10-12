import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { MAX_NOTE, restorePhoto } from "@/server/moderation";

const body = z.object({ note: z.string().max(MAX_NOTE).nullish() });

/** Shows a hidden photo again. */
export const DELETE = handle(async (req, ctx: RouteContext<"/api/admin/photos/[id]">) => {
  const admin = await requireAdmin();
  await restorePhoto(admin.id, (await ctx.params).id, body.parse(await req.json().catch(() => ({}))).note);
  return Response.json({ ok: true });
});
