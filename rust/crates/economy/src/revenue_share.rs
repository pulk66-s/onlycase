//! The creator's revenue share, in ONE place (`src/lib/revenue-share.ts`).
//!
//! The creator terms pay `revenueShareBps` of the price paid by members « hors taxes et hors frais du prestataire de
//! paiement »:
//!
//! ```text
//! share = floor((amount incl. VAT − VAT − PSP fee) × revenueShareBps / 10 000)        per paid purchase
//! ```
//!
//! - VAT: the one actually invoiced when the purchase has an invoice (`Invoice.netCents`, frozen at issue time), otherwise
//!   the split at the current rate (`VAT_RATE_BPS`, 20 % by default; EU OSS rates by buyer country are still to be decided).
//! - PSP fee: `PSP_FEE_FIXED_CENTS` + `PSP_FEE_BPS` of the amount incl. VAT (rounded half up), 0 by default since the
//!   payment provider is a mock; the real provider's fee model is still to be decided.
//! - Rounding: down, per purchase, so the creator is never shown more than is due; a total is the sum of per-purchase shares.
//! - Only paid, fulfilled purchases count (free openings carry no amount; refunds and chargebacks are not fulfilled).
//!
//! Before (until 2026-12): floor(amount incl. VAT × bps / 10 000), e.g. 2,99 € at 80 % gave 2,39 € instead of 1,99 €.

use platform::Settings;

use crate::vat::{split_vat, vat_rate_bps};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShareConfig {
    pub vat_rate_bps: i32,
    pub psp_fee_fixed_cents: i64,
    pub psp_fee_bps: i64,
}

/// Integer from 0 to `max`, read like `vat_rate_bps` reads `VAT_RATE_BPS` (as `Number(env)`); anything else is 0.
fn fee_var(env: Option<&str>, max: f64) -> i64 {
    match env.filter(|e| !e.is_empty()).and_then(platform::http::js_number) {
        Some(n) if n.fract() == 0.0 && (0.0..=max).contains(&n) => n as i64,
        _ => 0,
    }
}

/// `pspFeeFixedCents`: fixed part of the PSP fee per paid purchase (`PSP_FEE_FIXED_CENTS`, 0 to 1000, default 0).
pub fn psp_fee_fixed_cents(env: Option<&str>) -> i64 {
    fee_var(env, 1000.0)
}

/// `pspFeeBps`: proportional part of the PSP fee, in basis points of the amount incl. VAT (`PSP_FEE_BPS`, 0 to 2000).
pub fn psp_fee_bps(env: Option<&str>) -> i64 {
    fee_var(env, 2000.0)
}

impl ShareConfig {
    /// `shareConfig()`.
    pub fn from_settings(s: &Settings) -> Self {
        Self {
            vat_rate_bps: vat_rate_bps(s.var("VAT_RATE_BPS")),
            psp_fee_fixed_cents: psp_fee_fixed_cents(s.var("PSP_FEE_FIXED_CENTS")),
            psp_fee_bps: psp_fee_bps(s.var("PSP_FEE_BPS")),
        }
    }
}

/// `pspFeeCents`: the PSP fee of a paid amount (none on a zero amount); `Math.round` of the proportional part.
pub fn psp_fee_cents(amount_cents: i64, cfg: &ShareConfig) -> i64 {
    if amount_cents <= 0 {
        return 0;
    }
    cfg.psp_fee_fixed_cents + (amount_cents * cfg.psp_fee_bps + 5_000).div_euclid(10_000)
}

/// `creatorShareCents`: the creator's share of one paid purchase (see the module), never negative. `net_cents` is the net
/// of its invoice when one was issued.
pub fn creator_share_cents(amount_cents: i64, net_cents: Option<i64>, revenue_share_bps: i32, cfg: &ShareConfig) -> i64 {
    if amount_cents <= 0 {
        return 0;
    }
    let net = net_cents.unwrap_or_else(|| i64::from(split_vat(amount_cents as i32, cfg.vat_rate_bps).0));
    let base = (net - psp_fee_cents(amount_cents, cfg)).max(0);
    (base * i64::from(revenue_share_bps)).div_euclid(10_000)
}

/// `creatorShareOfSales`: sum of the shares of identical sales `(amount, invoice net, count)` (rows of a
/// `GROUP BY "amountCents", invoice "netCents"`).
pub fn creator_share_of_sales<'a>(sales: impl IntoIterator<Item = &'a (i64, Option<i64>, i64)>, revenue_share_bps: i32, cfg: &ShareConfig) -> i64 {
    sales.into_iter().map(|&(amount, net, count)| count * creator_share_cents(amount, net, revenue_share_bps, cfg)).sum()
}
