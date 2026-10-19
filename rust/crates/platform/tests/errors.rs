//! # Feature: the error contract of the API
//!
//! Every refusal has a code with a fixed HTTP status (`src/server/errors.ts`), and a message written as an English
//! template with `{placeholders}`: the template is the translation key, the placeholders are filled afterwards. Without
//! a template, the code is its own message. A unique-constraint violation (Prisma's P2002) must be recognisable so that
//! idempotent requests can pick up the row created by a concurrent one.
//!
//! ## What is tested
//! `ErrorCode` (`as_str`, `status`, `ALL`), `Error::{app, msg, with_vars, invalid, internal, code, message}`,
//! `Error::is_unique_violation` (src/error.rs, src/db.rs).
//!
//! ## How
//! The code → status table and the default messages are compared with `new AppError(code)` for every code of
//! `errors.ts` (golden vectors); the unique violation is produced on a real database.

mod common;

use common::golden;
use platform::error::Issue;
use platform::{vars, Error, ErrorCode};

/// Every code of `errors.ts` exists in Rust with the same status, the code being its own message; and Rust has no
/// code that TypeScript does not have.
#[test]
fn every_code_has_the_status_of_the_typescript_table() {
    let g = golden();
    let statuses = g["statuses"].as_array().unwrap();
    assert_eq!(statuses.len(), ErrorCode::ALL.len());
    for s in statuses {
        let code = ErrorCode::ALL.iter().find(|c| c.as_str() == s["code"].as_str().unwrap()).unwrap_or_else(|| panic!("missing {s}"));
        assert_eq!(u64::from(code.status()), s["status"].as_u64().unwrap(), "{s}");
        assert_eq!(Error::app(*code).message(), s["message"].as_str().unwrap());
    }
}

/// A template keeps its placeholders until they are filled: `message()` interpolates, the template stays the key.
#[test]
fn templates_and_vars_are_kept_apart() {
    let e = Error::with_vars(ErrorCode::INVALID_INPUT, "Ask for between 1 € and {max} €.", vars! { "max" => 1000 });
    assert_eq!(e.message(), "Ask for between 1 € and 1000 €.");
    assert_eq!(e.code(), Some(ErrorCode::INVALID_INPUT));
    match &e {
        Error::App { template, vars, .. } => {
            assert_eq!(template, "Ask for between 1 € and {max} €.");
            assert_eq!(vars.get("max"), Some("1000"));
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(Error::msg(ErrorCode::NOT_FOUND, "Gone.").message(), "Gone.");
    assert_eq!(Error::with_message(ErrorCode::NOT_FOUND, "Gone.").message(), "Gone.");
}

/// Invalid bodies and internal errors carry no code; an invalid body lists its issue with its path.
#[test]
fn invalid_and_internal_errors_have_no_app_code() {
    let e = Error::invalid(&["items", "0"], "Pick a reason.");
    assert_eq!(e.code(), None);
    match e {
        Error::InvalidBody(issues) => assert_eq!(issues, vec![Issue { path: vec!["items".into(), "0".into()], message: "Pick a reason.".into() }]),
        other => panic!("{other:?}"),
    }
    let i = Error::internal("boom");
    assert_eq!((i.code(), i.message()), (None, "boom".to_string()));
}

/// Inserting the same primary key twice is a unique violation; other database errors are not.
#[tokio::test]
async fn a_unique_violation_is_recognised() {
    let db = test_support::TestDb::new().await;
    let insert = || sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('k', true, now())"#).execute(&db.pool);
    insert().await.unwrap();
    let dup = Error::from(insert().await.unwrap_err());
    assert!(dup.is_unique_violation());
    let other = Error::from(sqlx::query("SELECT * FROM nope").execute(&db.pool).await.unwrap_err());
    assert!(!other.is_unique_violation());
    assert!(!Error::app(ErrorCode::NOT_FOUND).is_unique_violation());
}
