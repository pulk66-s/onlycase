//! Provably fair draw: each opening uses HMAC-SHA256(server seed, "clientSeed:nonce").
//! The server seed hash is published before the draws; the seed is revealed on rotation,
//! which lets the user recompute all their draws.

use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

fn hmac(key: &str, message: &str) -> [u8; 32] {
    let mut mac = HmacSha256::new_from_slice(key.as_bytes()).expect("HMAC accepts keys of any length");
    mac.update(message.as_bytes());
    mac.finalize().into_bytes().into()
}

pub fn new_salt() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// Server seed = HMAC-SHA256(master key, salt). The master key is never in the database: reading the database is not
/// enough to predict a draw.
pub fn derive_server_seed(master_key: &str, salt: &str) -> String {
    hex::encode(hmac(master_key, &format!("onlycase-server-seed:{salt}")))
}

pub fn hash_seed(seed: &str) -> String {
    hex::encode(Sha256::digest(seed.as_bytes()))
}

/// Three uniform numbers in [0, 1): u1 for the rarity, u2 for the photo, u3 for the foil (see `foil.rs`).
pub fn draw_floats(server_seed: &str, client_seed: &str, nonce: i64) -> (f64, f64, f64) {
    let h = hmac(server_seed, &format!("{client_seed}:{nonce}"));
    let word = |i: usize| f64::from(u32::from_be_bytes([h[i], h[i + 1], h[i + 2], h[i + 3]]));
    (word(0) / 4294967296.0, word(4) / 4294967296.0, word(8) / 4294967296.0)
}
