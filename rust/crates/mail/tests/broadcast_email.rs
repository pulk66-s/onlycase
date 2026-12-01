//! # Feature: broadcast emails written by the super admin
//!
//! The super admin writes a message to members, either as text (framed by OnlyCase, links made clickable) or as a
//! complete HTML email (sent as written, with a plain-text part derived from it). `{username}` is replaced for each
//! recipient, escaped when it lands in HTML. Every copy ends with a footer in the member's language explaining why they
//! receive it.
//!
//! ## What is tested
//! `mails::broadcast`, `rich_text`, `html_to_text`, `personalize`, `broadcast_footer` (src/broadcast_email.rs,
//! src/mails.rs). Sending to the audience, counters and the admin routes belong to the moderation service.
//!
//! ## How
//! Port of the email-building assertions of `src/server/broadcasts.test.ts`; exhaustive byte comparison is in `golden.rs`.

mod common;

use common::offline;
use mail::broadcast_email::{html_to_text, js_replace_all, personalize, rich_text};
use mail::mails::{broadcast, BroadcastMessage, BroadcastRecipient};
use platform::{Locale, Settings};

fn to(username: &str) -> BroadcastRecipient {
    BroadcastRecipient { email: "alice@x.fr".into(), username: username.into() }
}

/// A text broadcast: personalized subject and body, a footer in the member's language, links clickable in the HTML part.
#[tokio::test]
async fn a_text_broadcast_is_personalized_and_framed() {
    let p = offline(Settings::development());
    let msg = BroadcastMessage { subject: "Hi {username}".into(), body: "Hello {username}, see https://onlycase.fr/news.".into(), html: None };
    let m = broadcast(&p, &to("alice"), &msg, Locale::Fr);
    assert_eq!((m.kind.as_str(), m.subject.as_str()), ("BROADCAST", "Hi alice"));
    assert!(m.text.contains("Hello alice, see https://onlycase.fr/news."));
    assert!(m.text.contains("Vous recevez cet e-mail"));
    assert!(m.html.unwrap().contains(r#"<a href="https://onlycase.fr/news""#));
}

/// An HTML broadcast is sent as written, the username escaped, and its plain-text part starts with the readable text
/// (preheader and styles left out, links written out).
#[tokio::test]
async fn an_html_broadcast_is_sent_as_written_with_a_derived_text_part() {
    let p = offline(Settings::development());
    let body = r#"<html><head><style>p{color:red}</style></head><body><div style="display:none">preheader</div><p>Bonjour {username} &amp; merci</p><a href="https://onlycase.fr/aide">Le guide</a></body></html>"#;
    let m = broadcast(&p, &to("a<li>ce"), &BroadcastMessage { subject: "News".into(), body: body.into(), html: Some(true) }, Locale::Fr);
    let html = m.html.unwrap();
    assert!(html.contains("<p>Bonjour a&lt;li&gt;ce &amp; merci</p>"));
    assert!(!html.contains("Vous recevez"), "no frame of ours around it");
    assert!(m.text.starts_with("Bonjour a<li>ce & merci\nLe guide (https://onlycase.fr/aide)\n\n--\n"), "{}", m.text);
}

/// `richText` escapes the text and only links real URLs (a trailing period is left out of the link).
#[test]
fn escapes_the_text_and_only_links_real_urls() {
    assert_eq!(
        rich_text("<b>\"Hi\"</b> https://a.fr/x?y=1&z=2.\nbye"),
        r#"&lt;b&gt;&quot;Hi&quot;&lt;/b&gt; <a href="https://a.fr/x?y=1&amp;z=2" style="color:#0a84c6">https://a.fr/x?y=1&amp;z=2</a>.<br>bye"#
    );
}

/// `personalize` replaces every `{username}`, with JavaScript replacement patterns (`$&` = the placeholder itself,
/// `$$` = `$`).
#[test]
fn personalize_replaces_every_placeholder_like_replace_all() {
    assert_eq!(personalize("{username} and {username}", "bob"), "bob and bob");
    assert_eq!(personalize("Hi {username}", "$&x"), "Hi {username}x");
    assert_eq!(personalize("Hi {username}", "a$$b"), "Hi a$b");
    assert_eq!(js_replace_all("ab-X-cd", "X", "[$`|$']"), "ab-[ab-|-cd]-cd");
    assert_eq!(personalize("no placeholder", "bob"), "no placeholder");
}

/// `htmlToText`: a link whose label is its URL (or part of it) is written once; empty labels give the URL; lists get
/// bullets; three or more line breaks become two.
#[test]
fn html_to_text_writes_links_lists_and_paragraphs() {
    assert_eq!(html_to_text(r#"<a href="https://x.fr">https://x.fr</a>"#), "https://x.fr");
    assert_eq!(html_to_text(r#"<a href="https://x.fr/long">x.fr</a>"#), "https://x.fr/long");
    assert_eq!(html_to_text(r#"<a href="https://y.fr"><b>Go</b></a>"#), "Go (https://y.fr)");
    assert_eq!(html_to_text("<ul><li>one</li><li>two</li></ul>"), "• one\n• two");
    assert_eq!(html_to_text("<p>a</p>\n\n\n\n<p>b</p>"), "a\n\nb");
    assert_eq!(html_to_text("&#xZZ; &#1114112; &copy;"), "&#xZZ; &#1114112; &copy;");
}
