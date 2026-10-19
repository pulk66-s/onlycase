//! Broadcast emails written by the super admin (`src/server/broadcast-email.ts`).

use std::sync::OnceLock;

use platform::i18n::{t, translate};
use platform::text::js_trim;
use platform::{vars, Locale};
use regex::{Captures, Regex};

use crate::access_email::esc;

/// Placeholders the super admin can use in a broadcast, replaced per recipient.
pub const BROADCAST_PLACEHOLDERS: [&str; 1] = ["{username}"];

/// `personalize`: every `{username}` replaced by the recipient's username, with JavaScript `replaceAll` semantics: in the
/// replacement, `$$` is `$`, `$&` the matched text, `` $` `` what precedes it and `$'` what follows it.
pub fn personalize(text: &str, username: &str) -> String {
    js_replace_all(text, "{username}", username)
}

/// `text.replaceAll(pattern, replacement)` for a string pattern (replacement patterns interpreted as in JavaScript).
pub fn js_replace_all(text: &str, pattern: &str, replacement: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for (start, m) in text.match_indices(pattern) {
        out.push_str(&text[last..start]);
        let end = start + m.len();
        let mut chars = replacement.char_indices().peekable();
        while let Some((_, c)) = chars.next() {
            if c != '$' {
                out.push(c);
                continue;
            }
            match chars.peek().map(|(_, n)| *n) {
                Some('$') => {
                    out.push('$');
                    chars.next();
                }
                Some('&') => {
                    out.push_str(m);
                    chars.next();
                }
                Some('`') => {
                    out.push_str(&text[..start]);
                    chars.next();
                }
                Some('\'') => {
                    out.push_str(&text[end..]);
                    chars.next();
                }
                _ => out.push('$'),
            }
        }
        last = end;
    }
    out.push_str(&text[last..]);
    out
}

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("valid regex"))
}

/// `richText`: escaped text with clickable links and line breaks.
pub fn rich_text(text: &str) -> String {
    static LINK: OnceLock<Regex> = OnceLock::new();
    let link = re(&LINK, r#"https?://[^\s<>"']*[^\s<>"'.,;:!?)»]"#);
    let mut out = String::new();
    let mut last = 0;
    for m in link.find_iter(text) {
        out.push_str(&esc(&text[last..m.start()]));
        let url = esc(m.as_str());
        out.push_str(&format!(r#"<a href="{url}" style="color:#0a84c6">{url}</a>"#));
        last = m.end();
    }
    out.push_str(&esc(&text[last..]));
    out.replace('\n', "<br>")
}

/// `broadcastFooter`: plain-text footer, why the member receives it.
pub fn broadcast_footer(locale: Locale, home: &str) -> String {
    translate(locale, "You receive this email because you have an OnlyCase account: {link}", &vars! { "link" => home })
}

/// `broadcastHtml`: the admin's text (already personalized) in the OnlyCase frame.
pub fn broadcast_html(subject: &str, body: &str, locale: Locale, home: &str) -> String {
    format!(
        "<!doctype html><html lang=\"{lang}\"><body style=\"margin:0;padding:24px;background:#f4f6f8;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b2631\">
<div style=\"max-width:560px;margin:0 auto;background:#fff;border-radius:14px;padding:28px\">
<div style=\"font-size:22px;font-weight:900\">Only<span style=\"color:#00aff0\">Case</span></div>
<h1 style=\"font-size:19px;margin:18px 0 12px\">{subject}</h1>
<div style=\"font-size:15px\">{body}</div>
</div>
<p style=\"max-width:560px;margin:14px auto 0;font-size:12px;color:#889;text-align:center\">{why} <a href=\"{home}\" style=\"color:#889\">OnlyCase</a></p>
</body></html>",
        lang = locale.as_str(),
        subject = esc(subject),
        body = rich_text(body),
        why = esc(&t(locale, "You receive this email because you have an OnlyCase account.")),
        home = esc(home),
    )
}

fn entity(name: &str) -> Option<&'static str> {
    Some(match name {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        "nbsp" => " ",
        "laquo" => "«",
        "raquo" => "»",
        "rsquo" => "’",
        "hellip" => "…",
        _ => return None,
    })
}

/// `htmlToText`: the plain-text part of an HTML broadcast: its readable text, links written out, hidden preheaders and
/// styles left out.
///
/// The JavaScript patterns use a back-reference (`<(head|…)\b…<\/\1>`); here each tag gets its own alternative, which
/// matches the same text. `\b`, `\d` and `\w` are ASCII, as in JavaScript.
pub fn html_to_text(html: &str) -> String {
    static BLOCKS: OnceLock<Regex> = OnceLock::new();
    static HIDDEN: OnceLock<Regex> = OnceLock::new();
    static COMMENT: OnceLock<Regex> = OnceLock::new();
    static ANCHOR: OnceLock<Regex> = OnceLock::new();
    static TAG: OnceLock<Regex> = OnceLock::new();
    static BR: OnceLock<Regex> = OnceLock::new();
    static CLOSE: OnceLock<Regex> = OnceLock::new();
    static LI: OnceLock<Regex> = OnceLock::new();
    static ENTITY: OnceLock<Regex> = OnceLock::new();
    static SPACES: OnceLock<Regex> = OnceLock::new();
    static BLANKS: OnceLock<Regex> = OnceLock::new();

    let block = |tag: &str| format!(r"<{tag}(?-u:\b)(?s:.)*?</{tag}>");
    let blocks = re(&BLOCKS, &format!("(?i){}", ["head", "style", "script", "title"].map(block).join("|")));
    let hidden_one = |tag: &str| format!(r"<{tag}(?-u:\b)[^>]*display\s*:\s*none[^>]*>(?s:.)*?</{tag}>");
    let hidden = re(&HIDDEN, &format!("(?i){}", ["div", "span", "p"].map(hidden_one).join("|")));
    let comment = re(&COMMENT, r"<!--(?s:.)*?-->");
    let anchor = re(&ANCHOR, r#"(?i)<a(?-u:\b)[^>]*href="([^"]*)"[^>]*>((?s:.)*?)</a>"#);
    let tag = re(&TAG, r"<[^>]+>");
    let br = re(&BR, r"(?i)<br\s*/?>");
    let close = re(&CLOSE, r"(?i)</(p|div|tr|h[1-6]|li|table)>");
    let li = re(&LI, r"(?i)<li(?-u:\b)[^>]*>");
    let entity_re = re(&ENTITY, r"(?i)&(#[0-9]+|#x[0-9a-f]+|[A-Za-z0-9_]+);");
    let spaces = re(&SPACES, r"[ \t]+");
    let blanks = re(&BLANKS, r"\n{3,}");

    let s = blocks.replace_all(html, "");
    let s = hidden.replace_all(&s, "");
    let s = comment.replace_all(&s, "");
    let s = anchor.replace_all(&s, |c: &Captures| {
        let href = &c[1];
        let label = tag.replace_all(&c[2], "");
        let text = js_trim(&label);
        if !text.is_empty() && text != href && !href.contains(text) {
            format!("{text} ({href})")
        } else {
            href.to_string()
        }
    });
    let s = br.replace_all(&s, "\n");
    let s = close.replace_all(&s, "\n");
    let s = li.replace_all(&s, "• ");
    let s = tag.replace_all(&s, "");
    let s = entity_re.replace_all(&s, |c: &Captures| {
        let e = &c[1];
        if let Some(num) = e.strip_prefix('#') {
            let code = if num.starts_with(['x', 'X']) { u32::from_str_radix(&num[1..], 16).ok() } else { num.parse::<u32>().ok() };
            // String.fromCodePoint throws on an invalid code point; the entity is then left as written.
            match code.and_then(char::from_u32) {
                Some(ch) => ch.to_string(),
                None => c[0].to_string(),
            }
        } else {
            entity(&e.to_lowercase()).map(str::to_string).unwrap_or_else(|| c[0].to_string())
        }
    });
    let lines: Vec<String> = s.split('\n').map(|l| js_trim(&spaces.replace_all(l, " ")).to_string()).collect();
    let joined = lines.join("\n");
    js_trim(&blanks.replace_all(&joined, "\n\n")).to_string()
}
