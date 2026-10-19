//! Helpers shared by the mail test files. No logic under test lives here.
#![allow(dead_code)]

use std::sync::Arc;

use platform::{Clock, Flags, MailTransport, Platform, Settings};
use sqlx::PgPool;

/// The settings the golden vectors were produced with (`TZ=Europe/Paris APP_URL=https://onlycase.fr`).
pub fn golden_settings() -> Settings {
    Settings::development().with("TZ", "Europe/Paris").with("APP_URL", "https://onlycase.fr")
}

/// A platform that never touches its database (pure template tests).
pub fn offline(settings: Settings) -> Platform {
    let pool = sqlx::postgres::PgPoolOptions::new().connect_lazy("postgres://nobody@127.0.0.1:1/none").unwrap();
    Platform::for_tests(pool, settings)
}

/// A platform on a test database, with the given mail transport.
pub fn with_transport(pool: PgPool, settings: Settings, mailer: MailTransport) -> Arc<Platform> {
    Arc::new(Platform { flags: Flags::new(pool.clone()), pool, settings, clock: Clock::system(), mailer })
}

pub fn golden() -> serde_json::Value {
    serde_json::from_str(include_str!("../golden.json")).unwrap()
}

/// Rows of the email log: (to, kind, subject, status, error).
pub async fn log_rows(pool: &PgPool) -> Vec<(String, String, String, String, Option<String>)> {
    sqlx::query_as(r#"SELECT "to", "kind", "subject", "status"::text, "error" FROM "EmailLog" ORDER BY "createdAt", "id""#).fetch_all(pool).await.unwrap()
}
