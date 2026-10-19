//! Request bodies read like the zod schemas of the routes: same types, same bounds, unknown keys ignored. A failure is
//! a 400 `INVALID_BODY` (`Error::invalid`).

use platform::http::as_int;
use platform::text::js_len;
use platform::{Error, Result};
use serde_json::{Map, Value};

pub(crate) struct Obj<'a>(&'a Map<String, Value>);

fn invalid(key: &str, message: &str) -> Error {
    Error::invalid(&[key], message)
}

/// `z.object({...})`: anything but a JSON object is refused.
pub(crate) fn object(v: &Value) -> Result<Obj<'_>> {
    v.as_object().map(Obj).ok_or_else(|| Error::invalid(&[], "Invalid input: expected object"))
}

fn string(key: &str, v: &Value, max: usize) -> Result<String> {
    let s = v.as_str().ok_or_else(|| invalid(key, "Invalid input: expected string"))?;
    if js_len(s) > max {
        return Err(invalid(key, &format!("Too big: expected string to have <={max} characters")));
    }
    Ok(s.to_string())
}

fn int(key: &str, v: &Value) -> Result<i64> {
    as_int(v).ok_or_else(|| invalid(key, "Invalid input: expected int"))
}

impl Obj<'_> {
    fn get(&self, key: &str) -> Option<&Value> {
        self.0.get(key)
    }

    /// `z.string().max(n)`.
    pub(crate) fn str(&self, key: &str, max: usize) -> Result<String> {
        string(key, self.get(key).unwrap_or(&Value::Null), max)
    }

    /// `z.string().max(n).optional()`: missing is fine, `null` is not.
    pub(crate) fn opt_str(&self, key: &str, max: usize) -> Result<Option<String>> {
        self.get(key).map(|v| string(key, v, max)).transpose()
    }

    /// `z.string().max(n).nullish()`: missing → `None`, `null` → `Some(None)`.
    pub(crate) fn nullish_str(&self, key: &str, max: usize) -> Result<Option<Option<String>>> {
        match self.get(key) {
            None => Ok(None),
            Some(Value::Null) => Ok(Some(None)),
            Some(v) => string(key, v, max).map(|s| Some(Some(s))),
        }
    }

    /// `z.number().int()`.
    pub(crate) fn int(&self, key: &str) -> Result<i64> {
        int(key, self.get(key).unwrap_or(&Value::Null))
    }

    /// `z.number().int().optional()`.
    pub(crate) fn opt_int(&self, key: &str) -> Result<Option<i64>> {
        self.get(key).map(|v| int(key, v)).transpose()
    }

    /// `z.number().int().min(a).max(b)` (`max` = `None` for no upper bound).
    pub(crate) fn int_range(&self, key: &str, min: i64, max: Option<i64>) -> Result<i64> {
        let n = self.int(key)?;
        if n < min || max.is_some_and(|m| n > m) {
            return Err(invalid(key, "Number out of range"));
        }
        Ok(n)
    }

    /// `z.boolean()`.
    pub(crate) fn bool(&self, key: &str) -> Result<bool> {
        self.get(key).and_then(Value::as_bool).ok_or_else(|| invalid(key, "Invalid input: expected boolean"))
    }

    /// `z.boolean().optional()`.
    pub(crate) fn opt_bool(&self, key: &str) -> Result<Option<bool>> {
        self.get(key).map(|v| v.as_bool().ok_or_else(|| invalid(key, "Invalid input: expected boolean"))).transpose()
    }

    /// `z.enum([...])`.
    pub(crate) fn one_of(&self, key: &str, values: &[&str]) -> Result<String> {
        match self.get(key).and_then(Value::as_str) {
            Some(s) if values.contains(&s) => Ok(s.to_string()),
            _ => Err(invalid(key, "Invalid option")),
        }
    }

    pub(crate) fn raw(&self, key: &str) -> Option<&Value> {
        self.get(key)
    }
}

/// `/^\w{1,32}$/`.
pub(crate) fn is_word_1_32(s: &str) -> bool {
    (1..=32).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
