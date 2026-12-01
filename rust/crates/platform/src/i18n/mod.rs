//! Languages (`src/i18n/locales.ts`, `config.ts`, `translate.ts`, `request.ts`).
//!
//! English is the source language and the English text is the key. The languages and their dictionaries are those of
//! the Node code, exported by `rust/tools/export-i18n.ts` (`locales.json`, `<code>.json`, `dictionaries.rs`; a test of
//! the Node suite fails while they are stale). Adding a language is data: nothing here names one, except `EN` and `FR`
//! for the code that needs them by name.

mod dictionaries;

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::error::Vars;

/// One entry of the registry (`LocaleDef` in src/i18n/locales.ts).
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocaleDef {
    pub code: String,
    /// BCP-47 tag of the interface formats.
    pub tag: String,
    pub name: String,
    /// URL prefix of the public pages ("" for English).
    pub prefix: String,
    pub og_locale: String,
    pub enabled: Gate,
    /// Legal texts validated by a lawyer in this language; otherwise the French ones are shown and accepted.
    pub legal_validated: bool,
}

/// `enabled`: `true` (always offered) or `{ flag }` (offered while that feature flag is on).
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(untagged)]
pub enum Gate {
    Always(bool),
    Flag { flag: String },
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Registry {
    source: String,
    legal_source: String,
    locales: Vec<LocaleDef>,
}

fn registry() -> &'static Registry {
    static R: OnceLock<Registry> = OnceLock::new();
    R.get_or_init(|| {
        let r: Registry = serde_json::from_str(dictionaries::LOCALES_JSON).expect("locales.json");
        assert!(r.locales.iter().any(|l| l.code == r.source) && r.locales.iter().any(|l| l.code == r.legal_source), "locales.json");
        r
    })
}

/// Every known language, offered or not yet, in registry order.
pub fn registry_locales() -> &'static [LocaleDef] {
    &registry().locales
}

/// A language of the registry, by its code (`"en"`, `"fr"`…). Compares and hashes as its code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Locale(&'static str);

pub const DEFAULT_LOCALE: Locale = Locale::EN;
pub const LOCALE_COOKIE: &str = "oc_locale";

impl Default for Locale {
    fn default() -> Self {
        DEFAULT_LOCALE
    }
}

impl Locale {
    /// The source language (`SOURCE_LOCALE`).
    pub const EN: Locale = Locale("en");
    /// The language whose legal texts prevail (`LEGAL_SOURCE_LOCALE`).
    pub const FR: Locale = Locale("fr");

    pub fn as_str(self) -> &'static str {
        self.0
    }

    /// `isLocale`: a code of the registry.
    pub fn parse(v: &str) -> Option<Self> {
        registry_locales().iter().find(|l| l.code == v).map(|l| Locale(l.code.as_str()))
    }

    pub fn def(self) -> &'static LocaleDef {
        registry_locales().iter().find(|l| l.code == self.0).expect("a Locale is always in the registry")
    }

    /// Regional tag used to format dates, numbers and amounts (`LOCALE_FORMAT_TAGS`).
    pub fn format_tag(self) -> &'static str {
        &self.def().tag
    }

    pub fn label(self) -> &'static str {
        &self.def().name
    }
}

impl std::fmt::Display for Locale {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl serde::Serialize for Locale {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(self.0)
    }
}

impl<'de> serde::Deserialize<'de> for Locale {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        Locale::parse(&s).ok_or_else(|| serde::de::Error::custom(format!("unknown locale {s:?}")))
    }
}

/// Every known language (`LOCALES`).
pub fn locales() -> Vec<Locale> {
    registry_locales().iter().map(|l| Locale(l.code.as_str())).collect()
}

/// `STATIC_LOCALES`: the languages offered whatever the flags say.
pub fn static_locales() -> Vec<Locale> {
    registry_locales().iter().filter(|l| l.enabled == Gate::Always(true)).map(|l| Locale(l.code.as_str())).collect()
}

/// `HAS_GATED_LOCALES`.
pub fn has_gated_locales() -> bool {
    registry_locales().iter().any(|l| l.enabled != Gate::Always(true))
}

/// `localesEnabledBy(flags)`: the always-on languages plus each gated one whose flag is on.
pub fn locales_enabled_by(flag_on: impl Fn(&str) -> bool) -> Vec<Locale> {
    registry_locales()
        .iter()
        .filter(|l| match &l.enabled {
            Gate::Always(on) => *on,
            Gate::Flag { flag } => flag_on(flag),
        })
        .map(|l| Locale(l.code.as_str()))
        .collect()
}

/// `enabledLocales()`: reads the flags only when some language is gated.
pub async fn enabled_locales(flags: &crate::Flags) -> crate::Result<Vec<Locale>> {
    if !has_gated_locales() {
        return Ok(static_locales());
    }
    let state = flags.state().await?;
    Ok(locales_enabled_by(|key| state.iter().any(|(f, on)| *on && f.key() == key)))
}

/// `asLocale`: a stored string narrowed to a known locale (English otherwise).
pub fn as_locale(v: Option<&str>) -> Locale {
    v.and_then(Locale::parse).unwrap_or(DEFAULT_LOCALE)
}

/// The language whose legal texts a member reads (`legalTextLocale`): theirs when validated, the French ones otherwise.
pub fn legal_text_locale(locale: Locale) -> Locale {
    if locale.def().legal_validated {
        locale
    } else {
        Locale::parse(&registry().legal_source).unwrap_or(Locale::FR)
    }
}

fn dictionaries() -> &'static HashMap<&'static str, HashMap<String, String>> {
    static D: OnceLock<HashMap<&'static str, HashMap<String, String>>> = OnceLock::new();
    D.get_or_init(|| dictionaries::DICTIONARIES.iter().map(|(code, json)| (*code, serde_json::from_str(json).expect("dictionary"))).collect())
}

fn entry(locale: Locale, key: &str) -> Option<&'static str> {
    dictionaries().get(locale.as_str()).and_then(|d| d.get(key)).map(String::as_str)
}

/// Replaces `{name}` placeholders (`name` = JavaScript `\w+`); unknown names are left as they are.
pub fn interpolate(text: &str, vars: &Vars) -> String {
    if vars.0.is_empty() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        let name_len = after.bytes().take_while(|b| b.is_ascii_alphanumeric() || *b == b'_').count();
        if name_len > 0 && after.as_bytes().get(name_len) == Some(&b'}') {
            let name = &after[..name_len];
            match vars.get(name) {
                Some(v) => out.push_str(v),
                None => {
                    out.push('{');
                    out.push_str(name);
                    out.push('}');
                }
            }
            rest = &after[name_len + 1..];
        } else {
            out.push('{');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

/// `translate(locale, key, vars)`: the language's entry if there is one, else the English key, then placeholders filled.
pub fn translate(locale: Locale, key: &str, vars: &Vars) -> String {
    interpolate(entry(locale, key).unwrap_or(key), vars)
}

/// `t(key)` without placeholders.
pub fn t(locale: Locale, key: &str) -> String {
    translate(locale, key, &Vars::new())
}

/// CLDR plural category of a whole number (`Intl.PluralRules(tag).select(n)`), for the language of `tag`: French and
/// the other languages that put 0 in the singular (`one` for 0 and 1), Spanish, Italian and Portuguese (`many` for
/// whole millions), every other language as English (`one` for 1 only).
pub fn plural_category(tag: &str, n: i64) -> &'static str {
    let lang = tag.split('-').next().unwrap_or(tag).to_ascii_lowercase();
    let abs = n.unsigned_abs();
    let millions = abs != 0 && abs.is_multiple_of(1_000_000);
    match lang.as_str() {
        "fr" => match abs {
            0 | 1 => "one",
            _ if millions => "many",
            _ => "other",
        },
        "es" | "it" | "pt" => match abs {
            1 => "one",
            _ if millions => "many",
            _ => "other",
        },
        _ if abs == 1 => "one",
        _ => "other",
    }
}

/// `plural(locale, n, { one, other }, vars)` of translate.ts: `<other>|<category>`, then the translation of the English
/// form of the same category, then (untranslated) the English form English would use; `{n}` is `n`.
pub fn plural(locale: Locale, n: i64, one: &str, other: &str, vars: &Vars) -> String {
    let mut cat = plural_category(locale.format_tag(), n);
    // A `one` form that spells the number out ("1 comment" next to "{n} comments") only fits 1: French 0 takes `other`.
    if cat == "one" && n != 1 && !one.contains("{n}") && other.contains("{n}") {
        cat = "other";
    }
    let text = entry(locale, &format!("{other}|{cat}"))
        .or_else(|| entry(locale, if cat == "one" { one } else { other }))
        .unwrap_or(if plural_category(DEFAULT_LOCALE.format_tag(), n) == "one" { one } else { other });
    let mut all = vars.clone();
    all.0.push(("n".to_string(), n.to_string()));
    interpolate(text, &all)
}

/// The value of the first `oc_locale=` at the start of the `Cookie` header or after a `;` (`cookieLocale`).
pub fn cookie_locale(headers: &axum::http::HeaderMap) -> Option<String> {
    let cookie = crate::http::cookie_header(headers).unwrap_or_default();
    first_cookie_word(&cookie, "oc_locale=")
}

fn first_cookie_word(cookie: &str, prefix: &str) -> Option<String> {
    let mut candidates = vec![cookie];
    let mut rest = cookie;
    while let Some(i) = rest.find(';') {
        rest = &rest[i + 1..];
        candidates.push(rest.trim_start_matches(crate::text::is_js_whitespace));
    }
    for c in candidates {
        if let Some(v) = c.strip_prefix(prefix) {
            let word: String = v.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            if !word.is_empty() {
                return Some(word);
            }
        }
    }
    None
}

/// `negotiateLocale`: the best offered language of an `Accept-Language` header (decreasing q, q=0 refused, ties in
/// order, matched on the base language), or None.
pub fn negotiate_locale(header: Option<&str>, enabled: &[Locale]) -> Option<Locale> {
    let header = header.filter(|h| !h.is_empty())?;
    let mut ranked: Vec<(String, f64, usize)> = header
        .split(',')
        .enumerate()
        .map(|(i, part)| {
            let mut pieces = part.trim().split(';');
            let range = pieces.next().unwrap_or("").trim();
            let mut q = 1.0;
            for p in pieces {
                let p = p.trim();
                if let Some((k, v)) = p.split_once('=') {
                    let v = v.trim();
                    // `Number("1.2.3")` is NaN, which counts as 0.
                    if k.trim().eq_ignore_ascii_case("q") && !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
                        q = v.parse::<f64>().unwrap_or(0.0);
                    }
                }
            }
            (range.split('-').next().unwrap_or("").to_lowercase(), q, i)
        })
        .collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.2.cmp(&b.2)));
    ranked.into_iter().filter(|r| r.1 > 0.0).find_map(|r| enabled.iter().copied().find(|l| l.as_str() == r.0))
}

/// `memberLocale`: a signed-in member's language when the browser has no usable cookie: the browser's
/// (`Accept-Language`) when it matches an offered language, else the account's, else English.
pub fn member_locale(accept_language: Option<&str>, stored: Option<&str>, enabled: &[Locale]) -> Locale {
    negotiate_locale(accept_language, enabled)
        .or_else(|| stored.and_then(Locale::parse).filter(|l| enabled.contains(l)))
        .unwrap_or(DEFAULT_LOCALE)
}

/// `isOfferedLocale(cookieLocale(...))`: the `oc_locale` cookie names a language on offer.
pub fn offered_cookie_locale(headers: &axum::http::HeaderMap, enabled: &[Locale]) -> Option<Locale> {
    cookie_locale(headers).as_deref().and_then(Locale::parse).filter(|l| enabled.contains(l))
}

/// `localeOfHeaders`: the `oc_locale` cookie when that language is offered, else (for a visitor who is not signed in)
/// `Accept-Language`, else English.
pub fn locale_of_enabled(headers: &axum::http::HeaderMap, enabled: &[Locale]) -> Locale {
    if let Some(l) = cookie_locale(headers).as_deref().and_then(Locale::parse).filter(|l| enabled.contains(l)) {
        return l;
    }
    let cookie = crate::http::cookie_header(headers).unwrap_or_default();
    if has_cookie_prefix(&cookie, "oc_session=") {
        return DEFAULT_LOCALE;
    }
    let accept = headers.get(axum::http::header::ACCEPT_LANGUAGE).and_then(|v| v.to_str().ok());
    negotiate_locale(accept, enabled).unwrap_or(DEFAULT_LOCALE)
}

/// `/(?:^|;\s*)oc_session=/` (an empty session value still counts).
fn has_cookie_prefix(cookie: &str, prefix: &str) -> bool {
    cookie.starts_with(prefix) || cookie.split(';').skip(1).any(|c| c.trim_start_matches(crate::text::is_js_whitespace).starts_with(prefix))
}

/// `requestLocale(req)` (src/server/locales.ts): `locale_of_enabled` with the languages on offer right now.
pub async fn request_locale(flags: &crate::Flags, headers: &axum::http::HeaderMap) -> crate::Result<Locale> {
    Ok(locale_of_enabled(headers, &enabled_locales(flags).await?))
}

/// `localeOfRequest(req)`: `locale_of_enabled` with the always-on languages.
pub fn locale_of(headers: &axum::http::HeaderMap) -> Locale {
    locale_of_enabled(headers, &static_locales())
}
