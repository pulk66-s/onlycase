//! Payment providers (`src/server/payments.ts`). Only "mock" exists: it validates the payment immediately.

use crate::draw::FulfillResult;
use platform::error::{Error, ErrorCode, Result};
use crate::purchases::Purchase;

use crate::Economy;
use platform::settings::Settings;

#[derive(Debug, Clone, PartialEq)]
pub enum CheckoutResult {
    Fulfilled(FulfillResult),
    /// Real provider: the user is redirected, draws arrive via the webhook.
    Redirect { url: String },
}

/// Production accepts "mock" only as play money (closed beta), capped by the test budget or unlimited.
pub fn payment_provider_name(settings: &Settings) -> Result<&'static str> {
    if settings.is("PAYMENT_PROVIDER", "mock") && (!settings.production() || settings.test_budget_enabled() || settings.unlimited_play_money()) {
        return Ok("mock");
    }
    Err(Error::with_message(ErrorCode::PAYMENT_PROVIDER_UNAVAILABLE, "No payment provider configured"))
}

impl Economy {
    pub fn payment_provider_name(&self) -> Result<&'static str> {
        payment_provider_name(&self.p.settings)
    }

    /// Starts payment for a purchase.
    /// TODO (as in the Node service): integrate the chosen adult-content provider and its webhook.
    pub async fn checkout(&self, purchase: &Purchase) -> Result<CheckoutResult> {
        if purchase.provider == "mock" && self.payment_provider_name()? == "mock" {
            let result = self.confirm_payment(&purchase.id, &format!("mock_{}", purchase.id)).await?;
            return Ok(CheckoutResult::Fulfilled(result));
        }
        Err(Error::app(ErrorCode::PAYMENT_PROVIDER_UNAVAILABLE))
    }
}

/// `checkoutSubscription`'s answer: `{ kind: "paid" }` (or a redirection with a real provider).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SubscriptionCheckout {
    Paid,
    Redirect { url: String },
}

impl Economy {
    /// `checkoutSubscription`: pays a subscription's billing period. A free plan's period has nothing to pay and is
    /// confirmed at once, whatever payment provider is configured; "mock" is confirmed at once too.
    pub async fn checkout_subscription(&self, purchase: &Purchase) -> Result<SubscriptionCheckout> {
        if purchase.provider == crate::draw::FREE_PLAN_PROVIDER {
            self.confirm_subscription_payment(&purchase.id, &format!("free_{}", purchase.id)).await?;
            return Ok(SubscriptionCheckout::Paid);
        }
        if purchase.provider == "mock" && self.payment_provider_name()? == "mock" {
            self.confirm_subscription_payment(&purchase.id, &format!("mock_{}", purchase.id)).await?;
            return Ok(SubscriptionCheckout::Paid);
        }
        // TODO (as in the Node service): with a real provider, renewals are billed by the provider and confirmed by its webhook.
        Err(Error::app(ErrorCode::PAYMENT_PROVIDER_UNAVAILABLE))
    }
}
