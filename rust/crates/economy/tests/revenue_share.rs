//! # Feature: the creator's revenue share, excluding VAT and PSP fees
//!
//! The creator terms pay `revenueShareBps` of the price « hors taxes et hors frais du prestataire de paiement », rounded
//! down per purchase. Until 2026-12 it was taken on the price including VAT.
//!
//! ## What is tested
//! `revenue_share::{creator_share_cents, creator_share_of_sales, psp_fee_cents, ShareConfig::from_settings}`: the worked
//! numbers of `src/lib/revenue-share.test.ts` (×1 at 2,99 €, ×10 at 26,90 €, 4,99 € at 70 %, the invoiced VAT, a PSP fee,
//! never negative, a dashboard total), and the settings read.
//!
//! ## How
//! Pure functions, no database (the golden test compares 480 more cases with the TypeScript code).

use economy::revenue_share::{creator_share_cents, creator_share_of_sales, psp_fee_cents, ShareConfig};
use platform::Settings;

const FR: ShareConfig = ShareConfig { vat_rate_bps: 2000, psp_fee_fixed_cents: 0, psp_fee_bps: 0 };

/// ×1 at 2,99 € and 80 %: 1,99 € (was 2,39 € on the price incl. VAT).
#[test]
fn one_case_at_2_99() {
    assert_eq!(creator_share_cents(299, None, 8000, &FR), 199); // net 2,49 € × 80 % = 1,992 €
    assert_eq!(299 * 8000 / 10_000, 239); // before
}

/// ×10 bundle at 26,90 € and 80 %: 17,93 € (was 21,52 €).
#[test]
fn a_bundle_at_26_90() {
    assert_eq!(creator_share_cents(2690, None, 8000, &FR), 1793); // net 22,42 € × 80 % = 17,936 €
}

/// 4,99 € at a non-default 70 %: 2,91 € (was 3,49 €).
#[test]
fn a_non_default_share() {
    assert_eq!(creator_share_cents(499, None, 7000, &FR), 291); // net 4,16 € × 70 % = 2,912 €
}

/// The VAT actually invoiced wins over today's rate.
#[test]
fn takes_the_invoiced_vat() {
    assert_eq!(creator_share_cents(299, Some(283), 8000, &FR), 226); // invoiced at 5,5 %: net 2,83 €
    assert_eq!(creator_share_cents(299, None, 8000, &ShareConfig { vat_rate_bps: 550, ..FR }), 226);
}

/// A configured PSP fee (0,25 € + 1,4 %) comes off before the share.
#[test]
fn takes_the_psp_fee_off() {
    let fee = ShareConfig { psp_fee_fixed_cents: 25, psp_fee_bps: 140, ..FR };
    assert_eq!(psp_fee_cents(299, &fee), 29); // 25 + round(4,186)
    assert_eq!(creator_share_cents(299, None, 8000, &fee), 176); // (249 − 29) × 80 %
    assert_eq!(creator_share_cents(2690, None, 8000, &fee), 1743); // (2242 − 25 − 38) × 80 % = 1743,2
}

/// Never negative, nothing on a zero amount.
#[test]
fn never_negative() {
    assert_eq!(creator_share_cents(10, None, 8000, &ShareConfig { psp_fee_fixed_cents: 100, ..FR }), 0);
    assert_eq!(creator_share_cents(0, None, 8000, &FR), 0);
    assert_eq!(psp_fee_cents(0, &ShareConfig { psp_fee_fixed_cents: 25, ..FR }), 0);
}

/// The dashboard total sums per-purchase shares: 2 × 2,99 € + 26,90 € gives 21,91 € (was 26,30 €).
#[test]
fn a_dashboard_total() {
    assert_eq!(creator_share_of_sales(&[(299, Some(249), 2), (2690, Some(2242), 1)], 8000, &FR), 2191);
    assert_eq!((2 * 299 + 2690) * 8000 / 10_000, 2630); // before
}

/// `VAT_RATE_BPS`, `PSP_FEE_FIXED_CENTS` and `PSP_FEE_BPS` from the settings; no fee by default.
#[test]
fn reads_the_settings() {
    assert_eq!(ShareConfig::from_settings(&Settings::development()), FR);
    let s = Settings::development().with("VAT_RATE_BPS", "550").with("PSP_FEE_FIXED_CENTS", "25").with("PSP_FEE_BPS", "140");
    assert_eq!(ShareConfig::from_settings(&s), ShareConfig { vat_rate_bps: 550, psp_fee_fixed_cents: 25, psp_fee_bps: 140 });
}
