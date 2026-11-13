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
    serde_json::from_str(&lone_surrogates_to_replacement(include_str!("../golden.json"))).unwrap()
}

/// `JSON.stringify` writes a lone UTF-16 surrogate (a `slice` that cut an emoji in half) as `\udxxx`, which a Rust
/// string cannot hold. Node sends it as U+FFFD once encoded in UTF-8, so the expected text reads `�` there.
fn lone_surrogates_to_replacement(json: &str) -> String {
    fn surrogate_at(b: &[u8], i: usize) -> Option<u16> {
        let esc = b.get(i..i + 6)?;
        if esc[0] != b'\\' || esc[1] != b'u' {
            return None;
        }
        let n = u16::from_str_radix(std::str::from_utf8(&esc[2..]).ok()?, 16).ok()?;
        (0xd800..=0xdfff).contains(&n).then_some(n)
    }
    let b = json.as_bytes();
    let mut out = String::with_capacity(json.len());
    let mut i = 0;
    let mut backslashes = 0;
    while i < b.len() {
        if b[i] == b'\\' && backslashes % 2 == 0 {
            if let Some(hi) = surrogate_at(b, i) {
                let paired = (0xd800..0xdc00).contains(&hi) && surrogate_at(b, i + 6).is_some_and(|lo| lo >= 0xdc00);
                if paired {
                    out.push_str(&json[i..i + 12]);
                    i += 12;
                } else {
                    out.push_str("\\ufffd");
                    i += 6;
                }
                backslashes = 0;
                continue;
            }
        }
        backslashes = if b[i] == b'\\' { backslashes + 1 } else { 0 };
        let len = json[i..].chars().next().map_or(1, char::len_utf8);
        out.push_str(&json[i..i + len]);
        i += len;
    }
    out
}

/// Rows of the email log: (to, kind, subject, status, error).
pub async fn log_rows(pool: &PgPool) -> Vec<(String, String, String, String, Option<String>)> {
    sqlx::query_as(r#"SELECT "to", "kind", "subject", "status"::text, "error" FROM "EmailLog" ORDER BY "createdAt", "id""#).fetch_all(pool).await.unwrap()
}
