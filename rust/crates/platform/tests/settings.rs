//! # Feature: configuration from the environment
//!
//! The services read the same variables as Node, with `process.env` semantics: unset is different from empty. Helpers
//! reproduce the small functions of the TS code: `appUrl()` (default `http://localhost:3000`, trailing slash removed),
//! the seed master key (64 hex characters; a development fallback outside production; checked when used), the test
//! budget modes, the super admin email (trimmed, lowercased, empty = none) and the storage folder.
//!
//! ## What is tested
//! `Settings` (src/settings.rs).
//!
//! ## How
//! Settings built from explicit variable lists.

use platform::settings::DEV_FALLBACK_KEY;
use platform::Settings;

fn with(vars: &[(&str, &str)]) -> Settings {
    Settings::from_vars(vars.iter().map(|(k, v)| (k.to_string(), v.to_string())))
}

/// `var` is `process.env[key]`: unset is `None`, empty is `Some("")`; `with`/`without` change one variable.
#[test]
fn variables_keep_the_difference_between_unset_and_empty() {
    let s = with(&[("A", ""), ("B", "1")]);
    assert_eq!((s.var("A"), s.var("B"), s.var("C")), (Some(""), Some("1"), None));
    assert!(s.is("B", "1") && !s.is("A", "1"));
    let s = s.with("C", "x").without("B");
    assert_eq!((s.var("B"), s.var("C")), (None, Some("x")));
    assert_eq!(Settings::development().var("PAYMENT_PROVIDER"), Some("mock"));
}

/// Only `NODE_ENV=production` is production.
#[test]
fn production_is_node_env_production() {
    assert!(with(&[("NODE_ENV", "production")]).production());
    assert!(!with(&[("NODE_ENV", "development")]).production());
    assert!(!with(&[]).production());
}

/// `APP_URL ?? "http://localhost:3000"` without one trailing slash (an empty APP_URL stays empty, as `??` keeps it).
#[test]
fn app_url_defaults_and_loses_its_trailing_slash() {
    assert_eq!(with(&[]).app_url(), "http://localhost:3000");
    assert_eq!(with(&[("APP_URL", "https://onlycase.fr/")]).app_url(), "https://onlycase.fr");
    assert_eq!(with(&[("APP_URL", "https://onlycase.fr//")]).app_url(), "https://onlycase.fr/");
    assert_eq!(with(&[("APP_URL", "")]).app_url(), "");
}

/// A valid key is used as is; an invalid one is an error; none: the fallback in development, an error in production.
#[test]
fn the_seed_master_key_is_checked_when_used() {
    let key = "ab".repeat(32);
    assert_eq!(with(&[("SEED_MASTER_KEY", &key)]).seed_master_key().unwrap(), key);
    assert!(with(&[("SEED_MASTER_KEY", "short")]).seed_master_key().is_err());
    assert_eq!(with(&[]).seed_master_key().unwrap(), DEV_FALLBACK_KEY);
    assert_eq!(with(&[("SEED_MASTER_KEY", "")]).seed_master_key().unwrap(), DEV_FALLBACK_KEY);
    let e = with(&[("NODE_ENV", "production")]).seed_master_key().unwrap_err();
    assert_eq!(e.message(), "SEED_MASTER_KEY is missing");
}

/// `TEST_BUDGET=1` is the budget mode, `TEST_BUDGET=unlimited` unlimited play money, anything else neither.
#[test]
fn test_budget_modes() {
    assert!(with(&[("TEST_BUDGET", "1")]).test_budget_enabled());
    assert!(with(&[("TEST_BUDGET", "unlimited")]).unlimited_play_money());
    let other = with(&[("TEST_BUDGET", "true")]);
    assert!(!other.test_budget_enabled() && !other.unlimited_play_money());
}

/// The super admin email is trimmed (JavaScript white space) and lowercased; empty or blank means none.
#[test]
fn super_admin_email_is_normalised() {
    assert_eq!(with(&[("SUPER_ADMIN_EMAIL", "\u{feff} Boss@X.Test ")]).super_admin_email().as_deref(), Some("boss@x.test"));
    assert_eq!(with(&[("SUPER_ADMIN_EMAIL", "  ")]).super_admin_email(), None);
    assert_eq!(with(&[]).super_admin_email(), None);
}

/// `STORAGE_DIR` with the `storage` default.
#[test]
fn storage_dir_defaults_to_storage() {
    assert_eq!(with(&[]).storage_dir(), "storage");
    assert_eq!(with(&[("STORAGE_DIR", "/data")]).storage_dir(), "/data");
}
