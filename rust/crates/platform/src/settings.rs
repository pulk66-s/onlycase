//! Environment variables, read like `process.env` (an unset variable is `None`, an empty one `Some("")`).
//! Captured once at start-up; tests build their own with [`Settings::with`].

use std::collections::HashMap;

use crate::error::{Error, Result};

#[derive(Debug, Clone, Default)]
pub struct Settings {
    vars: HashMap<String, String>,
}

/// Development fallback of the seed master key (no security at all), as in `src/server/seeds.ts`.
pub const DEV_FALLBACK_KEY: &str = "0000000000000000000000000000000000000000000000000000000000000000";

impl Settings {
    pub fn from_env() -> Self {
        Self { vars: std::env::vars().collect() }
    }

    pub fn from_vars<K: Into<String>, V: Into<String>>(vars: impl IntoIterator<Item = (K, V)>) -> Self {
        Self { vars: vars.into_iter().map(|(k, v)| (k.into(), v.into())).collect() }
    }

    /// Development and tests: `PAYMENT_PROVIDER=mock`, nothing else set.
    pub fn development() -> Self {
        Self::from_vars([("PAYMENT_PROVIDER", "mock")])
    }

    pub fn with(mut self, key: &str, value: &str) -> Self {
        self.vars.insert(key.to_string(), value.to_string());
        self
    }

    pub fn without(mut self, key: &str) -> Self {
        self.vars.remove(key);
        self
    }

    /// `process.env[key]`.
    pub fn var(&self, key: &str) -> Option<&str> {
        self.vars.get(key).map(String::as_str)
    }

    /// `process.env[key] === value`.
    pub fn is(&self, key: &str, value: &str) -> bool {
        self.var(key) == Some(value)
    }

    /// `process.env.NODE_ENV === "production"`.
    pub fn production(&self) -> bool {
        self.is("NODE_ENV", "production")
    }

    /// `appUrl()`: `APP_URL` (default `http://localhost:3000`) without its trailing slash.
    pub fn app_url(&self) -> String {
        let url = self.var("APP_URL").unwrap_or("http://localhost:3000");
        url.strip_suffix('/').unwrap_or(url).to_string()
    }

    /// `masterKey()`: checked when used, like in Node (a missing key only breaks the draws, not the whole service).
    pub fn seed_master_key(&self) -> Result<String> {
        match self.var("SEED_MASTER_KEY").filter(|k| !k.is_empty()) {
            Some(key) if key.len() == 64 && key.chars().all(|c| c.is_ascii_hexdigit()) => Ok(key.to_string()),
            Some(_) => Err(Error::internal("SEED_MASTER_KEY must be 64 hexadecimal characters")),
            None if self.production() => Err(Error::internal("SEED_MASTER_KEY is missing")),
            None => Ok(DEV_FALLBACK_KEY.to_string()),
        }
    }

    /// `TEST_BUDGET=1`.
    pub fn test_budget_enabled(&self) -> bool {
        self.is("TEST_BUDGET", "1")
    }

    /// `TEST_BUDGET=unlimited`.
    pub fn unlimited_play_money(&self) -> bool {
        self.is("TEST_BUDGET", "unlimited")
    }

    /// `superAdminEmail()`: trimmed, lowercased, `None` when unset or empty.
    pub fn super_admin_email(&self) -> Option<String> {
        self.var("SUPER_ADMIN_EMAIL").map(|e| crate::text::js_trim(e).to_lowercase()).filter(|e| !e.is_empty())
    }

    /// `STORAGE_DIR` (default `storage`).
    pub fn storage_dir(&self) -> String {
        self.var("STORAGE_DIR").unwrap_or("storage").to_string()
    }
}
