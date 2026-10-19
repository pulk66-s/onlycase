//! The zod checks of the identity routes' bodies. A failed check is a 400 `INVALID_BODY` (the front only shows the code);
//! the custom messages of the schemas are kept word for word.

use std::sync::OnceLock;

use platform::text::js_len;
use platform::{Error, Result};
use regex::Regex;
use serde_json::{Map, Value};

/// zod 4's `z.email()` pattern (`regexes.email`).
pub fn is_email(s: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$").unwrap()
    })
    .is_match(s)
}

/// `z.object({...})`: a plain object (not null, not an array).
pub fn object(v: &Value) -> Result<&Map<String, Value>> {
    v.as_object().ok_or_else(|| Error::invalid(&[], "Invalid input: expected object"))
}

fn bad(key: &str) -> Error {
    Error::invalid(&[key], "Invalid input")
}

/// A required `z.string()`, as given.
pub fn string<'a>(o: &'a Map<String, Value>, key: &str) -> Result<&'a str> {
    o.get(key).and_then(Value::as_str).ok_or_else(|| bad(key))
}

/// `z.string().optional()`: absent is fine, `null` or another type is not.
pub fn optional_string<'a>(o: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>> {
    match o.get(key) {
        None => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(_) => Err(bad(key)),
    }
}

/// `z.string().nullish()`: absent or `null` is `None`.
pub fn nullish_string<'a>(o: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>> {
    match o.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(_) => Err(bad(key)),
    }
}

pub fn boolean(o: &Map<String, Value>, key: &str) -> Result<bool> {
    o.get(key).and_then(Value::as_bool).ok_or_else(|| bad(key))
}

/// `z.number().int()` (2.0 counts as an integer, like in JavaScript).
pub fn int(o: &Map<String, Value>, key: &str) -> Result<i64> {
    o.get(key).and_then(platform::http::as_int).ok_or_else(|| bad(key))
}

/// Length bounds of a string check, in JavaScript characters.
pub fn len_between(key: &str, s: &str, min: usize, max: usize) -> Result<()> {
    let n = js_len(s);
    if n < min || n > max {
        return Err(bad(key));
    }
    Ok(())
}

/// `z.string().email().max(254)`.
pub fn email<'a>(o: &'a Map<String, Value>, key: &str) -> Result<&'a str> {
    let s = string(o, key)?;
    if !is_email(s) || js_len(s) > 254 {
        return Err(Error::invalid(&[key], "Invalid email address"));
    }
    Ok(s)
}
