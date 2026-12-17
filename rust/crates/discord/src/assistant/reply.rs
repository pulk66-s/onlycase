//! What goes in and out of the assistant on Discord: the question without the bot's mention, and an answer that can be
//! posted (no mass mention, nothing `sensitive` would block, short enough for an embed).

use crate::sensitive;

/// Longest answer the bot posts (an embed description holds 4096 characters).
pub const MAX_CHARS: usize = 3800;

/// The text of a message that mentions the bot, without the mention(s).
pub fn question_text(content: &str, bot_id: u64) -> String {
    content.replace(&format!("<@{bot_id}>"), "").replace(&format!("<@!{bot_id}>"), "").trim().to_string()
}

/// The answer as it may be posted: what `sensitive` finds is replaced, `@everyone` and `@here` can't ping, and a
/// too-long answer is cut.
pub fn finish(text: &str, site_host: &str) -> String {
    let mut out = text.trim().to_string();
    for leak in sensitive::leaks(&out, site_host) {
        let found = match &leak {
            sensitive::Leak::Email(s) | sensitive::Leak::IpAddress(s) | sensitive::Leak::Secret(s) | sensitive::Leak::ForeignLink(s) => s.clone(),
        };
        out = out.replace(&found, "[retiré]");
    }
    // A zero-width space breaks the mention without changing what the reader sees.
    out = out.replace("@everyone", "@\u{200b}everyone").replace("@here", "@\u{200b}here");
    if out.chars().count() > MAX_CHARS {
        out = out.chars().take(MAX_CHARS - 1).collect::<String>().trim_end().to_string() + "…";
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_mention_goes() {
        assert_eq!(question_text("<@42> comment on échange ?", 42), "comment on échange ?");
        assert_eq!(question_text("dis <@!42>, c'est quoi un éclat", 42), "dis , c'est quoi un éclat");
        assert_eq!(question_text("<@7> salut", 42), "<@7> salut");
    }

    #[test]
    fn nothing_leaks_nothing_pings() {
        let a = finish("Écris à bob@example.com ou va sur https://evil.test/x, ou https://onlycase.fr/aide#trades. @everyone", "onlycase.fr");
        assert!(!a.contains("bob@example.com") && !a.contains("evil.test"));
        assert!(a.contains("https://onlycase.fr/aide#trades"));
        assert!(!a.contains("@everyone"));
        assert!(sensitive::leaks(&a, "onlycase.fr").is_empty());
    }

    #[test]
    fn long_answers_are_cut() {
        let a = finish(&"é".repeat(5000), "onlycase.fr");
        assert_eq!(a.chars().count(), MAX_CHARS);
        assert!(a.ends_with('…'));
    }
}
