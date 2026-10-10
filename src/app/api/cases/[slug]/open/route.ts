import { z } from "zod";
import { requireUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { checkout, paymentProviderName } from "@/server/payments";
import { createPurchase } from "@/server/purchases";

const body = z.object({ quantity: z.union([z.literal(1), z.literal(10)]) });

/**
 * Achète et ouvre 1 ou 10 cases. L'en-tête Idempotency-Key est obligatoire :
 * rejouer la même requête renvoie le même résultat sans repayer ni retirer.
 */
export const POST = handle(async (req, ctx: RouteContext<"/api/cases/[slug]/open">) => {
  const { slug } = await ctx.params;
  const user = await requireUser();
  const idempotencyKey = req.headers.get("idempotency-key");
  if (!idempotencyKey) throw new AppError("IDEMPOTENCY_CONFLICT", "En-tête Idempotency-Key manquant");
  const { quantity } = body.parse(await req.json());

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
