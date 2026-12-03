import { z } from "zod";
import { requireUser } from "@/server/auth";
import { addFeatureComment, listFeatureComments, MAX_COMMENT } from "@/server/feature-requests";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { mayModerate } from "@/server/super-admin";
import { readJson } from "@/server/request-body";

const body = z.object({ body: z.string().max(MAX_COMMENT), parentId: z.string().max(64).nullish() });

/** The request's discussion, oldest first; replies carry their parent's id. */
export const GET = handle(async (_req, ctx: RouteContext<"/api/feature-requests/[id]/comments">) => {
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("featureRequests");
  return Response.json({ comments: await listFeatureComments(user, (await ctx.params).id) });
});

/** Comments on the request (or replies to `parentId`). Its followers are emailed. */
export const POST = handle(async (req, ctx: RouteContext<"/api/feature-requests/[id]/comments">) => {
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("featureRequests");
  await rateLimit(`feature-comment:${user.id}`, 30, 3_600_000);
  return Response.json(await addFeatureComment(user.id, (await ctx.params).id, body.parse(await readJson(req))));
});
