//! # Feature: the identity helpers behave exactly like the TypeScript / Next.js code they replace
//!
//! Sign-up and sign-in validate emails with zod's pattern, normalise them, build a Google username, serialise OAuth
//! query strings and write `Set-Cookie` headers. Any difference would accept or refuse different addresses than Node,
//! or set cookies a browser reads differently.
//!
//! ## What is tested
//! `validate::is_email` (+ the `max(254)` bound and the sign-up's `.or(z.literal(""))`), `accounts::normalize_email`,
//! `cookies::encode_uri_component`, `accounts::google_username_base`, `profile::is_valid_username`, the
//! `form_urlencoded` serialisation used for Google (vs `URLSearchParams`), `cookies::next_cookie` (vs Next's
//! `stringifyCookie` after `normalizeCookie`), and the pretty JSON of the data export (vs `JSON.stringify(v, null, 2)`).
//!
//! ## How
//! `golden.json` is written by `npx tsx rust/tools/identity-golden.ts`, which runs zod, the TS functions and Next's
//! cookie code themselves: no expected value is hand-written.

use identity::accounts::{google_username_base, normalize_email};
use identity::cookies::{encode_uri_component, next_cookie, CookieOptions};
use identity::profile::is_valid_username;
use identity::validate::is_email;
use serde_json::Value;

fn golden() -> Value {
    serde_json::from_str(include_str!("golden.json")).unwrap()
}

fn s(v: &Value) -> &str {
    v.as_str().unwrap()
}

/// zod's `z.string().email().max(254)` and the sign-up's `….or(z.literal(""))` accept and refuse the same addresses.
#[test]
fn emails_are_validated_like_zod() {
    for e in golden()["emails"].as_array().unwrap() {
        let input = s(&e["input"]);
        let login = is_email(input) && platform::text::js_len(input) <= 254;
        assert_eq!(login, e["login"].as_bool().unwrap(), "login {input:?}");
        assert_eq!(login || input.is_empty(), e["register"].as_bool().unwrap(), "register {input:?}");
    }
}

/// `normalizeEmail`: JavaScript `trim()` then `toLowerCase()`.
#[test]
fn emails_are_normalised_like_the_ts() {
    for e in golden()["normalized"].as_array().unwrap() {
        assert_eq!(normalize_email(s(&e["input"])), s(&e["out"]));
    }
}

/// `encodeURIComponent`, used on every cookie value.
#[test]
fn cookie_values_are_encoded_like_encode_uri_component() {
    for e in golden()["encoded"].as_array().unwrap() {
        assert_eq!(encode_uri_component(s(&e["input"])), s(&e["out"]), "{}", e["input"]);
    }
}

/// The username of a Google sign-up: lowercased name (or email local part), `[a-z0-9_]` only, 16 characters, "membre".
#[test]
fn google_usernames_start_from_the_same_base() {
    for e in golden()["bases"].as_array().unwrap() {
        assert_eq!(google_username_base(e["name"].as_str(), s(&e["email"])), s(&e["out"]), "{e}");
    }
}

/// `/^[a-zA-Z0-9_]{3,20}$/`.
#[test]
fn usernames_follow_the_same_format() {
    for e in golden()["usernames"].as_array().unwrap() {
        assert_eq!(is_valid_username(s(&e["input"])), e["valid"].as_bool().unwrap(), "{}", e["input"]);
    }
}

/// The Google authorization URL and token request are `URLSearchParams` strings.
#[test]
fn oauth_parameters_are_serialised_like_url_search_params() {
    for e in golden()["searchParams"].as_array().unwrap() {
        let mut ser = url::form_urlencoded::Serializer::new(String::new());
        for pair in e["pairs"].as_array().unwrap() {
            ser.append_pair(s(&pair[0]), s(&pair[1]));
        }
        assert_eq!(ser.finish(), s(&e["out"]));
    }
}

/// `Set-Cookie` headers are byte for byte those of Next (`normalizeCookie` + `stringifyCookie`).
#[test]
fn cookies_are_written_like_next() {
    for e in golden()["cookies"].as_array().unwrap() {
        let c = &e["input"];
        let now = platform::time::from_millis(e["nowMs"].as_i64().unwrap());
        let options = CookieOptions {
            path: c["path"].as_str(),
            max_age: c["maxAge"].as_i64(),
            secure: c["secure"].as_bool().unwrap_or(false),
            http_only: c["httpOnly"].as_bool().unwrap_or(false),
            same_site: c["sameSite"].as_str(),
        };
        assert_eq!(next_cookie(s(&c["name"]), s(&c["value"]), &options, now).to_str().unwrap(), s(&e["out"]));
    }
}

/// The data export file is `JSON.stringify(data, null, 2)`.
#[test]
fn the_export_is_pretty_printed_like_json_stringify() {
    let g = golden();
    assert_eq!(serde_json::to_string_pretty(&g["prettyJson"]["value"]).unwrap(), s(&g["prettyJson"]["out"]));
}
