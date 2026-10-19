//! Database access shared by every service.

use std::str::FromStr;

use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::PgPool;

use crate::error::Error;

/// Connection pool on the shared database. Sessions run in UTC: Prisma stores `timestamp(3)` values in UTC.
pub async fn connect(database_url: &str) -> Result<PgPool, sqlx::Error> {
    let options = PgConnectOptions::from_str(database_url)?.options([("timezone", "UTC")]);
    PgPoolOptions::new().max_connections(20).connect_with(options).await
}

/// Primary keys created by the Rust services. Prisma uses cuids; any unique text fits the `String @id` columns.
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Unique constraint violation (Prisma's P2002).
pub fn is_unique_violation(e: &Error) -> bool {
    matches!(e, Error::Db(sqlx::Error::Database(d)) if d.code().as_deref() == Some("23505"))
}
