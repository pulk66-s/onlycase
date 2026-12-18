//! The link sent by `/link`: `<APP_URL>/discord/link?t=<token>`.
//!
//! The token proves which Discord account asked for the link, so the web page can't be used to link someone else's
//! Discord account: `v1.<discord id>.<expiry, unix seconds>.<discord name, base64url>.<HMAC-SHA256, hex>`, signed with
//! `DISCORD_LINK_SECRET`. It is short-lived (15 minutes) and only says "this Discord account asked"; the OnlyCase side
//! is always the account signed in on the page.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::Sha256;

/// How long a link stays valid.
pub const TTL_SECONDS: i64 = 15 * 60;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkRequest {
    pub discord_id: String,
    pub discord_name: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum TokenError {
    #[error("malformed link")]
    Malformed,
    #[error("bad signature")]
    BadSignature,
    #[error("expired link")]
    Expired,
}

fn mac(secret: &[u8], payload: &str) -> Hmac<Sha256> {
    let mut m = Hmac::<Sha256>::new_from_slice(secret).expect("HMAC accepts any key length");
    m.update(payload.as_bytes());
    m
}

/// Signs a link request valid until `now + TTL_SECONDS`.
pub fn sign(secret: &[u8], discord_id: &str, discord_name: &str, now: i64) -> String {
    let payload = format!("v1.{discord_id}.{}.{}", now + TTL_SECONDS, URL_SAFE_NO_PAD.encode(discord_name));
    let sig = hex::encode(mac(secret, &payload).finalize().into_bytes());
    format!("{payload}.{sig}")
}

/// Checks the signature (constant time) and the expiry, and returns who asked.
pub fn verify(secret: &[u8], token: &str, now: i64) -> Result<LinkRequest, TokenError> {
    let (payload, sig) = token.rsplit_once('.').ok_or(TokenError::Malformed)?;
    let parts: Vec<&str> = payload.split('.').collect();
    let [version, discord_id, expires, name] = parts.as_slice() else { return Err(TokenError::Malformed) };
    if *version != "v1" || discord_id.is_empty() || !discord_id.bytes().all(|b| b.is_ascii_digit()) || discord_id.len() > 20 {
        return Err(TokenError::Malformed);
    }
    let sig = hex::decode(sig).map_err(|_| TokenError::Malformed)?;
    mac(secret, payload).verify_slice(&sig).map_err(|_| TokenError::BadSignature)?;
    let expires_at: i64 = expires.parse().map_err(|_| TokenError::Malformed)?;
    if now > expires_at {
        return Err(TokenError::Expired);
    }
    let discord_name = String::from_utf8(URL_SAFE_NO_PAD.decode(name).map_err(|_| TokenError::Malformed)?).map_err(|_| TokenError::Malformed)?;
    Ok(LinkRequest { discord_id: discord_id.to_string(), discord_name, expires_at })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &[u8] = b"test-secret-that-is-long-enough";

    #[test]
    fn round_trip() {
        let t = sign(SECRET, "1582460031658627232", "hugo.dev", 1_000);
        let r = verify(SECRET, &t, 1_000 + TTL_SECONDS).unwrap();
        assert_eq!(r, LinkRequest { discord_id: "1582460031658627232".into(), discord_name: "hugo.dev".into(), expires_at: 1_000 + TTL_SECONDS });
    }

    #[test]
    fn names_with_dots_and_unicode_survive() {
        let t = sign(SECRET, "42", "é.l.ø 🎴", 0);
        assert_eq!(verify(SECRET, &t, 0).unwrap().discord_name, "é.l.ø 🎴");
    }

    #[test]
    fn expired() {
        let t = sign(SECRET, "42", "a", 0);
        assert_eq!(verify(SECRET, &t, TTL_SECONDS + 1), Err(TokenError::Expired));
    }

    #[test]
    fn another_secret_or_a_changed_id_is_refused() {
        let t = sign(SECRET, "42", "a", 0);
        assert_eq!(verify(b"another-secret", &t, 0), Err(TokenError::BadSignature));
        let forged = t.replacen("v1.42.", "v1.43.", 1);
        assert_eq!(verify(SECRET, &forged, 0), Err(TokenError::BadSignature));
    }

    #[test]
    fn garbage_is_malformed() {
        for t in ["", "v1", "v1.42.0.YQ", "v2.42.0.YQ.00", "v1.abc.0.YQ.00", "v1.42.0.YQ.zz", "v1.42.x.YQ.00.11"] {
            assert!(matches!(verify(SECRET, t, 0), Err(TokenError::Malformed | TokenError::BadSignature)), "{t}");
        }
    }
}
