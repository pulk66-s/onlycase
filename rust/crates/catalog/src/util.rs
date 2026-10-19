//! JavaScript number semantics the catalogue relies on (rounding, `toFixed`, string coercion).

/// `Math.round(x)`: halves go towards +∞ (`Math.round(-2.5) === -2`).
pub fn js_round(x: f64) -> f64 {
    let r = x.round();
    if x < 0.0 && r - x == -0.5 {
        r + 1.0
    } else {
        r
    }
}

/// `x.toFixed(digits)`: the decimal closest to the exact binary value, the larger one on an exact tie.
pub fn js_to_fixed(x: f64, digits: usize) -> String {
    if !x.is_finite() {
        return if x.is_nan() { "NaN".into() } else if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x.abs() >= 1e21 {
        return js_string(x);
    }
    let negative = x < 0.0;
    // Rust prints the exact decimal expansion of the binary value when asked for enough digits.
    let exact = format!("{:.1100}", x.abs());
    let (int_part, frac) = exact.split_once('.').unwrap_or((&exact, ""));
    let keep = &frac[..digits];
    let rest = &frac[digits..];
    let round_up = rest.as_bytes().first().is_some_and(|d| *d >= b'5');
    let mut digits_vec: Vec<u8> = int_part.bytes().chain(keep.bytes()).map(|b| b - b'0').collect();
    if round_up {
        let mut i = digits_vec.len();
        loop {
            if i == 0 {
                digits_vec.insert(0, 1);
                break;
            }
            i -= 1;
            if digits_vec[i] == 9 {
                digits_vec[i] = 0;
            } else {
                digits_vec[i] += 1;
                break;
            }
        }
    }
    let s: String = digits_vec.iter().map(|d| (b'0' + d) as char).collect();
    let (i, f) = s.split_at(s.len() - digits);
    let i = if i.is_empty() { "0" } else { i };
    let body = if digits == 0 { i.to_string() } else { format!("{i}.{f}") };
    let is_zero = body.bytes().all(|b| b == b'0' || b == b'.');
    if negative && !is_zero {
        format!("-{body}")
    } else {
        body
    }
}

/// `String(x)` for the numbers the catalogue prints (integers, short decimals).
pub fn js_string(x: f64) -> String {
    if x.fract() == 0.0 && x.abs() < 1e21 {
        format!("{}", x as i64)
    } else {
        format!("{x}")
    }
}

pub use draw_engine::js::JsNum;

/// `JSON.stringify`-like serialization of plain `f64` fields.
pub fn js_num<S: serde::Serializer>(x: &f64, s: S) -> Result<S::Ok, S::Error> {
    serde::Serialize::serialize(&JsNum(*x), s)
}

/// Same for `Vec<f64>`.
pub fn js_nums<S: serde::Serializer>(xs: &[f64], s: S) -> Result<S::Ok, S::Error> {
    serde::Serialize::serialize(&xs.iter().map(|x| JsNum(*x)).collect::<Vec<_>>(), s)
}

/// Same for `Option<f64>`.
pub fn js_num_opt<S: serde::Serializer>(x: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    serde::Serialize::serialize(&x.map(JsNum), s)
}

/// A `DrawConfig` as JSON with JavaScript number formatting (what `prisma` stores and the API sends).
pub fn draw_config_json(cfg: &draw_engine::DrawConfig) -> serde_json::Value {
    let mut pity = serde_json::Map::new();
    let num = |x: f64| serde_json::to_value(JsNum(x)).expect("number");
    pity.insert("softStart".into(), serde_json::json!(cfg.pity.soft_start));
    pity.insert("softStep".into(), num(cfg.pity.soft_step));
    pity.insert("hard".into(), serde_json::json!(cfg.pity.hard));
    pity.insert("rareEvery".into(), serde_json::json!(cfg.pity.rare_every));
    if let Some(r) = cfg.pity.rare_from {
        pity.insert("rareFrom".into(), serde_json::json!(r));
    }
    serde_json::json!({ "rates": cfg.rates.iter().map(|r| num(*r)).collect::<Vec<_>>(), "pity": pity })
}
