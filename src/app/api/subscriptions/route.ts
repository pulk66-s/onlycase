import { z } from "zod";
import { requireUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { checkoutSubscription, paymentProviderName } from "@/server/payments";
import { subscribe } from "@/server/subscriptions";

const body = z.object({ planId: z.string().max(64) });

/**
 * Subscribes to a creator's plan and pays its first period. The Idempotency-Key header is required:
 * replaying the same request never charges twice.
 */
export const POST = handle(async (req) => {
  await requireFlag("purchases");
  const user = await requireUser();
  const idempotencyKey = req.headers.get("idempotency-key");
  if (!idempotencyKey) throw new AppError("IDEMPOTENCY_CONFLICT", "Missing Idempotency-Key header");
  const { planId } = body.parse(await req.json());
  const period = await subscribe({ userId: user.id, planId, idempotencyKey, provider: paymentProviderName() });
  if (period.status === "FULFILLED") return Response.json({ subscriptionId: period.subscriptionId });
  const result = await checkoutSubscription(period);
  return result.kind === "paid"
    ? Response.json({ subscriptionId: period.subscriptionId })
    : Response.json({ redirectUrl: result.url }, { status: 202 });
});
