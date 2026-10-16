import { requireUser } from "@/server/auth";
import { craftCase } from "@/server/craft";
import { AppError } from "@/server/errors";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { limitOpenings } from "@/server/ratelimit";

/**
 * Crafts a case: spends the collection's shards to open it once for free.
 * The Idempotency-Key header is required, as for a purchase: a replay returns the same draw without spending again.
 */
export const POST = handle(async (req, ctx: RouteContext<"/api/cases/[slug]/craft">) => {
  const { slug } = await ctx.params;
  await requireFlag("craft");
  const user = await requireUser();
  await limitOpenings(user.id);
  const idempotencyKey = req.headers.get("idempotency-key");
  if (!idempotencyKey) throw new AppError("IDEMPOTENCY_CONFLICT", "Missing Idempotency-Key header");
  return Response.json(await craftCase(user.id, slug, idempotencyKey));
});
