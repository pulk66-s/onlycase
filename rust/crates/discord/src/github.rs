//! #devlog: the GitHub webhook of the OnlyCase repository (`pull_request` events). A pull request merged into the
//! default branch becomes a draft in the staff channel; nothing is posted publicly before a moderator publishes it.

use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::Sha256;

/// Checks `X-Hub-Signature-256: sha256=<hex>` (constant time).
pub fn verify_signature(secret: &[u8], body: &[u8], header: &str) -> bool {
    let Some(hex_sig) = header.strip_prefix("sha256=") else { return false };
    let Ok(sig) = hex::decode(hex_sig) else { return false };
    let mut m = Hmac::<Sha256>::new_from_slice(secret).expect("HMAC accepts any key length");
    m.update(body);
    m.verify_slice(&sig).is_ok()
}

#[derive(Debug, Deserialize)]
struct Event {
    action: String,
    pull_request: Pr,
    repository: Repo,
}

#[derive(Debug, Deserialize)]
struct Pr {
    number: u64,
    title: String,
    body: Option<String>,
    merged: Option<bool>,
    base: Base,
    #[serde(default)]
    labels: Vec<Label>,
}

#[derive(Debug, Deserialize)]
struct Base {
    #[serde(rename = "ref")]
    branch: String,
}

#[derive(Debug, Deserialize)]
struct Repo {
    default_branch: String,
}

#[derive(Debug, Deserialize)]
struct Label {
    name: String,
}

/// A draft for #devlog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevlogDraft {
    pub source_ref: String,
    pub title: String,
    pub body: String,
}

/// Prefixes of conventional commit titles that never interest members.
const QUIET_PREFIXES: [&str; 6] = ["chore", "ci", "test", "build", "style", "refactor"];
/// A label that keeps a pull request out of #devlog.
pub const SKIP_LABEL: &str = "no-devlog";
const MAX_BODY: usize = 700;

/// « feat(collection): buy cases » → (« feat », « Buy cases »).
fn split_title(title: &str) -> (Option<String>, String) {
    if let Some((head, rest)) = title.split_once(':') {
        let kind = head.split(['(', '!']).next().unwrap_or(head).trim().to_ascii_lowercase();
        if !kind.is_empty() && kind.chars().all(|c| c.is_ascii_alphabetic()) && kind.len() <= 10 {
            let rest = rest.trim();
            let mut chars = rest.chars();
            let cap = chars.next().map(|c| c.to_uppercase().collect::<String>() + chars.as_str()).unwrap_or_default();
            return (Some(kind), cap);
        }
    }
    (None, title.trim().to_string())
}

/// The first paragraph of the description, without HTML comments, checklists or headings, cut at `MAX_BODY` chars.
fn summary(body: &str) -> String {
    let mut out = String::new();
    let mut in_comment = false;
    for line in body.lines() {
        let l = line.trim();
        if l.starts_with("<!--") {
            in_comment = !l.contains("-->");
            continue;
        }
        if in_comment {
            in_comment = !l.contains("-->");
            continue;
        }
        if l.starts_with('#') || l.starts_with("- [") || l.starts_with("🤖") || l.to_ascii_lowercase().starts_with("co-authored-by") {
            if !out.is_empty() {
                break;
            }
            continue;
        }
        if l.is_empty() {
            if !out.is_empty() {
                break;
            }
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(l);
    }
    if out.chars().count() > MAX_BODY {
        out = out.chars().take(MAX_BODY - 1).collect::<String>() + "…";
    }
    out
}

/// The draft a webhook delivery calls for, if any: a pull request merged into the default branch, not quiet.
pub fn devlog_draft(event_name: &str, body: &[u8]) -> Option<DevlogDraft> {
    if event_name != "pull_request" {
        return None;
    }
    let e: Event = serde_json::from_slice(body).ok()?;
    let pr = e.pull_request;
    if e.action != "closed" || pr.merged != Some(true) || pr.base.branch != e.repository.default_branch {
        return None;
    }
    if pr.labels.iter().any(|l| l.name == SKIP_LABEL) {
        return None;
    }
    let (kind, title) = split_title(&pr.title);
    if kind.as_deref().is_some_and(|k| QUIET_PREFIXES.contains(&k)) {
        return None;
    }
    let icon = match kind.as_deref() {
        Some("feat") => "✨",
        Some("fix") => "🐛",
        Some("perf") => "⚡",
        Some("docs") => "📝",
        Some("security") | Some("sec") => "🔒",
        _ => "🔧",
    };
    Some(DevlogDraft {
        source_ref: format!("pr:{}", pr.number),
        title: format!("{icon} {title}"),
        body: summary(pr.body.as_deref().unwrap_or("")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(action: &str, merged: bool, base: &str, title: &str, body: &str, labels: &[&str]) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({
            "action": action,
            "pull_request": {
                "number": 105, "title": title, "body": body, "merged": merged, "base": { "ref": base },
                "labels": labels.iter().map(|l| serde_json::json!({ "name": l })).collect::<Vec<_>>(),
            },
            "repository": { "default_branch": "main" },
        }))
        .unwrap()
    }

    #[test]
    fn signature() {
        let body = br#"{"zen":"Keep it logically awesome."}"#;
        let mut m = Hmac::<Sha256>::new_from_slice(b"s3cret").unwrap();
        m.update(body);
        let header = format!("sha256={}", hex::encode(m.finalize().into_bytes()));
        assert!(verify_signature(b"s3cret", body, &header));
        assert!(!verify_signature(b"other", body, &header));
        assert!(!verify_signature(b"s3cret", b"{}", &header));
        assert!(!verify_signature(b"s3cret", body, "sha1=00"));
        assert!(!verify_signature(b"s3cret", body, "sha256=zz"));
    }

    #[test]
    fn a_merged_feature_becomes_a_draft() {
        let body = "<!-- template -->\n## Summary\nLes règles suivent la localisation actuelle\ndu membre.\n\nDétails techniques…\n\n🤖 Generated";
        let d = devlog_draft("pull_request", &event("closed", true, "main", "feat(jurisdiction): rules follow the current location", body, &[])).unwrap();
        assert_eq!(d, DevlogDraft {
            source_ref: "pr:105".into(),
            title: "✨ Rules follow the current location".into(),
            body: "Les règles suivent la localisation actuelle du membre.".into(),
        });
    }

    #[test]
    fn ignores_what_is_not_a_merge_into_main_and_quiet_changes() {
        assert!(devlog_draft("pull_request", &event("closed", false, "main", "feat: x", "", &[])).is_none());
        assert!(devlog_draft("pull_request", &event("opened", true, "main", "feat: x", "", &[])).is_none());
        assert!(devlog_draft("pull_request", &event("closed", true, "dev", "feat: x", "", &[])).is_none());
        assert!(devlog_draft("push", &event("closed", true, "main", "feat: x", "", &[])).is_none());
        assert!(devlog_draft("pull_request", &event("closed", true, "main", "test: resetDb waits", "", &[])).is_none());
        assert!(devlog_draft("pull_request", &event("closed", true, "main", "ci(deploy): retry", "", &[])).is_none());
        assert!(devlog_draft("pull_request", &event("closed", true, "main", "feat: secret", "", &[SKIP_LABEL])).is_none());
        assert!(devlog_draft("pull_request", b"not json").is_none());
    }

    #[test]
    fn titles_without_a_prefix_and_long_bodies() {
        let long = "a".repeat(2000);
        let d = devlog_draft("pull_request", &event("closed", true, "main", "Collection buy", &long, &[])).unwrap();
        assert_eq!(d.title, "🔧 Collection buy");
        assert_eq!(d.body.chars().count(), MAX_BODY);
        let d = devlog_draft("pull_request", &event("closed", true, "main", "fix!: crash", "", &[])).unwrap();
        assert_eq!(d.title, "🐛 Crash");
    }
}
