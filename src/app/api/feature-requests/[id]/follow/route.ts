import { z } from "zod";
import { requireUser } from "@/server/auth";
import { followFeatureRequest } from "@/server/feature-requests";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { mayModerate } from "@/server/super-admin";
import { readJson } from "@/server/request-body";

const body = z.object({ following: z.boolean() });

/** Follows a request (an email for each new comment or status) or stops following it. */
export const POST = handle(async (req, ctx: RouteContext<"/api/feature-requests/[id]/follow">) => {
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("featureRequests");
  const { following } = body.parse(await readJson(req));
  return Response.json(await followFeatureRequest(user.id, (await ctx.params).id, following));
});
