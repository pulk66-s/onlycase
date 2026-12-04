import { z } from "zod";
import { requireUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { limitOpenings } from "@/server/ratelimit";
import { openFromSubscription } from "@/server/subscriptions";
import { readJson } from "@/server/request-body";

const body = z.object({ quantity: z.number().int().min(1).max(10) });

/**
 * Opens cases credited by the subscription. The Idempotency-Key header is required, as for a purchase:
 * a replay returns the same draws without using more credits.
 */
export const POST = handle(async (req, ctx: RouteContext<"/api/subscriptions/[id]/open">) => {
  await requireFlag("purchases");
  const user = await requireUser();
  await limitOpenings(user.id);
  const idempotencyKey = req.headers.get("idempotency-key");
  if (!idempotencyKey) throw new AppError("IDEMPOTENCY_CONFLICT", "Missing Idempotency-Key header");
  const { quantity } = body.parse(await readJson(req));
  return Response.json(await openFromSubscription(user.id, (await ctx.params).id, quantity, idempotencyKey));
});
