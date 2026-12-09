//! Economy service: the transactional heart of OnlyCase (port of `src/server`).
//!
//! Buying cases, dealing the draws (pity, verifiable draw, shards, collection), crafting a case with shards, decrafting
//! spare copies, the collection view, the server/client seeds, trading between members, case statistics, invoices and
//! the closed-beta test budget, with their HTTP routes ([`http::router`]).
//!
//! Same database and schema as the Node service (Prisma stays the owner of migrations), same lock order, so the two can run
//! side by side during the migration.

pub mod collection;
pub mod company;
pub mod craft;
pub mod decraft;
pub mod draw;
pub mod draw_pool;
pub mod format;
pub mod http;
pub mod invoice_html;
pub mod invoices;
pub mod jsnum;
pub mod limit;
pub mod payments;
pub mod purchases;
pub mod revenue_share;
pub mod seeds;
pub mod spend_alert;
pub mod spend_alerts;
pub mod stats;
pub mod test_budget;
pub mod trades;
pub mod vat;

use std::sync::Arc;
use std::time::Duration;

use sqlx::PgPool;

pub use platform::{error, flags, time};
pub use platform::{Error, ErrorCode, Flag, Flags, Platform, Result, Settings};

/// Entry point of the service: every operation is a method of `Economy` (see the modules for each domain).
#[derive(Clone)]
pub struct Economy {
    p: Arc<Platform>,
}

impl Economy {
    pub fn new(p: Arc<Platform>) -> Self {
        Self { p }
    }

    pub fn platform(&self) -> &Arc<Platform> {
        &self.p
    }

    pub fn pool(&self) -> &PgPool {
        &self.p.pool
    }

    pub fn settings(&self) -> &Settings {
        &self.p.settings
    }

    pub fn flags(&self) -> &Flags {
        &self.p.flags
    }

    /// See [`platform::ratelimit::rate_limit`].
    pub async fn rate_limit(&self, key: &str, max: i64, window: Duration) -> Result<()> {
        platform::ratelimit::rate_limit(&self.p, key, max, window).await
    }

    /// See [`platform::ratelimit::limit_openings`].
    pub async fn limit_openings(&self, user_id: &str) -> Result<()> {
        platform::ratelimit::limit_openings(&self.p, user_id).await
    }
}
