//! String operations with JavaScript semantics, so length limits and trimming behave exactly like in Node.

/// JavaScript `String.prototype.trim` white space and line terminators.
pub fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}' | '\u{000A}' | '\u{000B}' | '\u{000C}' | '\u{000D}' | '\u{0020}' | '\u{00A0}' | '\u{1680}'
            | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

/// `s.trim()`.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

/// `s.length` (UTF-16 code units).
pub fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `s.slice(0, n)` (UTF-16 code units; a surrogate pair is never cut in half).
pub fn js_slice(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

/// `raw?.trim().slice(0, max) || null`: the common "optional note" normalisation.
pub fn note(raw: Option<&str>, max: usize) -> Option<String> {
    raw.map(|r| js_slice(js_trim(r), max).to_string()).filter(|n| !n.is_empty())
}

/// `String(n)` for a number (`Number::toString`): the fewest significant digits that read back as `n`, the closest to
/// `n` when several do; positional from 1e-6 to 1e21, exponent notation outside (`1e+21`, `1.5e-7`); `NaN`,
/// `Infinity`, `-Infinity`; `0` for `-0`.
pub fn js_number_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n.is_infinite() {
        return if n > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if n == 0.0 {
        return "0".into();
    }
    // Shortest digits (Rust), then the correctly rounded representation with that many digits, which is the closest one.
    let shortest = format!("{:e}", n.abs());
    let k = shortest.split('e').next().unwrap().chars().filter(char::is_ascii_digit).count();
    let closest = format!("{:.*e}", k - 1, n.abs());
    let chosen = if closest.parse::<f64>().ok() == Some(n.abs()) { closest } else { shortest };
    let (mantissa, exp) = chosen.split_once('e').unwrap();
    let digits: String = mantissa.chars().filter(char::is_ascii_digit).collect();
    let digits = digits.trim_end_matches('0');
    let digits = if digits.is_empty() { "0" } else { digits };
    let e: i32 = exp.parse().unwrap(); // n = 0.d1d2… × 10^(e+1)
    let sign = if n < 0.0 { "-" } else { "" };
    let k = digits.len() as i32;
    let point = e + 1; // position of the decimal point after the first `point` digits
    let body = if (-5..=21).contains(&point) && n.abs() >= 1e-6 && n.abs() < 1e21 {
        if point >= k {
            format!("{digits}{}", "0".repeat((point - k) as usize))
        } else if point > 0 {
            format!("{}.{}", &digits[..point as usize], &digits[point as usize..])
        } else {
            format!("0.{}{digits}", "0".repeat((-point) as usize))
        }
    } else {
        let rest = if k > 1 { format!(".{}", &digits[1..]) } else { String::new() };
        let exp_sign = if e < 0 { "-" } else { "+" };
        format!("{}{rest}e{exp_sign}{}", &digits[..1], e.abs())
    };
    format!("{sign}{body}")
}
