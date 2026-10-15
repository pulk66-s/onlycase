import { FREE_PLAN_PROVIDER, type FulfillResult } from "./draw";
import { AppError } from "./errors";
import { confirmPayment, confirmSubscriptionPayment } from "./purchases";
import { testBudgetEnabled, unlimitedPlayMoney } from "./test-budget";

export type CheckoutResult =
  | { kind: "fulfilled"; result: FulfillResult }
  /** Real provider: the user is redirected, draws arrive via the webhook. */
  | { kind: "redirect"; url: string };

export function paymentProviderName(): string {
  const name = process.env.PAYMENT_PROVIDER;
  // Production accepts "mock" only as play money (closed beta), capped by the test budget or unlimited.
  if (name === "mock" && (process.env.NODE_ENV !== "production" || testBudgetEnabled() || unlimitedPlayMoney())) return "mock";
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

/** Same for a subscription's billing period: once paid, the subscription is active and credited with its cases. */
export async function checkoutSubscription(purchase: { id: string; provider: string }): Promise<{ kind: "paid" } | { kind: "redirect"; url: string }> {
  // A free plan's period has nothing to pay: confirmed at once, whatever payment provider is configured.
  if (purchase.provider === FREE_PLAN_PROVIDER) {
    await confirmSubscriptionPayment(purchase.id, `free_${purchase.id}`);
    return { kind: "paid" };
  }
  if (purchase.provider === "mock" && paymentProviderName() === "mock") {
    await confirmSubscriptionPayment(purchase.id, `mock_${purchase.id}`);
    return { kind: "paid" };
  }
  // TODO: with a real provider, renewals are billed by the provider (recurring billing) and confirmed by its webhook.
  throw new AppError("PAYMENT_PROVIDER_UNAVAILABLE");
}
