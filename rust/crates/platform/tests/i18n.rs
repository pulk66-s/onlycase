//! # Feature: the API speaks the member's language
//!
//! English is the source language and the English text is the key; French comes from the dictionary of the Node code
//! (`src/i18n/fr`, exported to `fr.json`). A missing translation falls back to the English text. `{placeholders}` are
//! filled after translation; an unknown placeholder stays as it is. The language of an API request is the `oc_locale`
//! cookie (English otherwise).
//!
//! ## What is tested
//! `interpolate`, `translate`, `t`, `locale_of`, `as_locale`, `Locale` (src/i18n/mod.rs).
//!
//! ## How
//! Golden vectors from `interpolate`, `translate` and `localeOfRequest` of the TypeScript code: 11 templates, 13 keys in
//! both languages, 22 cookie headers (spacing, several cookies, look-alike names, unsupported values…).

mod common;

use common::{cookie_headers, golden};
use platform::i18n::{as_locale, interpolate, locale_of, t, translate, Locale};
use platform::Vars;
use serde_json::Value;

fn vars_of(v: &Value) -> Vars {
    let mut vars = Vars::new();
    if let Some(obj) = v.as_object() {
        for (k, val) in obj {
            vars = vars.with(k, match val {
                Value::String(s) => s.clone(),
                Value::Number(n) => platform::text::js_number_string(n.as_f64().unwrap()),
                other => other.to_string(),
            });
        }
    }
    vars
}

/// Placeholders are `{\w+}`: known ones are replaced (every occurrence), unknown ones, malformed ones and those with
/// spaces or accents are left alone; without vars the text is unchanged.
#[test]
fn interpolate_matches_typescript() {
    for v in golden()["interpolations"].as_array().unwrap() {
        assert_eq!(interpolate(v["text"].as_str().unwrap(), &vars_of(&v["vars"])), v["out"].as_str().unwrap(), "{v}");
    }
}

/// In French the dictionary entry is used (with the same placeholders); in English, or for an untranslated key, the
/// key itself.
#[test]
fn translate_matches_typescript() {
    for v in golden()["translations"].as_array().unwrap() {
        let locale = Locale::parse(v["locale"].as_str().unwrap()).unwrap();
        assert_eq!(translate(locale, v["key"].as_str().unwrap(), &vars_of(&v["vars"])), v["out"].as_str().unwrap(), "{v}");
    }
    assert_eq!(t(Locale::Fr, "Sign in to continue."), "Connectez-vous pour continuer.");
}

/// The first `oc_locale=` at the start of the header or after a `;` decides; an unsupported value means English.
#[test]
fn locale_of_request_matches_typescript() {
    for v in golden()["locales"].as_array().unwrap() {
        let headers = match v["cookie"].as_str() {
            Some(c) => cookie_headers(c),
            None => axum::http::HeaderMap::new(),
        };
        assert_eq!(locale_of(&headers).as_str(), v["out"].as_str().unwrap(), "{v}");
    }
}

/// Node joins repeated `Cookie` headers with "; ": the locale is found in the second one.
#[test]
fn locale_of_reads_every_cookie_header() {
    let h = common::headers(&[("cookie", "a=1"), ("cookie", "oc_locale=fr")]);
    assert_eq!(locale_of(&h), Locale::Fr);
}

/// A stored language narrows to a supported one (English otherwise); each has its Intl tag and label.
#[test]
fn locales_parse_and_format() {
    assert_eq!(as_locale(Some("fr")), Locale::Fr);
    assert_eq!(as_locale(Some("de")), Locale::En);
    assert_eq!(as_locale(None), Locale::En);
    assert_eq!((Locale::En.format_tag(), Locale::Fr.format_tag()), ("en-GB", "fr-FR"));
    assert_eq!((Locale::En.label(), Locale::Fr.label()), ("English", "Français"));
    assert_eq!(serde_json::to_string(&Locale::Fr).unwrap(), "\"fr\"");
}
