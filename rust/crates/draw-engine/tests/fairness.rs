//! # Feature: the provably fair draw
//!
//! Every opening uses two numbers derived from HMAC-SHA256(server seed, "clientSeed:nonce"). The hash of the server
//! seed is published before any draw and the seed revealed afterwards, so a member can recompute all their draws. The
//! server seed itself is HMAC(master key, salt): with only the database (which holds the salt), nobody can predict a
//! draw.
//!
//! ## What is tested
//! The primitives of src/fairness.rs: `draw_floats`, `hash_seed`, `new_salt`, `derive_server_seed`.
//!
//! ## How
//! Properties (determinism, sensitivity to each input, range [0, 1)) and a published SHA-256 test vector. Bit-for-bit
//! equality with Node's `crypto` on 72 inputs is covered by `golden.rs`.

use draw_engine::fairness::{derive_server_seed, draw_floats, hash_seed, new_salt};

/// Same inputs, same numbers; changing the server seed, the client seed or the nonce changes them; both are in [0, 1).
#[test]
fn draw_floats_is_deterministic_and_depends_on_every_input() {
    let a = draw_floats("seed", "client", 0);
    assert_eq!(draw_floats("seed", "client", 0), a);
    assert_ne!(draw_floats("seed", "client", 1), a);
    assert_ne!(draw_floats("seed", "other", 0), a);
    assert_ne!(draw_floats("other", "client", 0), a);
    for u in [a.0, a.1] {
        assert!((0.0..1.0).contains(&u));
    }
}

/// The published hash is SHA-256 in lowercase hexadecimal (FIPS 180-2 vector for "abc").
#[test]
fn hash_seed_is_sha256_in_hexadecimal() {
    assert_eq!(hash_seed("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
}

/// A salt is 32 random bytes in hexadecimal: 64 characters, different every time.
#[test]
fn salts_are_64_hex_characters_and_random() {
    let (a, b) = (new_salt(), new_salt());
    assert_eq!(a.len(), 64);
    assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    assert_ne!(a, b);
}

/// The server seed depends on both the master key and the salt, and is itself 64 hexadecimal characters.
#[test]
fn server_seeds_depend_on_the_master_key_and_the_salt() {
    let key = "0".repeat(64);
    let seed = derive_server_seed(&key, "salt");
    assert_eq!(seed.len(), 64);
    assert_eq!(derive_server_seed(&key, "salt"), seed);
    assert_ne!(derive_server_seed(&key, "other"), seed);
    assert_ne!(derive_server_seed(&"1".repeat(64), "salt"), seed);
}
