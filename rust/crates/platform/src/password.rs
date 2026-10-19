//! Password hashing (`src/server/password.ts`): scrypt N=16384, r=8, p=1, 64-byte key, 16-byte salt, stored as
//! `scrypt$16384$8$1$<salt base64>$<hash base64>`. Hashes made by Node verify here and the other way round.

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;

use crate::error::{Error, ErrorCode, Result};

const LOG_N: u8 = 14; // N = 16384
const R: u32 = 8;
const P: u32 = 1;
const KEYLEN: usize = 64;

fn derive(password: &str, salt: &[u8]) -> Vec<u8> {
    let params = scrypt::Params::new(LOG_N, R, P, KEYLEN).expect("valid scrypt params");
    let mut out = vec![0u8; KEYLEN];
    scrypt::scrypt(password.as_bytes(), salt, &params, &mut out).expect("valid output length");
    out
}

async fn derive_blocking(password: &str, salt: Vec<u8>) -> Vec<u8> {
    let password = password.to_string();
    tokio::task::spawn_blocking(move || derive(&password, &salt)).await.expect("scrypt task")
}

pub async fn hash_password(password: &str) -> String {
    let mut salt = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt);
    let hash = derive_blocking(password, salt.to_vec()).await;
    format!("scrypt$16384$8$1${}${}", B64.encode(salt), B64.encode(hash))
}

/// Without a hash (unknown account or Google-only) the computation still runs, so response time doesn't reveal whether
/// the account exists.
pub async fn verify_password(password: &str, stored: Option<&str>) -> bool {
    let parts: Option<Vec<&str>> = stored.map(|s| s.split('$').collect());
    let Some(parts) = parts.filter(|p| p.len() == 6 && p[0] == "scrypt") else {
        derive_blocking(password, vec![0u8; 16]).await;
        return false;
    };
    let decode = node_base64;
    let expected = decode(parts[5]);
    let actual = derive_blocking(password, decode(parts[4])).await;
    expected.len() == actual.len() && expected.iter().zip(&actual).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// `Buffer.from(s, "base64")`: lenient like Node, both alphabets (`+/` and `-_`), characters outside them skipped,
/// decoding stops at the first `=`, trailing bits that do not make a byte dropped.
pub fn node_base64(s: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

/// `assertStrongPassword`: 10 to 128 characters, and not containing the local part of the email (when it has at
/// least 4 characters).
pub fn assert_strong_password(password: &str, email: &str) -> Result<()> {
    let len = crate::text::js_len(password);
    if len < 10 {
        return Err(Error::msg(ErrorCode::WEAK_PASSWORD, "Password must be at least 10 characters long."));
    }
    if len > 128 {
        return Err(Error::msg(ErrorCode::WEAK_PASSWORD, "Password is too long (128 characters maximum)."));
    }
    let local = email.split('@').next().unwrap_or("");
    if password.to_lowercase().contains(&local.to_lowercase()) && crate::text::js_len(local) >= 4 {
        return Err(Error::msg(ErrorCode::WEAK_PASSWORD, "Password must not contain your email address."));
    }
    Ok(())
}
