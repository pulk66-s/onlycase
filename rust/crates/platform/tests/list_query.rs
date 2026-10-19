//! # Feature: the query string of paginated lists
//!
//! Admin and member lists take `q` (≤ 100 characters), `page` (integer ≥ 1), `pageSize` (5 to 100), `order` (asc/desc)
//! and `from`/`to` dates, all optional; empty values are ignored and a repeated key keeps its last value. Numbers are
//! coerced with JavaScript's `Number()` (so `0x10`, `1e1` and ` 1 ` are accepted); a `to` given as a day covers the
//! whole day.
//!
//! ## What is tested
//! `query_of`, `list_params`, `end_of_day` (src/list_query.rs) and `js_number` (src/http.rs).
//!
//! ## How
//! Golden vectors: `Number(s)` on 36 strings, and `listParams.safeParse(queryOf(req))` on 26 query strings (accepted or
//! not, and the parsed values).

mod common;

use common::golden;
use platform::http::js_number;
use platform::list_query::{end_of_day, list_params, query_of};
use platform::time::iso;

/// `Number(s)`: decimal literals, signs, `0x`/`0o`/`0b`, `Infinity`, spaces, and NaN for everything else.
#[test]
fn number_coercion_matches_javascript() {
    for v in golden()["numbers"].as_array().unwrap() {
        let got = js_number(v["s"].as_str().unwrap());
        match v["n"].as_str() {
            Some("NaN") => assert_eq!(got, None, "{v}"),
            Some("Infinity") => assert_eq!(got, Some(f64::INFINITY), "{v}"),
            Some("-Infinity") => assert_eq!(got, Some(f64::NEG_INFINITY), "{v}"),
            Some("-0") => assert!(got.is_some_and(|n| n == 0.0 && n.is_sign_negative()), "{v}"),
            _ => assert_eq!(got, v["n"].as_f64(), "{v}"),
        }
    }
}

/// Each query string is accepted or refused like zod does, with the same parsed values.
#[test]
fn list_params_match_zod() {
    for v in golden()["lists"].as_array().unwrap() {
        let query = v["query"].as_str().unwrap().trim_start_matches('?');
        let parsed = list_params(&query_of(Some(query)));
        assert_eq!(parsed.is_ok(), v["ok"].as_bool().unwrap(), "{v}");
        if let Ok(p) = parsed {
            let e = &v["parsed"];
            assert_eq!(p.q.as_deref(), e["q"].as_str(), "{v}");
            assert_eq!(p.page, e["page"].as_i64(), "{v}");
            assert_eq!(p.page_size, e["pageSize"].as_i64(), "{v}");
            assert_eq!(p.order.as_deref(), e["order"].as_str(), "{v}");
            assert_eq!(p.from.map(|d| iso::format(&d)).as_deref(), e["from"].as_str(), "{v}");
            assert_eq!(p.to.map(|d| iso::format(&d)).as_deref(), e["to"].as_str(), "{v}");
        }
    }
}

/// A refusal is a 400 `INVALID_BODY` naming the field.
#[test]
fn a_refused_parameter_is_an_invalid_body_on_that_field() {
    match list_params(&query_of(Some("pageSize=4"))) {
        Err(platform::Error::InvalidBody(issues)) => assert_eq!(issues[0].path, vec!["pageSize".to_string()]),
        other => panic!("{other:?}"),
    }
}

/// Empty values are dropped and the last value of a repeated key wins; no query at all is an empty map.
#[test]
fn query_of_drops_empty_values_and_keeps_the_last() {
    let q = query_of(Some("a=1&a=&b=&c=2&c=3"));
    assert_eq!((q.get("a").map(String::as_str), q.get("b"), q.get("c").map(String::as_str)), (Some("1"), None, Some("3")));
    assert!(query_of(None).is_empty());
}

/// `endOfDay`: the last millisecond of the day.
#[test]
fn end_of_day_is_the_last_millisecond_of_the_day() {
    let d = iso::parse("2026-10-18").unwrap();
    assert_eq!(iso::format(&end_of_day(Some(d)).unwrap()), "2026-10-18T23:59:59.999Z");
    assert_eq!(end_of_day(None), None);
}
