import { z } from "zod";
import { requireUser } from "@/server/auth";
import { voteFeatureRequest } from "@/server/feature-requests";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";

const body = z.object({ vote: z.boolean() });

/** Upvotes a request (`{ vote: true }`) or withdraws the upvote (`{ vote: false }`). Returns the new count. */
export const POST = handle(async (req, ctx: RouteContext<"/api/feature-requests/[id]/vote">) => {
  await requireFlag("featureRequests");
  const user = await requireUser();
  await rateLimit(`feature-vote:${user.id}`, 120, 3_600_000);
  const { vote } = body.parse(await req.json());
  return Response.json(await voteFeatureRequest(user.id, (await ctx.params).id, vote));
});
