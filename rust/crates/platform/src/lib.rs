//! Shared foundation of the OnlyCase services (the infrastructure part of `src/server` and `src/i18n`).
//!
//! Every domain crate (economy, catalog, engagement, identity, …) builds on [`Platform`]: one database pool, the
//! settings (environment variables, read like `process.env`), the feature flags, a clock (fixed in tests, like
//! `vi.setSystemTime`) and the mail transport (captured in memory in tests, like `vi.mock("./mail")`).
//! HTTP routers of every domain share the same state, [`AppState`], so they can be merged into one server or served
//! separately.

pub mod audit;
pub mod background;
pub mod auth;
pub mod connection_log;
pub mod db;
pub mod error;
pub mod flags;
pub mod http;
pub mod i18n;
pub mod legal_hold;
pub mod list_query;
pub mod mail_transport;
pub mod media_url;
pub mod password;
pub mod ratelimit;
pub mod request_body;
pub mod retention;
pub mod session;
pub mod settings;
pub mod shutdown;
pub mod text;
pub mod time;
pub mod users;

use std::sync::Arc;

use sqlx::PgPool;

pub use error::{Error, ErrorCode, Result, Vars};
pub use flags::{Flag, Flags};
pub use i18n::Locale;
pub use mail_transport::MailTransport;
pub use settings::Settings;
pub use time::Clock;

pub struct Platform {
    pub pool: PgPool,
    pub settings: Settings,
    pub flags: Flags,
    pub clock: Clock,
    pub mailer: MailTransport,
}

/// State of every HTTP router.
pub type AppState = Arc<Platform>;

impl Platform {
    /// Production wiring: system clock, SMTP transport from `SMTP_URL` (or none).
    pub fn new(pool: PgPool, settings: Settings) -> Self {
        let mailer = MailTransport::from_settings(&settings);
        Self { flags: Flags::new(pool.clone()), pool, settings, clock: Clock::system(), mailer }
    }

    /// Tests: emails are captured in memory instead of being sent.
    pub fn for_tests(pool: PgPool, settings: Settings) -> Self {
        Self { flags: Flags::new(pool.clone()), pool, settings, clock: Clock::system(), mailer: MailTransport::memory() }
    }

    /// Now, to the millisecond (see [`Clock`]).
    pub fn now(&self) -> chrono::NaiveDateTime {
        self.clock.now()
    }
}
