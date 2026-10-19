//! # Feature: passwords
//!
//! Passwords are hashed with scrypt (N=16384, r=8, p=1, 64 bytes, 16-byte salt) and stored as
//! `scrypt$16384$8$1$<salt>$<hash>`. Accounts created by the Node service must keep signing in once Rust serves the
//! route, and the other way round. An unknown account or a malformed hash costs the same computation (no timing leak)
//! and never matches. A new password needs 10 to 128 characters and must not contain the local part of the email when
//! it has 4 characters or more.
//!
//! ## What is tested
//! `hash_password`, `verify_password`, `node_base64`, `assert_strong_password` (src/password.rs).
//!
//! ## How
//! Hashes made by Node's `hashPassword` (golden vectors) are verified in Rust; hashes made in Rust are verified by
//! Node's `verifyPassword` (`npx tsx rust/tools/platform-verify-password.ts`, run by the test); the strength rules are
//! compared with `assertStrongPassword` on 12 inputs.

mod common;

use std::io::Write;
use std::process::{Command, Stdio};

use common::golden;
use platform::password::{assert_strong_password, hash_password, node_base64, verify_password};
use platform::ErrorCode;

/// Hashes made by Node verify in Rust with the right password, and not with a wrong one.
#[tokio::test]
async fn node_hashes_verify_in_rust() {
    for v in golden()["passwords"].as_array().unwrap() {
        let (password, hash) = (v["password"].as_str().unwrap(), v["hash"].as_str().unwrap());
        assert!(verify_password(password, Some(hash)).await, "{password:?}");
        assert!(!verify_password(&format!("{password}x"), Some(hash)).await);
    }
}

/// Hashes made in Rust have Node's format and verify with Node's `verifyPassword`; wrong passwords don't.
#[tokio::test]
async fn rust_hashes_verify_in_node() {
    let mut pairs = Vec::new();
    for password in ["onlycase-dev", "pâssword-ünicode-😀", ""] {
        let hash = hash_password(password).await;
        let parts: Vec<&str> = hash.split('$').collect();
        assert_eq!(&parts[..4], &["scrypt", "16384", "8", "1"]);
        assert_eq!((node_base64(parts[4]).len(), node_base64(parts[5]).len()), (16, 64));
        pairs.push(serde_json::json!({ "password": password, "hash": hash }));
        pairs.push(serde_json::json!({ "password": format!("{password}x"), "hash": hash }));
    }
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../..");
    let mut child = Command::new("npx")
        .args(["tsx", "rust/tools/platform-verify-password.ts"])
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("npx is needed for this test");
    child.stdin.take().unwrap().write_all(serde_json::to_string(&pairs).unwrap().as_bytes()).unwrap();
    let out = child.wait_with_output().unwrap();
    let results: Vec<bool> = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(results, vec![true, false, true, false, true, false]);
}

/// No hash, a Google-only account, or a hash that is not `scrypt$…` with 6 parts: never a match.
#[tokio::test]
async fn missing_or_malformed_hashes_never_match() {
    for stored in [None, Some(""), Some("plain"), Some("bcrypt$1$2$3$4$5"), Some("scrypt$16384$8$1$onlyfive")] {
        assert!(!verify_password("whatever", stored).await, "{stored:?}");
    }
}

/// The stored N/r/p are not read: the fixed parameters are always used, like in Node.
#[tokio::test]
async fn stored_parameters_are_ignored() {
    let hash = hash_password("onlycase-dev").await;
    let tampered = hash.replacen("scrypt$16384$8$1$", "scrypt$1$1$1$", 1);
    assert!(verify_password("onlycase-dev", Some(&tampered)).await);
}

/// `Buffer.from(s, "base64")`: both alphabets, unknown characters skipped, stops at `=`.
#[test]
fn base64_is_decoded_leniently_like_node() {
    assert_eq!(node_base64("aGk="), b"hi");
    assert_eq!(node_base64("aGk"), b"hi");
    assert_eq!(node_base64("a G\nk"), b"hi");
    assert_eq!(node_base64("-_8="), node_base64("+/8="));
    assert_eq!(node_base64("aGk=aGk="), b"hi");
}

/// The strength rules give the same verdict and message as `assertStrongPassword` (length in UTF-16 units, the
/// email's local part compared case-insensitively, only from 4 characters).
#[test]
fn strength_rules_match_typescript() {
    for v in golden()["strong"].as_array().unwrap() {
        let result = assert_strong_password(v["password"].as_str().unwrap(), v["email"].as_str().unwrap());
        match v["error"].as_str() {
            None => assert!(result.is_ok(), "{v}"),
            Some(template) => {
                let e = result.unwrap_err();
                assert_eq!((e.code(), e.message().as_str()), (Some(ErrorCode::WEAK_PASSWORD), template), "{v}");
            }
        }
    }
}
