//! The Discord roles an OnlyCase account gives. The bot owns these roles: it adds the ones an account earns and
//! removes the others, and never touches a role it doesn't manage.

use std::collections::BTreeSet;

use engagement::rules::quests::{level_of, LEVEL_TITLES};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ManagedRole {
    /// Linked account of an adult in good standing: opens the members' channels.
    Member,
    /// Active creator whose identity is verified.
    Creator,
    /// OnlyCase moderator (ADMIN role on the site).
    Staff,
    /// Beta level, 1-based, capped at the number of titles (`LEVEL_TITLES`).
    Level(u8),
}

impl ManagedRole {
    /// Every role the bot manages, in the order /setup creates them.
    pub fn all() -> Vec<ManagedRole> {
        let mut v = vec![ManagedRole::Member, ManagedRole::Creator, ManagedRole::Staff];
        v.extend((1..=LEVEL_TITLES.len() as u8).map(ManagedRole::Level));
        v
    }

    /// Name of the role on Discord (also its key in the stored setup).
    pub fn name(self) -> String {
        match self {
            ManagedRole::Member => "OnlyCase · Member".into(),
            ManagedRole::Creator => "OnlyCase · Creator".into(),
            ManagedRole::Staff => "OnlyCase · Staff".into(),
            ManagedRole::Level(n) => format!("Beta · {}", Self::title(n)),
        }
    }

    /// Names of earlier layouts (French until 17/12/2026, bilingual until 18/12/2026): /setup finds the role by them
    /// and renames it, so members keep it.
    pub fn legacy_names(self) -> Vec<String> {
        match self {
            ManagedRole::Member => vec!["OnlyCase · Member · Membre".into(), "OnlyCase · Membre".into()],
            ManagedRole::Creator => vec!["OnlyCase · Creator · Créateur".into(), "OnlyCase · Créateur".into()],
            ManagedRole::Staff => vec![],
            ManagedRole::Level(n) => vec![format!("Bêta · {}", Self::title(n))],
        }
    }

    fn title(n: u8) -> &'static str {
        LEVEL_TITLES[(n.clamp(1, LEVEL_TITLES.len() as u8) - 1) as usize]
    }
}

/// What the bot reads of an account (see `link::account_state`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AccountState {
    pub email_verified: bool,
    /// Ticked « I am 18 or older » at sign-up.
    pub adult_declared: bool,
    /// Age checked by the provider (`ageVerifiedAt`).
    pub age_verified: bool,
    pub banned: bool,
    /// Closed or taken down: treated as gone.
    pub deleted: bool,
    pub admin: bool,
    /// Has an active creator profile with a verified identity.
    pub verified_creator: bool,
    pub beta_points: i64,
}

/// The flags that change the roles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RoleRules {
    /// Flag `ageVerification`: the provider's check is required (otherwise the sign-up declaration is enough, as on the site).
    pub age_verification: bool,
    /// Flag `betaScore`: beta level roles.
    pub beta_levels: bool,
}

/// Is the account an adult in good standing, i.e. allowed in the members' channels?
pub fn in_good_standing(a: &AccountState, rules: RoleRules) -> bool {
    !a.deleted && !a.banned && a.email_verified && a.adult_declared && (a.age_verified || !rules.age_verification)
}

/// The managed roles an account should have. An account that is not in good standing gets none at all.
pub fn desired(a: &AccountState, rules: RoleRules) -> BTreeSet<ManagedRole> {
    let mut roles = BTreeSet::new();
    if !in_good_standing(a, rules) {
        return roles;
    }
    roles.insert(ManagedRole::Member);
    if a.verified_creator {
        roles.insert(ManagedRole::Creator);
    }
    if a.admin {
        roles.insert(ManagedRole::Staff);
    }
    if rules.beta_levels {
        let level = level_of(a.beta_points.max(0)).level;
        roles.insert(ManagedRole::Level(level.clamp(1, LEVEL_TITLES.len() as i64) as u8));
    }
    roles
}

/// Roles to add and to remove so that `current` (managed roles the member holds) becomes `wanted`.
pub fn diff(current: &BTreeSet<ManagedRole>, wanted: &BTreeSet<ManagedRole>) -> (Vec<ManagedRole>, Vec<ManagedRole>) {
    (wanted.difference(current).copied().collect(), current.difference(wanted).copied().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const STRICT: RoleRules = RoleRules { age_verification: true, beta_levels: true };

    fn adult() -> AccountState {
        AccountState { email_verified: true, adult_declared: true, age_verified: true, ..Default::default() }
    }

    #[test]
    fn a_verified_adult_is_a_member_at_level_one() {
        assert_eq!(desired(&adult(), STRICT), BTreeSet::from([ManagedRole::Member, ManagedRole::Level(1)]));
    }

    #[test]
    fn nothing_without_the_verified_age_while_the_check_is_required() {
        let a = AccountState { age_verified: false, ..adult() };
        assert!(desired(&a, STRICT).is_empty());
        let relaxed = RoleRules { age_verification: false, ..STRICT };
        assert!(desired(&a, relaxed).contains(&ManagedRole::Member));
        // The sign-up declaration is never optional.
        let undeclared = AccountState { adult_declared: false, ..a };
        assert!(desired(&undeclared, relaxed).is_empty());
    }

    #[test]
    fn banned_deleted_or_unverified_get_nothing_even_staff() {
        for a in [
            AccountState { banned: true, admin: true, ..adult() },
            AccountState { deleted: true, verified_creator: true, ..adult() },
            AccountState { email_verified: false, ..adult() },
        ] {
            assert!(desired(&a, STRICT).is_empty(), "{a:?}");
        }
    }

    #[test]
    fn creator_staff_and_level() {
        let a = AccountState { admin: true, verified_creator: true, beta_points: 100, ..adult() };
        assert_eq!(
            desired(&a, STRICT),
            BTreeSet::from([ManagedRole::Member, ManagedRole::Creator, ManagedRole::Staff, ManagedRole::Level(4)])
        );
        assert_eq!(ManagedRole::Level(4).name(), "Beta · Bug hunter");
        assert_eq!(ManagedRole::Level(4).legacy_names(), ["Bêta · Bug hunter"]);
    }

    #[test]
    fn levels_past_the_titles_stay_on_the_last_role_and_follow_the_flag() {
        let a = AccountState { beta_points: 1_000_000, ..adult() };
        assert!(desired(&a, STRICT).contains(&ManagedRole::Level(12)));
        assert!(!desired(&a, RoleRules { beta_levels: false, ..STRICT }).iter().any(|r| matches!(r, ManagedRole::Level(_))));
    }

    #[test]
    fn diff_adds_and_removes_only_what_changes() {
        let current = BTreeSet::from([ManagedRole::Member, ManagedRole::Level(2)]);
        let wanted = BTreeSet::from([ManagedRole::Member, ManagedRole::Level(3)]);
        assert_eq!(diff(&current, &wanted), (vec![ManagedRole::Level(3)], vec![ManagedRole::Level(2)]));
    }

    #[test]
    fn fifteen_distinct_role_names() {
        let names: BTreeSet<String> = ManagedRole::all().into_iter().map(ManagedRole::name).collect();
        assert_eq!(names.len(), 15);
    }
}
