//! TOTP (`src/lib/totp.ts`): RFC 6238 over HOTP (RFC 4226) as authenticator apps expect it — HMAC-SHA-1, 6 digits,
//! 30-second steps, a 160-bit secret shown in base32 (RFC 4648, no padding) — and the single-use recovery codes.

use hmac::{Hmac, Mac};
use rand::RngCore;

pub const TOTP_DIGITS: u32 = 6;
pub const TOTP_PERIOD_S: i64 = 30;
pub const SECRET_BYTES: usize = 20;
pub const RECOVERY_CODES: usize = 10;
const BASE32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/// No 0/o, 1/l/i: a code copied by hand is not misread.
const RECOVERY_ALPHABET: &[u8; 31] = b"abcdefghjkmnpqrstuvwxyz23456789";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Algorithm {
    Sha1,
    Sha256,
    Sha512,
}

/// `base32Encode`.
pub fn base32_encode(bytes: &[u8]) -> String {
    let mut out = String::new();
    let (mut bits, mut value) = (0u32, 0u32);
    for &b in bytes {
        value = (value << 8) | b as u32;
        bits += 8;
        while bits >= 5 {
            out.push(BASE32[((value >> (bits - 5)) & 31) as usize] as char);
            bits -= 5;
        }
        value &= (1 << bits) - 1;
    }
    if bits > 0 {
        out.push(BASE32[((value << (5 - bits)) & 31) as usize] as char);
    }
    out
}

/// `base32Decode`: case, spaces and padding ignored; `None` for a character outside base32.
pub fn base32_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut bits, mut value) = (0u32, 0u32);
    for c in s.chars().filter(|c| !c.is_whitespace() && *c != '=') {
        let i = BASE32.iter().position(|&b| b as char == c.to_ascii_uppercase())? as u32;
        value = ((value << 5) | i) & 0xffff;
        bits += 5;
        if bits >= 8 {
            out.push(((value >> (bits - 8)) & 255) as u8);
            bits -= 8;
        }
    }
    Some(out)
}

fn mac(algorithm: Algorithm, secret: &[u8], msg: &[u8]) -> Vec<u8> {
    match algorithm {
        Algorithm::Sha1 => {
            let mut m = Hmac::<sha1::Sha1>::new_from_slice(secret).expect("any key length");
            m.update(msg);
            m.finalize().into_bytes().to_vec()
        }
        Algorithm::Sha256 => {
            let mut m = Hmac::<sha2::Sha256>::new_from_slice(secret).expect("any key length");
            m.update(msg);
            m.finalize().into_bytes().to_vec()
        }
        Algorithm::Sha512 => {
            let mut m = Hmac::<sha2::Sha512>::new_from_slice(secret).expect("any key length");
            m.update(msg);
            m.finalize().into_bytes().to_vec()
        }
    }
}

/// `hotp(secret, counter, digits, algorithm)` (RFC 4226).
pub fn hotp_with(secret: &[u8], counter: u64, digits: u32, algorithm: Algorithm) -> String {
    let h = mac(algorithm, secret, &counter.to_be_bytes());
    let offset = (h[h.len() - 1] & 15) as usize;
    let bin = ((h[offset] as u32 & 0x7f) << 24) | ((h[offset + 1] as u32) << 16) | ((h[offset + 2] as u32) << 8) | h[offset + 3] as u32;
    format!("{:0width$}", bin % 10u32.pow(digits), width = digits as usize)
}

/// `hotp(secret, counter)`: 6 digits, SHA-1.
pub fn hotp(secret: &[u8], counter: u64) -> String {
    hotp_with(secret, counter, TOTP_DIGITS, Algorithm::Sha1)
}

/// `timeStep(ms)`: the 30-second step of a moment.
pub fn time_step(ms: i64) -> i64 {
    ms.div_euclid(1000 * TOTP_PERIOD_S)
}

/// `totp(secret, ms, digits, algorithm)` (RFC 6238).
pub fn totp_with(secret: &[u8], ms: i64, digits: u32, algorithm: Algorithm) -> String {
    hotp_with(secret, time_step(ms) as u64, digits, algorithm)
}

/// `totp(secret, ms)`: what the apps show.
pub fn totp(secret: &[u8], ms: i64) -> String {
    totp_with(secret, ms, TOTP_DIGITS, Algorithm::Sha1)
}

/// `matchStep`: the step a 6-digit code belongs to among the current one and its two neighbours, or `None`. Every
/// candidate is computed and compared in constant time; the caller refuses a step already used.
pub fn match_step(secret: &[u8], code: &str, ms: i64) -> Option<i64> {
    if !is_totp_code(code) {
        return None;
    }
    let now = time_step(ms);
    let mut found = None;
    for step in [now - 1, now, now + 1] {
        if platform::session::same_secret(&hotp(secret, step as u64), code) && found.is_none() {
            found = Some(step);
        }
    }
    found
}

/// `newSecret()`.
pub fn new_secret() -> Vec<u8> {
    let mut s = vec![0u8; SECRET_BYTES];
    rand::thread_rng().fill_bytes(&mut s);
    s
}

/// JavaScript `encodeURIComponent`.
fn encode(s: &str) -> String {
    crate::cookies::encode_uri_component(s)
}

/// `otpauthUri(secret, account)`: label « OnlyCase:<account> », issuer OnlyCase.
pub fn otpauth_uri(secret: &[u8], account: &str) -> String {
    let issuer = "OnlyCase";
    format!(
        "otpauth://totp/{}:{}?secret={}&issuer={}&algorithm=SHA1&digits={TOTP_DIGITS}&period={TOTP_PERIOD_S}",
        encode(issuer),
        encode(account),
        base32_encode(secret),
        encode(issuer)
    )
}

/// `normalizeCode`: without spaces or dashes, in lower case.
pub fn normalize_code(raw: &str) -> String {
    raw.chars().filter(|c| !c.is_whitespace() && *c != '-').collect::<String>().to_lowercase()
}

/// `isTotpCode`.
pub fn is_totp_code(normalized: &str) -> bool {
    normalized.len() == 6 && normalized.bytes().all(|b| b.is_ascii_digit())
}

/// `isRecoveryCode`.
pub fn is_recovery_code(normalized: &str) -> bool {
    normalized.len() == 10 && normalized.bytes().all(|b| RECOVERY_ALPHABET.contains(&b))
}

/// `newRecoveryCode()`: « xxxxx-xxxxx », drawn without bias.
pub fn new_recovery_code() -> String {
    let mut s = String::new();
    let mut rng = rand::thread_rng();
    while s.len() < 10 {
        let mut buf = [0u8; 16];
        rng.fill_bytes(&mut buf);
        for b in buf {
            if b < 248 && s.len() < 10 {
                s.push(RECOVERY_ALPHABET[(b % 31) as usize] as char);
            }
        }
    }
    format!("{}-{}", &s[..5], &s[5..])
}

/// `recoveryHash(code)`: SHA-256 of the normalized code.
pub fn recovery_hash(code: &str) -> String {
    platform::session::sha256(&format!("onlycase-2fa-recovery-v1:{}", normalize_code(code)))
}
