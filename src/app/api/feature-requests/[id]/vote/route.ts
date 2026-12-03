import { z } from "zod";
import { requireUser } from "@/server/auth";
import { voteFeatureRequest } from "@/server/feature-requests";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { mayModerate } from "@/server/super-admin";
import { readJson } from "@/server/request-body";

const body = z.object({ value: z.union([z.literal(-1), z.literal(0), z.literal(1)]) });

/** Votes a request up (1) or down (-1), or takes the vote back (0). Returns the new score. */
export const POST = handle(async (req, ctx: RouteContext<"/api/feature-requests/[id]/vote">) => {
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("featureRequests");
  await rateLimit(`feature-vote:${user.id}`, 300, 3_600_000);
  const { value } = body.parse(await readJson(req));
  return Response.json(await voteFeatureRequest(user.id, (await ctx.params).id, value));
});
