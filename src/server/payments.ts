import type { FulfillResult } from "./draw";
import { AppError } from "./errors";
import { confirmPayment } from "./purchases";

export type CheckoutResult =
  | { kind: "fulfilled"; result: FulfillResult }
  /** Prestataire réel : l'utilisateur est redirigé, les tirages arrivent via le webhook. */
  | { kind: "redirect"; url: string };

export function paymentProviderName(): string {
  const name = process.env.PAYMENT_PROVIDER;
  if (name === "mock" && process.env.NODE_ENV !== "production") return "mock";
  throw new AppError("PAYMENT_PROVIDER_UNAVAILABLE", "Aucun prestataire de paiement configuré");
}

/**
 * Démarre le paiement d'un achat. Seul le prestataire "mock" existe pour l'instant :
 * il valide immédiatement le paiement (développement et tests uniquement).
 * TODO: intégrer le prestataire adulte retenu (CCBill, Segpay, Verotel…) + son webhook.
 */
export async function checkout(purchase: { id: string; provider: string }): Promise<CheckoutResult> {
  if (purchase.provider === "mock" && paymentProviderName() === "mock") {
    return { kind: "fulfilled", result: await confirmPayment(purchase.id, `mock_${purchase.id}`) };
  }
  throw new AppError("PAYMENT_PROVIDER_UNAVAILABLE");
}
