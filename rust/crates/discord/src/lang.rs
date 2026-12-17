//! The server's two languages: English first (the server's main language), French as well.
//!
//! - What one member alone sees (ephemeral answers, forms, the link page) follows their own Discord language: French for
//!   a French client, English for any other.
//! - What everyone sees is written in English with the French right under it (`both`), or in English with a
//!   « 🇫🇷 Français » button that shows the French version to whoever clicks it (the panels).

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Lang {
    #[default]
    En,
    Fr,
}

impl Lang {
    /// From a Discord locale (`fr`, `en-US`, `pt-BR`…): French for French, English for everything else.
    pub fn from_locale(locale: &str) -> Lang {
        if locale.trim().to_ascii_lowercase().starts_with("fr") {
            Lang::Fr
        } else {
            Lang::En
        }
    }

    /// From an `Accept-Language` header: the first of English or French it lists, English if neither.
    pub fn from_accept_language(header: &str) -> Lang {
        for tag in header.split(',') {
            let tag = tag.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
            if tag.starts_with("fr") {
                return Lang::Fr;
            }
            if tag.starts_with("en") {
                return Lang::En;
            }
        }
        Lang::En
    }

    /// From the `l` parameter of a link (`fr` or `en`).
    pub fn from_code(code: &str) -> Option<Lang> {
        match code {
            "fr" => Some(Lang::Fr),
            "en" => Some(Lang::En),
            _ => None,
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Lang::En => "en",
            Lang::Fr => "fr",
        }
    }

    /// The English or the French one.
    pub fn pick<T>(self, en: T, fr: T) -> T {
        match self {
            Lang::En => en,
            Lang::Fr => fr,
        }
    }
}

/// French as a secondary line: flag, then italics (line by line, Discord's italics stop at a line break).
pub fn french(fr: &str) -> String {
    fr.lines()
        .enumerate()
        .map(|(i, l)| {
            let l = l.trim();
            match (l.is_empty(), i) {
                (true, _) => String::new(),
                (false, 0) => format!("🇫🇷 _{l}_"),
                (false, _) => format!("_{l}_"),
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// English, then the French under it: for what everyone reads.
pub fn both(en: &str, fr: &str) -> String {
    format!("{en}\n{}", french(fr))
}

/// « 2 h », « 3 d », « 10 min ».
pub fn minutes(m: i64, lang: Lang) -> String {
    if m % (24 * 60) == 0 {
        format!("{} {}", m / (24 * 60), lang.pick("d", "j"))
    } else if m % 60 == 0 {
        format!("{} h", m / 60)
    } else {
        format!("{m} min")
    }
}

/// « 1 h 05 min », « 4 min », « less than a minute ».
pub fn duration(seconds: i64, lang: Lang) -> String {
    let minutes = seconds.max(0) / 60;
    match (minutes / 60, minutes % 60) {
        (0, 0) => lang.pick("less than a minute", "moins d'une minute").into(),
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m:02} min"),
    }
}

/// « 1st », « 2nd », « 23rd » / « 1er », « 2e ».
pub fn ordinal(n: u64, lang: Lang) -> String {
    match lang {
        Lang::Fr if n == 1 => "1er".into(),
        Lang::Fr => format!("{n}e"),
        Lang::En => {
            let suffix = match (n % 10, n % 100) {
                (_, 11..=13) => "th",
                (1, _) => "st",
                (2, _) => "nd",
                (3, _) => "rd",
                _ => "th",
            };
            format!("{n}{suffix}")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locales() {
        assert_eq!(Lang::from_locale("fr"), Lang::Fr);
        assert_eq!(Lang::from_locale("en-US"), Lang::En);
        assert_eq!(Lang::from_locale("de"), Lang::En);
        assert_eq!(Lang::from_locale(""), Lang::En);
        assert_eq!(Lang::from_accept_language("fr-FR,fr;q=0.9,en;q=0.8"), Lang::Fr);
        assert_eq!(Lang::from_accept_language("de-DE,en;q=0.9,fr;q=0.8"), Lang::En);
        assert_eq!(Lang::from_accept_language("es"), Lang::En);
        assert_eq!(Lang::from_code("fr"), Some(Lang::Fr));
        assert_eq!(Lang::from_code("de"), None);
    }

    #[test]
    fn french_under_english() {
        assert_eq!(both("Hello", "Bonjour"), "Hello\n🇫🇷 _Bonjour_");
        assert_eq!(french("Un\n\n deux "), "🇫🇷 _Un_\n\n_deux_");
    }

    #[test]
    fn numbers() {
        assert_eq!(minutes(10, Lang::En), "10 min");
        assert_eq!(minutes(120, Lang::Fr), "2 h");
        assert_eq!(minutes(2 * 24 * 60, Lang::En), "2 d");
        assert_eq!(minutes(2 * 24 * 60, Lang::Fr), "2 j");
        assert_eq!(duration(30, Lang::En), "less than a minute");
        assert_eq!(duration(30, Lang::Fr), "moins d'une minute");
        assert_eq!(duration(3900, Lang::En), "1 h 05 min");
        assert_eq!([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(|n| ordinal(n, Lang::En)), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st", "111th"]);
        assert_eq!(ordinal(1, Lang::Fr), "1er");
        assert_eq!(ordinal(7, Lang::Fr), "7e");
    }
}
