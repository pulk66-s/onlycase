import { z } from "zod";
import { requireUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { checkoutSubscription, paymentProviderName } from "@/server/payments";
import { rateLimit } from "@/server/ratelimit";
import { subscribe } from "@/server/subscriptions";
import { readJson } from "@/server/request-body";

const body = z.object({ planId: z.string().max(64) });

/**
 * Subscribes to a creator's plan and pays its first period. The Idempotency-Key header is required:
 * replaying the same request never charges twice.
 */
export const POST = handle(async (req) => {
  await requireFlag("purchases");
  const user = await requireUser();
  await rateLimit(`subscribe:${user.id}`, 20, 3_600_000);
  const idempotencyKey = req.headers.get("idempotency-key");
  if (!idempotencyKey) throw new AppError("IDEMPOTENCY_CONFLICT", "Missing Idempotency-Key header");
  const { planId } = body.parse(await readJson(req));
  const period = await subscribe({ userId: user.id, planId, idempotencyKey, provider: paymentProviderName() });
  if (period.status === "FULFILLED") return Response.json({ subscriptionId: period.subscriptionId });
  const result = await checkoutSubscription(period);
  return result.kind === "paid"
    ? Response.json({ subscriptionId: period.subscriptionId })
    : Response.json({ redirectUrl: result.url }, { status: 202 });
});
