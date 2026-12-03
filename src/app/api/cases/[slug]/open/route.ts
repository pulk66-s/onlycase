import { z } from "zod";
import { requireUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { checkout, paymentProviderName } from "@/server/payments";
import { createPurchase } from "@/server/purchases";
import { limitOpenings } from "@/server/ratelimit";
import { readJson } from "@/server/request-body";

const body = z.object({ quantity: z.union([z.literal(1), z.literal(10)]) });

/**
 * Buys and opens 1 or 10 cases. The Idempotency-Key header is required:
 * replaying the same request returns the same result without paying or drawing again.
 */
export const POST = handle(async (req, ctx: RouteContext<"/api/cases/[slug]/open">) => {
  const { slug } = await ctx.params;
  await requireFlag("purchases");
  const user = await requireUser();
  await limitOpenings(user.id);
  const idempotencyKey = req.headers.get("idempotency-key");
  if (!idempotencyKey) throw new AppError("IDEMPOTENCY_CONFLICT", "Missing Idempotency-Key header");
  const { quantity } = body.parse(await readJson(req));

  const purchase = await createPurchase({
    userId: user.id,
    caseSlug: slug,
    quantity,
    idempotencyKey,
    provider: paymentProviderName(),
  });
  const result = await checkout(purchase);
  return result.kind === "fulfilled"
    ? Response.json(result.result)
    : Response.json({ redirectUrl: result.url }, { status: 202 });
});
