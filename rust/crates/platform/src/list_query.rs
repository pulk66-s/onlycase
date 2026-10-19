//! Query string of the paginated list endpoints (`src/server/list-query.ts`). Empty values are ignored.

use std::collections::HashMap;

use chrono::NaiveDateTime;

use crate::error::{Error, Result};
use crate::time::iso;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ListParams {
    pub q: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
    /// "asc" or "desc".
    pub order: Option<String>,
    pub from: Option<NaiveDateTime>,
    pub to: Option<NaiveDateTime>,
}

/// `queryOf(req)`: the query parameters, empty values dropped (the last value wins for a repeated key).
pub fn query_of(query: Option<&str>) -> HashMap<String, String> {
    url::form_urlencoded::parse(query.unwrap_or("").as_bytes()).filter(|(_, v)| !v.is_empty()).map(|(k, v)| (k.into_owned(), v.into_owned())).collect()
}

/// `z.coerce.number().int()`: `Number(s)`, which must be an integer.
fn coerce_int(key: &str, s: &str) -> Result<i64> {
    let n: f64 = crate::http::js_number(s).ok_or_else(|| Error::invalid(&[key], "Invalid input: expected number, received NaN"))?;
    if n.fract() != 0.0 || !n.is_finite() {
        return Err(Error::invalid(&[key], "Invalid input: expected int, received number"));
    }
    Ok(n as i64)
}

/// `listParams.parse(queryOf(req))`.
pub fn list_params(query: &HashMap<String, String>) -> Result<ListParams> {
    let mut p = ListParams::default();
    if let Some(q) = query.get("q") {
        if crate::text::js_len(q) > 100 {
            return Err(Error::invalid(&["q"], "Too big: expected string to have <=100 characters"));
        }
        p.q = Some(q.clone());
    }
    if let Some(v) = query.get("page") {
        let n = coerce_int("page", v)?;
        if n < 1 {
            return Err(Error::invalid(&["page"], "Too small: expected number to be >=1"));
        }
        p.page = Some(n);
    }
    if let Some(v) = query.get("pageSize") {
        let n = coerce_int("pageSize", v)?;
        if !(5..=100).contains(&n) {
            return Err(Error::invalid(&["pageSize"], "pageSize must be between 5 and 100"));
        }
        p.page_size = Some(n);
    }
    if let Some(v) = query.get("order") {
        if v != "asc" && v != "desc" {
            return Err(Error::invalid(&["order"], "Invalid option: expected one of \"asc\"|\"desc\""));
        }
        p.order = Some(v.clone());
    }
    for (key, slot) in [("from", &mut p.from), ("to", &mut p.to)] {
        if let Some(v) = query.get(key) {
            *slot = Some(iso::parse(v).ok_or_else(|| Error::invalid(&[key], "Invalid input: expected date, received Date"))?);
        }
    }
    Ok(p)
}

/// `endOfDay(d)`: a `to` date given as a day includes the whole day.
pub fn end_of_day(d: Option<NaiveDateTime>) -> Option<NaiveDateTime> {
    d.map(|d| d + chrono::Duration::milliseconds(86_400_000 - 1))
}
