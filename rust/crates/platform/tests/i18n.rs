//! # Feature: the API speaks the member's language
//!
//! English is the source language and the English text is the key; French comes from the dictionary of the Node code
//! (`src/i18n/fr`, exported to `fr.json`). A missing translation falls back to the English text. `{placeholders}` are
//! filled after translation; an unknown placeholder stays as it is. The language of an API request is the `oc_locale`
//! cookie, else (for a visitor who is not signed in) the best offered language of `Accept-Language`, else English. The
//! languages themselves are data: the registry of src/i18n/locales.ts, exported to `locales.json`.
//!
//! ## What is tested
//! `interpolate`, `translate`, `t`, `plural`, `plural_category`, `negotiate_locale`, `locale_of`, `locale_of_enabled`,
//! `as_locale`, `legal_text_locale`, `locales_enabled_by`, `Locale` (src/i18n/mod.rs).
//!
//! ## How
//! Golden vectors from `interpolate`, `translate` and `localeOfRequest` of the TypeScript code: 11 templates, 13 keys in
//! both languages, 22 cookie headers (spacing, several cookies, look-alike names, unsupported values…), 24
//! `Accept-Language` headers (q-values, regions, wildcards, malformed q, signed-in members); plural categories checked
//! against `Intl.PluralRules` of Node 22.

mod common;

use common::{cookie_headers, golden};
use platform::i18n::{
    as_locale, interpolate, legal_text_locale, locale_of, locale_of_enabled, locales, member_locale, locales_enabled_by, negotiate_locale, plural, plural_category, static_locales, t, translate, Gate, Locale,
};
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
    assert_eq!(t(Locale::FR, "Sign in to continue."), "Connectez-vous pour continuer.");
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
    assert_eq!(locale_of(&h), Locale::FR);
}

/// A stored language narrows to a supported one (English otherwise); each has its Intl tag and label.
#[test]
fn locales_parse_and_format() {
    assert_eq!(as_locale(Some("fr")), Locale::FR);
    assert_eq!(as_locale(Some("de")), Locale::EN);
    assert_eq!(as_locale(None), Locale::EN);
    assert_eq!((Locale::EN.format_tag(), Locale::FR.format_tag()), ("en-GB", "fr-FR"));
    assert_eq!((Locale::EN.label(), Locale::FR.label()), ("English", "Français"));
    assert_eq!(serde_json::to_string(&Locale::FR).unwrap(), "\"fr\"");
    assert_eq!(serde_json::from_str::<Locale>("\"fr\"").unwrap(), Locale::FR);
    assert!(serde_json::from_str::<Locale>("\"de\"").is_err());
}

/// Without a usable cookie, a visitor gets the best offered language of `Accept-Language` (by q, then order, on the
/// base language); a signed-in member keeps the cookie or English, as before detection existed.
#[test]
fn accept_language_matches_typescript() {
    for v in golden()["acceptLanguages"].as_array().unwrap() {
        let mut pairs = vec![("accept-language", v["accept"].as_str().unwrap())];
        if let Some(c) = v["cookie"].as_str() {
            pairs.push(("cookie", c));
        }
        assert_eq!(locale_of(&common::headers(&pairs)).as_str(), v["out"].as_str().unwrap(), "{v}");
    }
}

/// Only offered languages are picked: a language whose flag is off is ignored, in the header and in the cookie.
#[test]
fn only_offered_languages_are_picked() {
    let en_only = [Locale::EN];
    assert_eq!(negotiate_locale(Some("fr, en;q=0.5"), &en_only), Some(Locale::EN));
    assert_eq!(negotiate_locale(Some("fr"), &en_only), None);
    let h = common::headers(&[("cookie", "oc_locale=fr"), ("accept-language", "fr")]);
    assert_eq!(locale_of_enabled(&h, &en_only), Locale::EN);
    assert_eq!(locale_of_enabled(&h, &static_locales()), Locale::FR);
    // `memberLocale`: the browser's language if offered, else the account's, else English.
    assert_eq!(member_locale(Some("fr-FR"), Some("en"), &static_locales()), Locale::FR);
    assert_eq!(member_locale(Some("de"), Some("fr"), &static_locales()), Locale::FR);
    assert_eq!(member_locale(None, Some("xx"), &static_locales()), Locale::EN);
    assert_eq!(member_locale(Some("fr"), Some("en"), &en_only), Locale::EN);
}

/// The registry: English and French, both always offered, with their legal texts validated; a gated language would
/// follow its flag. Adding one is data (locales.json), not code.
#[test]
fn registry_is_data() {
    let es = Locale::parse("es").expect("es is in the registry");
    assert_eq!(locales(), vec![Locale::EN, Locale::FR, es]);
    assert_eq!(static_locales(), vec![Locale::EN, Locale::FR]);
    assert!(Locale::FR.def().enabled == Gate::Always(true) && Locale::FR.def().legal_validated);
    assert!(es.def().enabled == Gate::Flag { flag: "lang_es".into() } && !es.def().legal_validated);
    assert_eq!((es.format_tag(), es.label(), es.def().og_locale.as_str()), ("es-ES", "Español", "es_ES"));
    assert_eq!((Locale::EN.def().prefix.as_str(), Locale::FR.def().prefix.as_str(), es.def().prefix.as_str()), ("", "/fr", "/es"));
    assert_eq!(locales_enabled_by(|_| false), vec![Locale::EN, Locale::FR]);
    assert_eq!(locales_enabled_by(|f| f == "lang_es"), vec![Locale::EN, Locale::FR, es]);
    assert!(platform::Flag::from_key("lang_es").is_some());
    assert_eq!(legal_text_locale(Locale::EN), Locale::EN);
    assert_eq!(legal_text_locale(Locale::FR), Locale::FR);
    assert_eq!(legal_text_locale(es), Locale::FR);
}

/// CLDR categories of `Intl.PluralRules` (Node 22): English "one" for 1 only; French "one" for 0 and 1, "many" for whole
/// millions; Spanish "one" for 1, "many" for whole millions.
#[test]
fn plural_categories_match_intl() {
    let cases: [(i64, [&str; 3]); 6] = [
        (0, ["other", "one", "other"]),
        (1, ["one", "one", "one"]),
        (2, ["other", "other", "other"]),
        (1500, ["other", "other", "other"]),
        (1_000_000, ["other", "many", "many"]),
        (2_000_000, ["other", "many", "many"]),
    ];
    for (n, [en, fr, es]) in cases {
        assert_eq!([plural_category("en-GB", n), plural_category("fr-FR", n), plural_category("es", n)], [en, fr, es], "{n}");
    }
}

/// `plural`: French puts 0 in the singular; an untranslated text falls back to the English form English would use.
#[test]
fn plurals_pick_the_form_of_the_language() {
    let forms = ("{n} photo", "{n} photos");
    assert_eq!(plural(Locale::EN, 0, forms.0, forms.1, &Vars::new()), "0 photos");
    assert_eq!(plural(Locale::EN, 1, forms.0, forms.1, &Vars::new()), "1 photo");
    assert_eq!(plural(Locale::FR, 0, forms.0, forms.1, &Vars::new()), "0 photo");
    assert_eq!(plural(Locale::FR, 2, forms.0, forms.1, &Vars::new()), "2 photos");
    assert_eq!(plural(Locale::FR, 0, "{n} untranslated thing", "{n} untranslated things", &Vars::new()), "0 untranslated things");
    assert_eq!(plural(Locale::FR, 1, "{n} missing", "{n} missing", &Vars::new()), "1 manquante");
    assert_eq!(plural(Locale::FR, 3, "{n} missing", "{n} missing", &Vars::new()), "3 manquantes");
}
