import type { FulfillResult } from "./draw";
import { AppError } from "./errors";
import { confirmPayment } from "./purchases";

export type CheckoutResult =
  | { kind: "fulfilled"; result: FulfillResult }
  /** Real provider: the user is redirected, draws arrive via the webhook. */
  | { kind: "redirect"; url: string };

export function paymentProviderName(): string {
  const name = process.env.PAYMENT_PROVIDER;
  if (name === "mock" && process.env.NODE_ENV !== "production") return "mock";
  throw new AppError("PAYMENT_PROVIDER_UNAVAILABLE", "No payment provider configured");
}

/**
 * Starts payment for a purchase. Only the "mock" provider exists for now:
 * it validates the payment immediately (development and tests only).
 * TODO: integrate the chosen adult-content provider (CCBill, Segpay, Verotel…) + its webhook.
 */
export async function checkout(purchase: { id: string; provider: string }): Promise<CheckoutResult> {
  if (purchase.provider === "mock" && paymentProviderName() === "mock") {
    return { kind: "fulfilled", result: await confirmPayment(purchase.id, `mock_${purchase.id}`) };
  }
  throw new AppError("PAYMENT_PROVIDER_UNAVAILABLE");
}
