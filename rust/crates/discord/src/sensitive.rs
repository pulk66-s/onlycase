//! The last check before anything the bot prepared becomes public: a draft that would leak an address, a secret or a
//! link to somewhere other than the site can't be published until a moderator rewrites it.

/// Why a text can't go public.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Leak {
    Email(String),
    IpAddress(String),
    Secret(String),
    /// A link to another site than OnlyCase (a private repository, a server, a media file…).
    ForeignLink(String),
}

impl Leak {
    /// Explanation for the moderator, in their language.
    pub fn explain(&self, lang: crate::lang::Lang) -> String {
        match self {
            Leak::Email(s) => format!("{} ({s})", lang.pick("an e-mail address", "une adresse e-mail")),
            Leak::IpAddress(s) => format!("{} ({s})", lang.pick("an IP address", "une adresse IP")),
            Leak::Secret(s) => format!("{} ({}…)", lang.pick("what looks like a secret", "ce qui ressemble à un secret"), s.chars().take(8).collect::<String>()),
            Leak::ForeignLink(s) => format!("{} ({s})", lang.pick("a link outside the site", "un lien hors du site")),
        }
    }
}

fn trim_word(w: &str) -> &str {
    w.trim_matches(|c: char| !(c.is_alphanumeric() || "@._-:/+=%?&#~".contains(c))).trim_end_matches(['.', ':', ')'])
}

fn is_email(w: &str) -> bool {
    let Some((local, domain)) = w.split_once('@') else { return false };
    !local.is_empty() && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.') && domain.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

fn is_ipv4(w: &str) -> bool {
    let host = w.split(['/', ':']).next().unwrap_or(w);
    let parts: Vec<&str> = host.split('.').collect();
    parts.len() == 4 && parts.iter().all(|p| !p.is_empty() && p.len() <= 3 && p.parse::<u8>().is_ok())
}

fn is_ipv6(w: &str) -> bool {
    // At least three groups of hex separated by colons, e.g. 2001:db8::1 (not a time such as 12:30).
    let groups: Vec<&str> = w.split(':').collect();
    groups.len() >= 4 && groups.iter().all(|g| g.len() <= 4 && g.chars().all(|c| c.is_ascii_hexdigit())) && groups.iter().any(|g| g.chars().any(|c| c.is_ascii_alphabetic()) || g.is_empty())
}

const SECRET_PREFIXES: [&str; 9] = ["oc_pat_", "ghp_", "gho_", "github_pat_", "sk-", "xoxb-", "AKIA", "-----BEGIN", "Bearer"];

fn is_secret(w: &str) -> bool {
    if SECRET_PREFIXES.iter().any(|p| w.starts_with(p) && w.len() > p.len() + 6) {
        return true;
    }
    // A long run of base64/hex with both letters and digits: a key, a hash, a token.
    let long = w.len() >= 32 && w.chars().all(|c| c.is_ascii_alphanumeric() || "+/=_-".contains(c));
    long && w.chars().any(|c| c.is_ascii_digit()) && w.chars().any(|c| c.is_ascii_alphabetic())
}

fn link_host(w: &str) -> Option<&str> {
    let rest = w.strip_prefix("https://").or_else(|| w.strip_prefix("http://"))?;
    Some(rest.split(['/', '?', '#', ':']).next().unwrap_or(rest))
}

/// Everything in `text` that must not go public. `site_host` is the host of `APP_URL` (links to it are fine).
pub fn leaks(text: &str, site_host: &str) -> Vec<Leak> {
    let mut found = Vec::new();
    for raw in text.split(|c: char| c.is_whitespace() || "<>()[]{}\"'`|,;".contains(c)) {
        let w = trim_word(raw);
        if w.is_empty() {
            continue;
        }
        if let Some(host) = link_host(w) {
            let host = host.to_ascii_lowercase();
            let site = site_host.to_ascii_lowercase();
            if host != site && !host.ends_with(&format!(".{site}")) {
                found.push(Leak::ForeignLink(w.to_string()));
            }
            continue;
        }
        if is_email(w) {
            found.push(Leak::Email(w.to_string()));
        } else if is_ipv4(w) || is_ipv6(w) {
            found.push(Leak::IpAddress(w.to_string()));
        } else if is_secret(w) {
            found.push(Leak::Secret(w.to_string()));
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    const SITE: &str = "onlycase.fr";

    #[test]
    fn an_ordinary_changelog_is_fine() {
        let t = "✨ La double authentification arrive : code à 6 chiffres, 10 codes de secours. Version 1.2.3, à 12:30. Voir https://onlycase.fr/aide#2fa et https://www.onlycase.fr/fr.";
        assert_eq!(leaks(t, SITE), vec![]);
    }

    #[test]
    fn finds_what_must_stay_private() {
        let t = "Déployé sur ubuntu@57.129.182.95 (2001:db8::1), écrire à hugo@example.com ; jeton oc_pat_abcdef123456 ; clé dGhpcyBpcyBhIHNlY3JldCBrZXkgMTIzNDU2Nzg5MA== ; PR https://github.com/pulk66-s/onlycase/pull/105.";
        let found = leaks(t, SITE);
        assert!(found.contains(&Leak::IpAddress("2001:db8::1".into())), "{found:?}");
        assert!(found.contains(&Leak::Email("hugo@example.com".into())), "{found:?}");
        assert!(found.iter().any(|l| matches!(l, Leak::Email(s) if s.contains("57.129.182.95"))), "{found:?}");
        assert!(found.contains(&Leak::Secret("oc_pat_abcdef123456".into())), "{found:?}");
        assert!(found.iter().any(|l| matches!(l, Leak::Secret(s) if s.starts_with("dGhp"))), "{found:?}");
        assert!(found.contains(&Leak::ForeignLink("https://github.com/pulk66-s/onlycase/pull/105".into())), "{found:?}");
    }

    #[test]
    fn a_bare_ip_and_a_lookalike_domain() {
        assert_eq!(leaks("serveur 10.0.0.12:5432", SITE), vec![Leak::IpAddress("10.0.0.12:5432".into())]);
        assert_eq!(leaks("https://onlycase.fr.evil.io/x", SITE).len(), 1);
    }

    #[test]
    fn explanations_never_repeat_a_whole_secret() {
        let e = Leak::Secret("oc_pat_abcdef123456".into()).explain(crate::lang::Lang::Fr);
        assert!(!e.contains("123456"));
    }
}
