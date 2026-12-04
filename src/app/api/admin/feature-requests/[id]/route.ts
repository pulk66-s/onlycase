import { z } from "zod";
import { requireAdminWriter } from "@/server/api-tokens";
import { requireAdmin } from "@/server/auth";
import { clientOf } from "@/server/connection-log";
import { deleteFeatureRequest, FEATURE_STATUSES, MAX_RESPONSE, updateFeatureRequest } from "@/server/feature-requests";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const body = z.object({ status: z.enum(FEATURE_STATUSES), response: z.string().max(MAX_RESPONSE).nullish() });

/** Accepts, turns down, or moves a feature request to another development step; the answer is shown on the board.
 * Session or `Bearer oc_pat_…` (admin:write); without `response` the current answer is kept, `null` clears it. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/feature-requests/[id]">) => {
  const admin = await requireAdminWriter(req.headers.get("authorization"), requireAdmin, clientOf(req));
  await updateFeatureRequest(admin.id, (await ctx.params).id, body.parse(await readJson(req)));
  return Response.json({ ok: true });
});

/** Removes a request (spam, duplicate) with its files. */
export const DELETE = handle(async (_req, ctx: RouteContext<"/api/admin/feature-requests/[id]">) => {
  await requireAdmin();
  await deleteFeatureRequest((await ctx.params).id);
  return Response.json({ ok: true });
});
