//! The help guide of the site, as the assistant reads it: `assets/help-en.json` and `assets/help-fr.json`, exported from
//! `src/components/help-content.ts` (`npm run discord:help`). Pages and sections follow the flags, like on the site: the
//! assistant never explains a feature that is switched off.

use std::collections::BTreeMap;

use serde::Deserialize;

use crate::lang::Lang;

static HELP_EN: &str = include_str!("../../assets/help-en.json");
static HELP_FR: &str = include_str!("../../assets/help-fr.json");

#[derive(Debug, Clone, Deserialize)]
pub struct Page {
    pub id: String,
    pub group: String,
    /// Shown only while all of these are on.
    #[serde(default)]
    pub flags: Vec<String>,
    pub title: String,
    pub lede: String,
    #[serde(rename = "where")]
    pub place: String,
    pub sections: Vec<Section>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Section {
    pub h: String,
    pub lines: Vec<String>,
    #[serde(default)]
    pub flags: Vec<String>,
    #[serde(default, rename = "unlessFlags")]
    pub unless_flags: Vec<String>,
}

/// Every page of the guide in one language. The files are compiled in: a broken export fails the tests, not the bot.
pub fn pages(lang: Lang) -> Vec<Page> {
    serde_json::from_str(lang.pick(HELP_EN, HELP_FR)).expect("assets/help-*.json")
}

/// The flag state as the site sees it: `flags[key]`, unknown keys off.
pub type FlagState = BTreeMap<String, bool>;

fn on(flags: &FlagState, key: &str) -> bool {
    flags.get(key).copied().unwrap_or(false)
}

fn group(group: &str) -> &str {
    match group {
        "creator" => "creators",
        "beta" => "beta",
        _ => "members",
    }
}

/// The guide in plain text for the prompt: the pages and sections the members can see now, each with its link
/// (`help_url`: the help page in the guide's language).
pub fn render(pages: &[Page], flags: &FlagState, help_url: &str) -> String {
    let mut out = String::new();
    for p in pages.iter().filter(|p| p.flags.iter().all(|f| on(flags, f))) {
        out.push_str(&format!("## {} ({}#{}, for {})\n→ {}\n{}\n", p.title, help_url, p.id, group(&p.group), p.place, p.lede));
        for s in p.sections.iter().filter(|s| s.flags.iter().all(|f| on(flags, f)) && !s.unless_flags.iter().any(|f| on(flags, f))) {
            out.push_str(&format!("### {}\n", s.h));
            for l in &s.lines {
                out.push_str(l);
                out.push('\n');
            }
        }
        if let Some(n) = &p.note {
            out.push_str(&format!("Note: {n}\n"));
        }
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all_on(pages: &[Page]) -> FlagState {
        let mut f = FlagState::new();
        for p in pages {
            for k in p.flags.iter().chain(p.sections.iter().flat_map(|s| s.flags.iter())) {
                f.insert(k.clone(), true);
            }
        }
        f
    }

    #[test]
    fn both_languages_have_the_same_pages() {
        let ids = |l| pages(l).into_iter().map(|p| p.id).collect::<Vec<_>>();
        assert_eq!(ids(Lang::En), ids(Lang::Fr));
        assert_ne!(pages(Lang::En)[0].title, pages(Lang::Fr)[0].title);
    }

    #[test]
    fn the_export_parses_and_follows_the_flags() {
        let pages = pages(Lang::Fr);
        assert!(pages.len() > 10);
        assert!(pages.iter().any(|p| p.id == "basics"));
        let mut flags = all_on(&pages);
        let full = render(&pages, &flags, "https://onlycase.fr/aide");
        assert!(full.contains("https://onlycase.fr/aide#trades"));
        assert!(!full.contains("[["));
        // Trading off: its page is gone, like on the site.
        flags.insert("trading".into(), false);
        let without = render(&pages, &flags, "https://onlycase.fr/aide");
        assert!(!without.contains("/aide#trades"));
        assert!(without.len() < full.len());
        // Everything off but the pages without a flag.
        let bare = render(&pages, &FlagState::new(), "https://onlycase.fr/aide");
        assert!(bare.contains("/aide#basics") && !bare.contains("/aide#open"));
    }

    #[test]
    fn a_section_hidden_while_a_flag_is_on() {
        let pages = vec![Page {
            id: "x".into(),
            group: "member".into(),
            flags: vec![],
            title: "T".into(),
            lede: "L".into(),
            place: "P".into(),
            sections: vec![
                Section { h: "old way".into(), lines: vec![], flags: vec![], unless_flags: vec!["new".into()] },
                Section { h: "new way".into(), lines: vec![], flags: vec!["new".into()], unless_flags: vec![] },
            ],
            note: None,
        }];
        let off = render(&pages, &FlagState::new(), "u");
        assert!(off.contains("old way") && !off.contains("new way"));
        let on = render(&pages, &FlagState::from([("new".to_string(), true)]), "u");
        assert!(!on.contains("old way") && on.contains("new way"));
    }
}
