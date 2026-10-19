//! VAT (`src/lib/vat.ts`).

/// Default VAT rate (France, standard rate), in basis points. Override with VAT_RATE_BPS.
pub const DEFAULT_VAT_RATE_BPS: i32 = 2000;

/// `vatRateBps(env)`: the rate of `VAT_RATE_BPS` when it is an integer from 0 to 3000 (as `Number(env)` reads it),
/// else 20 %.
pub fn vat_rate_bps(env: Option<&str>) -> i32 {
    match env.filter(|e| !e.is_empty()).and_then(platform::http::js_number) {
        Some(n) if n.fract() == 0.0 && (0.0..=3000.0).contains(&n) => n as i32,
        _ => DEFAULT_VAT_RATE_BPS,
    }
}

/// `Math.round`: halves go towards +∞.
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// Splits a price including VAT into net + VAT (the VAT is what remains, so net + vat = total exactly).
pub fn split_vat(total_cents: i32, rate_bps: i32) -> (i32, i32) {
    let net = js_round((f64::from(total_cents) * 10_000.0) / (10_000.0 + f64::from(rate_bps))) as i32;
    (net, total_cents - net)
}
