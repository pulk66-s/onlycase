import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { deleteFeatureRequest, FEATURE_STATUSES, MAX_RESPONSE, updateFeatureRequest } from "@/server/feature-requests";
import { handle } from "@/server/http";

const body = z.object({ status: z.enum(FEATURE_STATUSES), response: z.string().max(MAX_RESPONSE).nullish() });

/** Accepts, turns down, or moves a feature request to another development step; the answer is shown on the board. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/feature-requests/[id]">) => {
  const admin = await requireAdmin();
  await updateFeatureRequest(admin.id, (await ctx.params).id, body.parse(await req.json()));
  return Response.json({ ok: true });
});

/** Removes a request (spam, duplicate) with its files. */
export const DELETE = handle(async (_req, ctx: RouteContext<"/api/admin/feature-requests/[id]">) => {
  await requireAdmin();
  await deleteFeatureRequest((await ctx.params).id);
  return Response.json({ ok: true });
});
