//! Languages (`src/i18n/config.ts`, `translate.ts`, `server.tsx`).
//!
//! English is the source language and the English text is the key. The French dictionary is the one of the Node code,
//! exported as JSON by `rust/tools/export-i18n.ts` (re-run it whenever `src/i18n/fr` changes).

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::error::Vars;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Locale {
    #[default]
    En,
    Fr,
}

pub const LOCALES: [Locale; 2] = [Locale::En, Locale::Fr];
pub const DEFAULT_LOCALE: Locale = Locale::En;
pub const LOCALE_COOKIE: &str = "oc_locale";

impl Locale {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::En => "en",
            Self::Fr => "fr",
        }
    }

    /// `isLocale`.
    pub fn parse(v: &str) -> Option<Self> {
        match v {
            "en" => Some(Self::En),
            "fr" => Some(Self::Fr),
            _ => None,
        }
    }

    /// Regional tag used to format dates, numbers and amounts (`LOCALE_FORMAT_TAGS`).
    pub fn format_tag(self) -> &'static str {
        match self {
            Self::En => "en-GB",
            Self::Fr => "fr-FR",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::En => "English",
            Self::Fr => "Français",
        }
    }
}

/// `asLocale`: a stored string narrowed to a supported locale (English otherwise).
pub fn as_locale(v: Option<&str>) -> Locale {
    v.and_then(Locale::parse).unwrap_or(DEFAULT_LOCALE)
}

fn french() -> &'static HashMap<String, String> {
    static FR: OnceLock<HashMap<String, String>> = OnceLock::new();
    FR.get_or_init(|| serde_json::from_str(include_str!("fr.json")).expect("fr.json"))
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

/// `translate(locale, key, vars)`: the French entry if there is one, else the English key, then placeholders filled.
pub fn translate(locale: Locale, key: &str, vars: &Vars) -> String {
    let text = match locale {
        Locale::Fr => french().get(key).map(String::as_str).unwrap_or(key),
        Locale::En => key,
    };
    interpolate(text, vars)
}

/// `t(key)` without placeholders.
pub fn t(locale: Locale, key: &str) -> String {
    translate(locale, key, &Vars::new())
}

/// `localeOfRequest`: `/(?:^|;\s*)oc_locale=(\w+)/` on the `Cookie` header; the first match decides (English when it
/// is not a supported locale, or when nothing matches).
pub fn locale_of(headers: &axum::http::HeaderMap) -> Locale {
    let cookie = crate::http::cookie_header(headers).unwrap_or_default();
    let mut candidates = vec![cookie.as_str()];
    let mut rest = cookie.as_str();
    while let Some(i) = rest.find(';') {
        rest = &rest[i + 1..];
        candidates.push(rest.trim_start_matches(crate::text::is_js_whitespace));
    }
    for c in candidates {
        if let Some(v) = c.strip_prefix("oc_locale=") {
            let word: String = v.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            if !word.is_empty() {
                return Locale::parse(&word).unwrap_or(DEFAULT_LOCALE);
            }
        }
    }
    DEFAULT_LOCALE
}
