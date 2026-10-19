//! # Feature: the provably fair draw
//!
//! Every opening uses three numbers derived from HMAC-SHA256(server seed, "clientSeed:nonce"). The hash of the server
//! seed is published before any draw and the seed revealed afterwards, so a member can recompute all their draws. The
//! server seed itself is HMAC(master key, salt): with only the database (which holds the salt), nobody can predict a
//! draw.
//!
//! ## What is tested
//! The primitives of src/fairness.rs: `draw_floats`, `hash_seed`, `new_salt`, `derive_server_seed`; and of src/foil.rs:
//! `is_foil`, `spare_regular`, `spare_foils`.
//!
//! ## How
//! Properties (determinism, sensitivity to each input, range [0, 1)) and a published SHA-256 test vector. Bit-for-bit
//! equality with Node's `crypto` on 72 inputs is covered by `golden.rs`.

use draw_engine::fairness::{derive_server_seed, draw_floats, hash_seed, new_salt};
use draw_engine::foil::{is_foil, spare_foils, spare_regular, FOIL_CHANCE};

/// Same inputs, same numbers; changing the server seed, the client seed or the nonce changes them; all three are in [0, 1).
#[test]
fn draw_floats_is_deterministic_and_depends_on_every_input() {
    let a = draw_floats("seed", "client", 0);
    assert_eq!(draw_floats("seed", "client", 0), a);
    assert_ne!(draw_floats("seed", "client", 1), a);
    assert_ne!(draw_floats("seed", "other", 0), a);
    assert_ne!(draw_floats("other", "client", 0), a);
    for u in [a.0, a.1, a.2] {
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

/// One draw in 20 is foil: u3 below 0.05. A member keeps one copy and every foil when giving regular copies, and keeps
/// one copy when giving foils.
#[test]
fn foil_roll_and_spare_copies() {
    assert_eq!(FOIL_CHANCE, 0.05);
    assert!(is_foil(0.0, FOIL_CHANCE) && is_foil(0.049_999, FOIL_CHANCE));
    assert!(!is_foil(0.05, FOIL_CHANCE) && !is_foil(0.99, FOIL_CHANCE));
    assert_eq!((spare_regular(0, 0), spare_regular(1, 0), spare_regular(3, 0)), (0, 0, 2));
    assert_eq!((spare_regular(3, 1), spare_regular(3, 2), spare_regular(3, 3)), (2, 1, 0));
    assert_eq!((spare_foils(1, 1), spare_foils(2, 2), spare_foils(3, 1), spare_foils(3, 0)), (0, 1, 1, 0));
}
