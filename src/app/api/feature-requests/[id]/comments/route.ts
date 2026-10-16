import { z } from "zod";
import { requireUser } from "@/server/auth";
import { addFeatureComment, listFeatureComments, MAX_COMMENT } from "@/server/feature-requests";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { mayModerate } from "@/server/super-admin";

const body = z.object({ body: z.string().max(MAX_COMMENT) });

/** The discussion under a request. Admins still see it while the feature is off. */
export const GET = handle(async (_req, ctx: RouteContext<"/api/feature-requests/[id]/comments">) => {
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("featureRequests");
  return Response.json({ comments: await listFeatureComments(user, (await ctx.params).id) });
});

/** A member gives their opinion on a request. */
export const POST = handle(async (req, ctx: RouteContext<"/api/feature-requests/[id]/comments">) => {
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("featureRequests");
  await rateLimit(`feature-comment:${user.id}`, 30, 3_600_000);
  return Response.json(await addFeatureComment(user.id, (await ctx.params).id, body.parse(await req.json())));
});
