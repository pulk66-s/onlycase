//! #annonces: a flag switched on is the moment a feature really reaches the members (everything is deployed behind a
//! flag that is off). The bot compares the flags with the last state it saw and drafts an announcement for each flag
//! that went on; a moderator rewrites and publishes it, or ignores it.

use std::collections::BTreeMap;

use platform::Flag;

/// Flags that change nothing a member would call a feature (same list as the newsletter, `src/server/newsletter.ts`),
/// plus this bot's own flag.
pub const INTERNAL_FLAGS: [&str; 11] = [
    "signups", "beta", "ageVerification", "kycVerification", "retentionPurge", "clientErrors", "retainDeletedIdentity",
    "privateMedia", "newsletter", "jurisdictions", "discord",
];

/// One row of `FeatureFlag`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlagRow {
    pub key: String,
    pub enabled: bool,
    /// Unix milliseconds of the last switch.
    pub updated_ms: i64,
}

/// State of a flag: its row, or its default when it has none (unknown keys, from a newer Node, count as off).
fn default_of(key: &str) -> bool {
    Flag::from_key(key).map(Flag::default_enabled).unwrap_or(false)
}

/// The state to remember: every flag the bot knows of, plus every row.
pub fn snapshot(rows: &[FlagRow]) -> BTreeMap<String, bool> {
    let mut map: BTreeMap<String, bool> = Flag::ALL.iter().map(|f| (f.key().to_string(), f.default_enabled())).collect();
    for r in rows {
        map.insert(r.key.clone(), r.enabled);
    }
    map
}

/// Flags that are on now and were off in `previous`, with the time they were switched (for the draft's source ref).
/// Without a previous state (first start), nothing is announced: the bot only learns the current state.
pub fn switched_on(previous: Option<&BTreeMap<String, bool>>, rows: &[FlagRow]) -> Vec<FlagRow> {
    let Some(previous) = previous else { return Vec::new() };
    rows.iter()
        .filter(|r| r.enabled && !INTERNAL_FLAGS.contains(&r.key.as_str()))
        .filter(|r| !previous.get(&r.key).copied().unwrap_or_else(|| default_of(&r.key)))
        .cloned()
        .collect()
}

/// Title and body of the announcement draft. The labels and descriptions of the flags are written for the admin, in
/// English: the draft says so, and the moderator rewrites it for the members before publishing.
pub fn announcement(key: &str) -> (String, String) {
    match Flag::from_key(key) {
        Some(f) => (format!("✨ Nouveau sur OnlyCase : {}", f.label()), f.description().to_string()),
        None => (format!("✨ Nouveau sur OnlyCase : {key}"), String::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(key: &str, enabled: bool) -> FlagRow {
        FlagRow { key: key.into(), enabled, updated_ms: 7 }
    }

    #[test]
    fn first_start_announces_nothing() {
        assert!(switched_on(None, &[row("twoFactor", true)]).is_empty());
    }

    #[test]
    fn only_flags_that_went_on_and_are_not_internal() {
        let before = snapshot(&[row("combat", true)]);
        let now = [row("twoFactor", true), row("combat", true), row("dsa", false), row("newsletter", true), row("purchases", true)];
        // twoFactor: default off, now on. combat: already on. newsletter: internal. purchases: default on, never off.
        assert_eq!(switched_on(Some(&before), &now), vec![row("twoFactor", true)]);
    }

    #[test]
    fn a_default_on_flag_switched_off_then_on_again() {
        let before = snapshot(&[row("trading", false)]);
        assert_eq!(switched_on(Some(&before), &[row("trading", true)]), vec![row("trading", true)]);
    }

    #[test]
    fn unknown_keys_count_as_off_and_announce_with_their_key() {
        let before = snapshot(&[]);
        assert_eq!(switched_on(Some(&before), &[row("fromTheFuture", true)]).len(), 1);
        assert_eq!(announcement("fromTheFuture").0, "✨ Nouveau sur OnlyCase : fromTheFuture");
        assert_eq!(announcement("twoFactor").0, "✨ Nouveau sur OnlyCase : Two-factor authentication");
    }
}
