import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { approvePhoto, MAX_NOTE, rejectPhoto, restorePhoto } from "@/server/moderation";
import { readJson, readOptionalJson } from "@/server/request-body";

const body = z.object({ note: z.string().max(MAX_NOTE).nullish() });
const decision = z.object({ action: z.enum(["approve", "reject"]), note: z.string().max(MAX_NOTE).nullish() });

/** Decides on a photo added to a live collection. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/photos/[id]">) => {
  const admin = await requireAdmin();
  const b = decision.parse(await readJson(req));
  await (b.action === "approve" ? approvePhoto : rejectPhoto)(admin.id, (await ctx.params).id, b.note);
  return Response.json({ ok: true });
});

/** Shows a hidden photo again. */
export const DELETE = handle(async (req, ctx: RouteContext<"/api/admin/photos/[id]">) => {
  const admin = await requireAdmin();
  await restorePhoto(admin.id, (await ctx.params).id, body.parse(await readOptionalJson(req)).note);
  return Response.json({ ok: true });
});
