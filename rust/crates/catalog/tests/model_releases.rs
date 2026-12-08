//! # Feature: people depicted and encrypted model releases (flag `modelReleases`)
//!
//! While the flag is on, a creator lists the people depicted in a collection (alias, adult, consent) at every new
//! submission and with every photo added to a live collection, instead of ticking one box; flag off, nothing changes.
//! A signed release (PDF/JPEG/PNG) can be attached to each person: encrypted with AES-256-GCM under a per-file data
//! key, itself wrapped by `MODEL_RELEASE_KEY`; without a valid key, uploads are refused cleanly. Key rotation re-wraps
//! the data keys only.
//!
//! ## What is tested
//! `release_crypto` (keys, round trip, tamper detection, the fixed vector shared with TypeScript, re-wrap),
//! `model_releases` (`check_depicted`, `save_depicted` through `publish_series_with` / `add_photo_attested` /
//! `attest_depicted`, `upload_release`, `rotate_release_keys`), `creator::delete_series` and the HTTP routes
//! (`publish`, `photos`, `depicted`, `depicted/{personId}/release`). The moderators' side is tested in the moderation crate.
//!
//! ## How
//! Mirrors `src/lib/release-crypto.test.ts` and `src/server/model-releases.test.ts`, on a fresh database and a
//! temporary `STORAGE_DIR`.

mod common;

use catalog::creator::{self, CaseInput};
use catalog::model_releases::{self as mr, DepictedInput, ATTESTATION_TEXT, ATTESTATION_VERSION};
use catalog::release_crypto::{
    decode_release_key, decrypt_release, encrypt_release, key_id_of, load_keyring, parse_release_key, rewrap_data_key, Binding, ReleaseCryptoError, WRAPPED_KEY_BYTES,
};
use common::*;
use platform::{ErrorCode, Settings};
use serde_json::json;

/// Bytes 0..=31 in hex.
const KEY_A: &str = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
/// Bytes 32..=63 in base64.
const KEY_B: &str = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=";
/// Bytes 64..=95: the key of the vectors shared with TypeScript.
const KEY_FIXTURE: &str = "404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f";
/// Made by `src/lib/release-crypto.ts`.
const TS_VECTOR: (&str, &str, &str) = (
    "35bb240c9f6c20c0",
    "37deb4d9bd1308ffdd7699ac055bf3fc49a92e0e91663ba813ef39548f22a0b635b124f64ca7e1ae72010159a084b2ec309c743ab5379be3416eec2a",
    "4f435231e75a22d3bd8730c4e1b9ad4c2d98578fd2f22c38ebdbe3afc58ed6321aecc10b8c92d0267e018f95c65922ee99920674c7a2fca0",
);
const PDF: &[u8] = b"%PDF-1.7\nsigned release of Alice, a test document\n%%EOF";

fn keys(current: &str, previous: Option<&str>) -> platform::Settings {
    let s = Settings::development().with("MODEL_RELEASE_KEY", current);
    match previous {
        Some(p) => s.with("MODEL_RELEASE_KEYS_PREVIOUS", p),
        None => s,
    }
}

fn person(alias: &str, is_creator: bool) -> DepictedInput {
    DepictedInput { id: None, alias: alias.into(), is_creator, adult: true, consent: true }
}

fn binding() -> Binding {
    Binding { release_id: "rel-1".into(), series_id: "series-1".into(), person_id: "person-1".into() }
}

fn flip(b: &[u8], i: usize) -> Vec<u8> {
    let mut c = b.to_vec();
    c[i] ^= 1;
    c
}

/* ---------- crypto ---------- */

fn range(from: u8) -> [u8; 32] {
    std::array::from_fn(|i| from + i as u8)
}

/// 64 hex characters or base64 (padded, unpadded, url-safe) of 32 bytes, nothing else; a weak key (too few distinct
/// bytes) is well formed but refused.
#[test]
fn keys_are_32_random_bytes_in_hex_or_base64() {
    assert_eq!(parse_release_key(KEY_A), Some(range(0)));
    assert_eq!(parse_release_key(KEY_B), Some(range(32)));
    assert_eq!(parse_release_key(KEY_B.trim_end_matches('=')), Some(range(32)));
    assert_eq!(parse_release_key("4OHi4-Tl5ufo6err7O3u7_Dx8vP09fb3-Pn6-_z9_v8"), Some(range(224)));
    for bad in ["", &"11".repeat(31), &"11".repeat(33), &"zz".repeat(32), "AAAA", "not a key"] {
        assert_eq!(parse_release_key(bad), None, "{bad}");
    }
    let mut few = [0u8; 32];
    few.iter_mut().enumerate().for_each(|(i, b)| *b = (i % 15) as u8);
    for weak in ["11".repeat(32), "00".repeat(32), hex::encode(few)] {
        assert!(decode_release_key(&weak).is_some());
        assert_eq!(parse_release_key(&weak), None, "{weak}");
    }
    let mut enough = [0u8; 32];
    enough.iter_mut().enumerate().for_each(|(i, b)| *b = (i % 16) as u8);
    assert!(parse_release_key(&hex::encode(enough)).is_some());
}

/// The key id is a fingerprint (same as TypeScript), and a missing or malformed key leaves no current key, with a
/// reason that never quotes the value.
#[test]
fn the_keyring_never_fails_and_never_leaks() {
    let k = load_keyring(&keys(KEY_FIXTURE, None));
    assert_eq!(k.current.as_ref().unwrap().id, TS_VECTOR.0);
    assert_eq!(key_id_of(&range(64)), TS_VECTOR.0);
    assert!(!format!("{k:?}").contains("4041"));
    assert_eq!(load_keyring(&Settings::development()).problem.as_deref(), Some("MODEL_RELEASE_KEY is not set"));
    let bad = load_keyring(&keys("secret-but-too-short", None));
    assert!(bad.current.is_none());
    assert!(bad.problem.as_deref().unwrap().starts_with("MODEL_RELEASE_KEY must be 32 bytes"));
    assert!(!bad.problem.unwrap().contains("secret"));
    let weak = load_keyring(&keys(&"a1".repeat(32), None));
    assert!(weak.current.is_none());
    assert!(weak.problem.as_deref().unwrap().starts_with("MODEL_RELEASE_KEY is too weak"));
    // One bad previous entry is skipped (its position kept), the current key and the other previous keys still work.
    let bad_prev = load_keyring(&keys(KEY_A, Some(&format!("{KEY_B}, oops, {}", "00".repeat(32)))));
    assert_eq!(bad_prev.current.as_ref().unwrap().id, key_id_of(&range(0)));
    assert_eq!((bad_prev.keys.len(), bad_prev.skipped.clone(), bad_prev.problem.clone()), (2, vec![2, 3], None));
    assert!(bad_prev.get(&key_id_of(&range(32))).is_some());
    assert_eq!(load_keyring(&keys(KEY_A, Some(KEY_B))).keys.len(), 2);
    assert!(encrypt_release(PDF, &binding(), &load_keyring(&Settings::development())).is_none());
}

/// Round trip, a fresh data key and IV each time, no plaintext in the output.
#[test]
fn releases_round_trip() {
    let k = load_keyring(&keys(KEY_A, None));
    let s = encrypt_release(PDF, &binding(), &k).unwrap();
    assert_eq!(s.wrapped_key.len(), WRAPPED_KEY_BYTES);
    assert_eq!(&s.blob[..4], b"OCR1");
    assert!(!s.blob.windows(14).any(|w| w == b"signed release"));
    assert_eq!(decrypt_release(&s.blob, &s.key_id, &s.wrapped_key, &binding(), &k).unwrap(), PDF);
    let again = encrypt_release(PDF, &binding(), &k).unwrap();
    assert_ne!(again.blob, s.blob);
    assert_ne!(again.wrapped_key, s.wrapped_key);
}

fn fixture_binding() -> Binding {
    Binding { release_id: "rel-fixture".into(), series_id: "series-fixture".into(), person_id: "person-fixture".into() }
}

/// The vector made by the TypeScript implementation (src/lib/release-crypto.test.ts) decrypts here; the one made here
/// (`print_the_rust_vector`) is decrypted there.
#[test]
fn decrypts_the_typescript_vector() {
    let k = load_keyring(&keys(KEY_FIXTURE, None));
    let (key_id, wrapped, blob) = TS_VECTOR;
    assert_eq!(decrypt_release(&hex::decode(blob).unwrap(), key_id, &hex::decode(wrapped).unwrap(), &fixture_binding(), &k).unwrap(), b"%PDF-1.4 fixture release");
}

/// Prints a vector encrypted by this implementation, pasted in src/lib/release-crypto.test.ts (`RUST_VECTOR`).
/// `cargo test -p catalog --test model_releases print_the_rust_vector -- --ignored --nocapture`
#[test]
#[ignore]
fn print_the_rust_vector() {
    let s = encrypt_release(b"%PDF-1.4 made by the Rust twin", &fixture_binding(), &load_keyring(&keys(KEY_FIXTURE, None))).unwrap();
    println!("RUST_VECTOR {} {} {}", s.key_id, hex::encode(&s.wrapped_key), hex::encode(&s.blob));
}

/// Any change to the file (ciphertext, tag, IV, magic, length) or to the record (wrapped key, its IV, the bound ids,
/// the key id), or the wrong key: the same error.
#[test]
fn tampering_and_wrong_keys_are_detected() {
    let k = load_keyring(&keys(KEY_A, None));
    let s = encrypt_release(PDF, &binding(), &k).unwrap();
    let last = s.blob.len() - 1;
    for blob in [flip(&s.blob, last), flip(&s.blob, 16), flip(&s.blob, 4), flip(&s.blob, 0), s.blob[..20].to_vec(), Vec::new()] {
        assert_eq!(decrypt_release(&blob, &s.key_id, &s.wrapped_key, &binding(), &k), Err(ReleaseCryptoError));
    }
    let w = &s.wrapped_key;
    for wrapped in [flip(w, w.len() - 1), flip(w, 0), w[..40].to_vec()] {
        assert_eq!(decrypt_release(&s.blob, &s.key_id, &wrapped, &binding(), &k), Err(ReleaseCryptoError));
    }
    for b in [
        Binding { release_id: "rel-2".into(), ..binding() },
        Binding { series_id: "series-2".into(), ..binding() },
        Binding { person_id: "person-2".into(), ..binding() },
    ] {
        assert_eq!(decrypt_release(&s.blob, &s.key_id, &s.wrapped_key, &b, &k), Err(ReleaseCryptoError));
    }
    let other = load_keyring(&keys(KEY_B, None));
    let both = load_keyring(&keys(KEY_B, Some(KEY_A)));
    assert_eq!(decrypt_release(&s.blob, &s.key_id, &s.wrapped_key, &binding(), &other), Err(ReleaseCryptoError));
    assert_eq!(decrypt_release(&s.blob, "0000000000000000", &s.wrapped_key, &binding(), &both), Err(ReleaseCryptoError));
    let relabelled = other.current.as_ref().unwrap().id.clone();
    assert_eq!(decrypt_release(&s.blob, &relabelled, &s.wrapped_key, &binding(), &both), Err(ReleaseCryptoError));
    assert_eq!(ReleaseCryptoError.to_string(), "Model release unreadable");
}

/// Re-wrapping moves the data key under another key; the file stays readable with the new key only.
#[test]
fn rewrap_moves_the_data_key() {
    let old = load_keyring(&keys(KEY_A, None));
    let both = load_keyring(&keys(KEY_B, Some(KEY_A)));
    let s = encrypt_release(PDF, &binding(), &old).unwrap();
    let to = both.current.as_ref().unwrap().id.clone();
    let (id, wrapped) = rewrap_data_key(&s.key_id, &s.wrapped_key, &binding(), &both, &to).unwrap();
    assert_eq!(id, to);
    assert_eq!(decrypt_release(&s.blob, &id, &wrapped, &binding(), &load_keyring(&keys(KEY_B, None))).unwrap(), PDF);
    assert!(decrypt_release(&s.blob, &id, &wrapped, &binding(), &old).is_err());
    assert!(rewrap_data_key(&s.key_id, &s.wrapped_key, &binding(), &both, "ffffffffffffffff").is_err());
}

/* ---------- studio ---------- */

async fn draft_ready(ctx: &Ctx) -> String {
    let (id, _) = creator::create_series(&ctx.p, &ctx.creator, "Sunsets", None).await.unwrap();
    for i in 0..5 {
        creator::add_photo(&ctx.p, &ctx.creator, &id, png(i), meta(&format!("P{i}"), "COMMON")).await.unwrap();
    }
    creator::create_case(&ctx.p, &ctx.creator, &id, CaseInput { name: "Standard".into(), price_cents: 300.0, bundle_price_cents: 2700.0, rates: None, pity: None }).await.unwrap();
    id
}

async fn people(ctx: &Ctx, series: &str) -> Vec<(String, String, bool)> {
    sqlx::query_as(r#"SELECT "id", "alias", "isCreator" FROM "DepictedPerson" WHERE "seriesId" = $1 ORDER BY "alias""#).bind(series).fetch_all(&ctx.p.pool).await.unwrap()
}

/// Submitted with Lea (the creator) and Alice listed; returns (series, alice, lea).
async fn submitted(ctx: &Ctx) -> (String, String, String) {
    set_flag(ctx, "modelReleases", true).await;
    let id = draft_ready(ctx).await;
    creator::publish_series_with(&ctx.p, &ctx.creator, &id, true, Some(&[person("Lea", true), person("Alice", false)])).await.unwrap();
    let ps = people(ctx, &id).await;
    (id, ps[0].0.clone(), ps[1].0.clone())
}

/// Flag off: the single certification, a list sent anyway is ignored; release uploads are refused.
#[tokio::test]
async fn flag_off_keeps_the_checkbox() {
    let ctx = setup_with(|s| s.with("MODEL_RELEASE_KEY", KEY_A)).await;
    let id = draft_ready(&ctx).await;
    assert_eq!(code(creator::publish_series(&ctx.p, &ctx.creator, &id, false).await), ErrorCode::CONSENT_REQUIRED);
    let junk = DepictedInput { alias: String::new(), ..Default::default() };
    creator::publish_series_with(&ctx.p, &ctx.creator, &id, true, Some(&[junk])).await.unwrap();
    assert_eq!(scalar_str(&ctx, &format!(r#"SELECT "status"::text FROM "Series" WHERE "id" = '{id}'"#)).await, "IN_REVIEW");
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "DepictedPerson""#).await, 0);
    assert!(creator::get_studio(&ctx.p, &ctx.creator).await.unwrap().series[0].depicted.is_empty());
    assert_eq!(code(mr::attest_depicted(&ctx.p, &ctx.creator, &id, Some(&[person("Lea", true)])).await), ErrorCode::FEATURE_DISABLED);
    assert_eq!(code(mr::upload_release(&ctx.p, &ctx.creator, &id, "whoever", PDF.to_vec()).await), ErrorCode::FEATURE_DISABLED);
}

/// Flag on: a new submission needs the list (aliases, one "me", all adults who consented); it is stored with the
/// version of the text, kept word for word (with its French version).
#[tokio::test]
async fn flag_on_requires_the_people_depicted() {
    let ctx = setup().await;
    set_flag(&ctx, "modelReleases", true).await;
    let id = draft_ready(&ctx).await;
    let alice = person("Alice", false);
    let publish = |list: Option<Vec<DepictedInput>>| {
        let ctx = &ctx;
        let id = id.clone();
        async move { creator::publish_series_with(&ctx.p, &ctx.creator, &id, true, list.as_deref()).await }
    };
    assert_eq!(code(publish(None).await), ErrorCode::CONSENT_REQUIRED);
    assert_eq!(code(publish(Some(vec![])).await), ErrorCode::CONSENT_REQUIRED);
    assert_eq!(code(publish(Some(vec![DepictedInput { consent: false, ..alice.clone() }])).await), ErrorCode::CONSENT_REQUIRED);
    assert_eq!(code(publish(Some(vec![DepictedInput { adult: false, ..alice.clone() }])).await), ErrorCode::CONSENT_REQUIRED);
    assert_eq!(code(publish(Some(vec![DepictedInput { alias: "   ".into(), ..alice.clone() }])).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(publish(Some(vec![person("Lea", true), person("Alice", true)])).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(creator::publish_series_with(&ctx.p, &ctx.creator, &id, false, Some(&[alice.clone()])).await), ErrorCode::CONSENT_REQUIRED);

    publish(Some(vec![person("Lea", true), DepictedInput { alias: "  Alice  ".into(), ..alice }])).await.unwrap();
    let rows: Vec<(String, bool, bool, bool, String)> = sqlx::query_as(
        r#"SELECT "alias", "isCreator", "adultAttested", "consentAttested", "attestationVersion" FROM "DepictedPerson" ORDER BY "alias""#,
    )
    .fetch_all(&ctx.p.pool)
    .await
    .unwrap();
    assert_eq!(rows, vec![("Alice".into(), false, true, true, ATTESTATION_VERSION.into()), ("Lea".into(), true, true, true, ATTESTATION_VERSION.into())]);
    let (en, fr): (String, String) = sqlx::query_as(r#"SELECT "textEn", "textFr" FROM "ReleaseAttestationText""#).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!(en, ATTESTATION_TEXT);
    assert!(fr.starts_with("Je certifie"));
    let studio = creator::get_studio(&ctx.p, &ctx.creator).await.unwrap();
    let mut aliases: Vec<_> = studio.series[0].depicted.iter().map(|d| (d.alias.clone(), d.releases)).collect();
    aliases.sort();
    assert_eq!(aliases, vec![("Alice".into(), 0), ("Lea".into(), 0)]);
}

/// A photo added to a live collection needs the list again (even for a collection submitted before the flag);
/// drafts are not asked per photo.
#[tokio::test]
async fn live_photos_are_attested_again() {
    let ctx = setup().await;
    let before_flag = draft_ready(&ctx).await;
    publish_live(&ctx, &before_flag).await;
    let (id, _, _) = submitted(&ctx).await;
    approve(&ctx, &id).await;
    assert_eq!(code(creator::add_photo(&ctx.p, &ctx.creator, &id, png(9), meta("New", "COMMON")).await), ErrorCode::CONSENT_REQUIRED);
    assert_eq!(code(creator::add_photo(&ctx.p, &ctx.creator, &before_flag, png(9), meta("New", "COMMON")).await), ErrorCode::CONSENT_REQUIRED);
    let mut list: Vec<DepictedInput> = people(&ctx, &id).await.into_iter().map(|(pid, alias, me)| DepictedInput { id: Some(pid), ..person(&alias, me) }).collect();
    list.push(person("Bob", false));
    creator::add_photo_attested(&ctx.p, &ctx.creator, &id, png(9), meta("New", "COMMON"), Some(&list)).await.unwrap();
    assert_eq!(people(&ctx, &id).await.len(), 3);
    assert_eq!(scalar_i64(&ctx, &format!(r#"SELECT count(*) FROM "Photo" WHERE "seriesId" = '{id}' AND "pendingAt" IS NOT NULL"#)).await, 1);
    let (draft, _) = creator::create_series(&ctx.p, &ctx.creator, "Draft", None).await.unwrap();
    creator::add_photo(&ctx.p, &ctx.creator, &draft, png(1), meta("P", "COMMON")).await.unwrap();
}

/// Updating the list keeps a person with a release on file, removes the others; another creator gets 404; while the
/// collection is in review the list is locked.
#[tokio::test]
async fn the_list_keeps_people_with_a_release() {
    let ctx = setup_with(|s| s.with("MODEL_RELEASE_KEY", KEY_A)).await;
    let (id, alice, lea) = submitted(&ctx).await;
    mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, PDF.to_vec()).await.unwrap();
    assert_eq!(code(mr::attest_depicted(&ctx.p, &ctx.creator, &id, Some(&[person("Lea", true)])).await), ErrorCode::SERIES_LOCKED);
    approve(&ctx, &id).await;
    mr::attest_depicted(&ctx.p, &ctx.creator, &id, Some(&[DepictedInput { id: Some(lea.clone()), ..person("Lea", true) }])).await.unwrap();
    assert_eq!(people(&ctx, &id).await.len(), 2);
    mr::attest_depicted(&ctx.p, &ctx.creator, &id, Some(&[person("Carol", false)])).await.unwrap();
    assert_eq!(people(&ctx, &id).await.into_iter().map(|p| p.1).collect::<Vec<_>>(), vec!["Alice", "Carol"]);
    let other = new_user(&ctx.p, "o@test.local", "other").await;
    creator::enable_creator(&ctx.p, &other, creator::EnableCreatorInput { handle: "other_x".into(), display_name: "Other".into(), bio: None, accept_terms: true }).await.unwrap();
    assert_eq!(code(mr::attest_depicted(&ctx.p, &other, &id, Some(&[person("X", false)])).await), ErrorCode::NOT_FOUND);
}

/* ---------- uploads ---------- */

/// Missing, malformed or weak key: 503 RELEASE_KEY_UNAVAILABLE, nothing stored. A malformed previous key alone does
/// not disable the current one.
#[tokio::test]
async fn uploads_need_a_valid_key() {
    let weak = "a1".repeat(32);
    for value in [None, Some(""), Some("too-short"), Some(weak.as_str())] {
        let ctx = setup_with(|s| match value {
            None => s,
            Some(v) => s.with("MODEL_RELEASE_KEY", v),
        })
        .await;
        let (id, alice, _) = submitted(&ctx).await;
        let e = mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, PDF.to_vec()).await.unwrap_err();
        assert_eq!((e.code(), e.code().unwrap().status()), (Some(ErrorCode::RELEASE_KEY_UNAVAILABLE), 503));
        assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "ModelRelease""#).await, 0);
    }
    let ctx = setup_with(|s| s.with("MODEL_RELEASE_KEY", KEY_A).with("MODEL_RELEASE_KEYS_PREVIOUS", "nope")).await;
    let (id, alice, _) = submitted(&ctx).await;
    mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, PDF.to_vec()).await.unwrap();
}

/// The keyring report names skipped previous keys by position and stored key ids nobody configured, never key material;
/// no key at all while the feature is unused says nothing.
#[tokio::test]
async fn the_keyring_report_gives_ids_only() {
    let ctx = setup_with(|s| s.with("MODEL_RELEASE_KEY", KEY_A)).await;
    assert!(mr::report_keyring(&ctx.p, &load_keyring(&Settings::development())).await.unwrap().is_empty());
    let (id, alice, _) = submitted(&ctx).await;
    mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, PDF.to_vec()).await.unwrap();
    let stored = key_id_of(&range(0));
    let ring = load_keyring(&keys(KEY_B, Some("oops")));
    assert_eq!(mr::unknown_stored_key_ids(&ctx.p, &ring).await.unwrap(), vec![stored.clone()]);
    let lines = mr::report_keyring(&ctx.p, &ring).await.unwrap();
    assert_eq!(lines.len(), 2);
    assert!(lines[0].contains("entry 1 ignored"));
    assert!(lines[1].contains(&stored));
    assert!(lines.iter().all(|l| !l.contains(KEY_A) && !l.contains(KEY_B) && !l.contains("oops")));
    assert!(mr::report_keyring(&ctx.p, &load_keyring(&keys(KEY_A, None))).await.unwrap().is_empty());
    let none = mr::report_keyring(&ctx.p, &load_keyring(&Settings::development())).await.unwrap();
    assert_eq!(none.len(), 2, "{none:?}");
}

/// Every attestation is kept as its own row (who, when, version); the name of a person with a release is frozen.
#[tokio::test]
async fn attestations_are_append_only() {
    let ctx = setup_with(|s| s.with("MODEL_RELEASE_KEY", KEY_A)).await;
    let (id, alice, lea) = submitted(&ctx).await;
    approve(&ctx, &id).await;
    mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, PDF.to_vec()).await.unwrap();
    let renamed = [DepictedInput { id: Some(alice.clone()), ..person("Alicia", false) }, DepictedInput { id: Some(lea.clone()), ..person("Lea", true) }];
    assert_eq!(code(mr::attest_depicted(&ctx.p, &ctx.creator, &id, Some(&renamed)).await), ErrorCode::INVALID_INPUT);
    let same = [DepictedInput { id: Some(alice.clone()), ..person("Alice", false) }, DepictedInput { id: Some(lea.clone()), ..person("Lea M.", true) }];
    mr::attest_depicted(&ctx.p, &ctx.creator, &id, Some(&same)).await.unwrap();
    let history: Vec<(String, String, String, String)> = sqlx::query_as(
        r#"SELECT "personId", "alias", "attestationVersion", "attestedById" FROM "DepictedAttestation" WHERE "seriesId" = $1 ORDER BY "attestedAt", "alias""#,
    )
    .bind(&id)
    .fetch_all(&ctx.p.pool)
    .await
    .unwrap();
    let v = ATTESTATION_VERSION.to_string();
    let c = ctx.creator.clone();
    assert_eq!(history, vec![
        (alice.clone(), "Alice".into(), v.clone(), c.clone()),
        (lea.clone(), "Lea".into(), v.clone(), c.clone()),
        (alice.clone(), "Alice".into(), v.clone(), c.clone()),
        (lea.clone(), "Lea M.".into(), v.clone(), c.clone()),
    ]);
    // A refused photo records nothing.
    let before = scalar_i64(&ctx, r#"SELECT count(*) FROM "DepictedAttestation""#).await;
    let r = creator::add_photo_attested(&ctx.p, &ctx.creator, &id, b"not an image".to_vec(), meta("X", "COMMON"), Some(&same)).await;
    assert_eq!(code(r), ErrorCode::INVALID_IMAGE);
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "DepictedAttestation""#).await, before);
}

/// Sniffed (PDF, JPEG, PNG, 10 MB), checked against the creator and the collection; only ciphertext reaches the disk,
/// under releases/, mode 0600.
#[tokio::test]
async fn uploads_are_checked_and_encrypted() {
    let ctx = setup_with(|s| s.with("MODEL_RELEASE_KEY", KEY_A)).await;
    let (id, alice, _) = submitted(&ctx).await;
    let mut big = PDF.to_vec();
    big.resize(10 * 1024 * 1024 + 1, 0);
    for bad in [b"GIF89a...".to_vec(), b"plain text".to_vec(), Vec::new(), big] {
        assert_eq!(code(mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, bad).await), ErrorCode::INVALID_IMAGE);
    }
    let (other_series, _) = creator::create_series(&ctx.p, &ctx.creator, "Other", None).await.unwrap();
    assert_eq!(code(mr::upload_release(&ctx.p, &ctx.creator, &other_series, &alice, PDF.to_vec()).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(mr::upload_release(&ctx.p, &ctx.buyer, &id, &alice, PDF.to_vec()).await), ErrorCode::CREATOR_REQUIRED);
    mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, png(3)).await.unwrap();

    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let uri = format!("/api/creator/series/{id}/depicted/{alice}/release");
    // The declared size is checked before the body is read: missing, not a number, or over the limit.
    let (ct, body) = multipart(&[("file", Some("release.pdf"), PDF)]);
    let limit = (mr::MAX_RELEASE_REQUEST_BYTES + 1).to_string();
    for length in [None, Some("abc"), Some(limit.as_str())] {
        let extra: Vec<(&str, &str)> = length.map(|l| vec![("content-length", l)]).unwrap_or_default();
        let req = axum::http::Request::builder().method("POST").uri(&uri).header("host", "localhost:4001").header("cookie", &cookie).header("content-type", &ct);
        let req = extra.iter().fold(req, |r, (k, v)| r.header(*k, *v));
        let res = tower::ServiceExt::oneshot(app(&ctx), req.body(axum::body::Body::from(body.clone())).unwrap()).await.unwrap();
        assert_eq!(res.status(), 400, "{length:?}");
    }
    let r = send(&ctx, "POST", &uri, Some(&cookie), Some(&ct), body.clone(), &[("content-length", &body.len().to_string())]).await;
    assert_eq!(r.status, 200);
    let rid = r.json()["id"].as_str().unwrap().to_string();
    let (storage_key, mime, size, key_id): (String, String, i32, String) =
        sqlx::query_as(r#"SELECT "storageKey", "mimeType", "sizeBytes", "keyId" FROM "ModelRelease" WHERE "id" = $1"#).bind(&rid).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!((mime.as_str(), size as usize, key_id), ("application/pdf", PDF.len(), key_id_of(&parse_release_key(KEY_A).unwrap())));
    assert!(catalog::storage::is_release_key(&storage_key));
    let path = ctx.storage.path().join(&storage_key);
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    let on_disk = std::fs::read(&path).unwrap();
    assert!(!on_disk.windows(4).any(|w| w == b"%PDF"));
    let studio = creator::get_studio(&ctx.p, &ctx.creator).await.unwrap();
    assert_eq!(studio.series.iter().find(|s| s.id == id).unwrap().depicted.iter().find(|d| d.alias == "Alice").unwrap().releases, 2);
}

/// The HTTP routes: `publish` takes `depicted`, `photos` takes it as JSON text, `PUT depicted` replaces the list.
#[tokio::test]
async fn the_routes_carry_the_list() {
    let ctx = setup().await;
    set_flag(&ctx, "modelReleases", true).await;
    let id = draft_ready(&ctx).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let me = json!({ "alias": "Lea", "isCreator": true, "adult": true, "consent": true });
    let r = json_req(&ctx, "POST", &format!("/api/creator/series/{id}/publish"), Some(&cookie), json!({ "attestRights": true })).await;
    assert_eq!((r.status.as_u16(), r.code()), (400, json!("CONSENT_REQUIRED")));
    let r = json_req(&ctx, "POST", &format!("/api/creator/series/{id}/publish"), Some(&cookie), json!({ "attestRights": true, "depicted": "nope" })).await;
    assert_eq!((r.status.as_u16(), r.code()), (400, json!("INVALID_BODY")));
    let r = json_req(&ctx, "POST", &format!("/api/creator/series/{id}/publish"), Some(&cookie), json!({ "attestRights": true, "depicted": [me.clone()] })).await;
    assert_eq!(r.status, 200);
    approve(&ctx, &id).await;
    let (ct, body) = multipart(&[("file", Some("p.png"), &png(7)), ("rarity", None, b"COMMON")]);
    let r = send(&ctx, "POST", &format!("/api/creator/series/{id}/photos"), Some(&cookie), Some(&ct), body, &[]).await;
    assert_eq!(r.code(), json!("CONSENT_REQUIRED"));
    let list = json!([me]).to_string();
    let (ct, body) = multipart(&[("file", Some("p.png"), &png(7)), ("rarity", None, b"COMMON"), ("depicted", None, list.as_bytes())]);
    assert_eq!(send(&ctx, "POST", &format!("/api/creator/series/{id}/photos"), Some(&cookie), Some(&ct), body, &[]).await.status, 200);
    let r = json_req(&ctx, "PUT", &format!("/api/creator/series/{id}/depicted"), Some(&cookie), json!({ "depicted": [{ "alias": "Bob", "isCreator": false, "adult": true, "consent": true }] })).await;
    assert_eq!(r.status, 200);
    assert_eq!(people(&ctx, &id).await.into_iter().map(|p| p.1).collect::<Vec<_>>(), vec!["Bob"]);
}

/* ---------- rotation and deletion ---------- */

/// Dry run writes nothing; a real run moves every data key (files untouched); a second run finds nothing; a record
/// that cannot be unwrapped is reported and left as is.
#[tokio::test]
async fn rotation_rewraps_data_keys_only() {
    let ctx = setup_with(|s| s.with("MODEL_RELEASE_KEY", KEY_A)).await;
    let (id, alice, lea) = submitted(&ctx).await;
    mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, PDF.to_vec()).await.unwrap();
    mr::upload_release(&ctx.p, &ctx.creator, &id, &lea, png(4)).await.unwrap();
    let rows = || async {
        sqlx::query_as::<_, (String, String, Vec<u8>, String)>(r#"SELECT "id", "keyId", "wrappedKey", "storageKey" FROM "ModelRelease" ORDER BY "id""#)
            .fetch_all(&ctx.p.pool)
            .await
            .unwrap()
    };
    let files = |rows: &[(String, String, Vec<u8>, String)]| rows.iter().map(|r| std::fs::read(ctx.storage.path().join(&r.3)).unwrap()).collect::<Vec<_>>();
    let before = rows().await;
    let files_before = files(&before);
    let ring = load_keyring(&keys(KEY_B, Some(KEY_A)));
    let from = key_id_of(&parse_release_key(KEY_A).unwrap());
    let to = ring.current.as_ref().unwrap().id.clone();

    let dry = mr::rotate_release_keys(&ctx.p, &ring, &from, &to, true).await.unwrap();
    assert_eq!((dry.total, dry.rewrapped, dry.failed.len(), dry.dry_run), (2, 2, 0, true));
    assert_eq!(rows().await, before);

    let real = mr::rotate_release_keys(&ctx.p, &ring, &from, &to, false).await.unwrap();
    assert_eq!((real.total, real.rewrapped), (2, 2));
    let after = rows().await;
    assert!(after.iter().all(|r| r.1 == to));
    assert!(after.iter().zip(&before).all(|(a, b)| a.2 != b.2));
    assert_eq!(files(&after), files_before);
    assert_eq!(mr::rotate_release_keys(&ctx.p, &ring, &from, &to, false).await.unwrap().total, 0);
    let only_new = load_keyring(&keys(KEY_B, None));
    let (rid, key_id, wrapped, storage_key) = &after[0];
    let (series, person): (String, String) = sqlx::query_as(r#"SELECT "seriesId", "depictedPersonId" FROM "ModelRelease" WHERE "id" = $1"#).bind(rid).fetch_one(&ctx.p.pool).await.unwrap();
    let b = Binding { release_id: rid.clone(), series_id: series, person_id: person };
    assert!(decrypt_release(&std::fs::read(ctx.storage.path().join(storage_key)).unwrap(), key_id, wrapped, &b, &only_new).is_ok());

    assert!(mr::rotate_release_keys(&ctx.p, &ring, &to, &to, true).await.is_err());
    assert!(mr::rotate_release_keys(&ctx.p, &ring, "0000000000000000", &to, true).await.is_err());

    sqlx::query(r#"UPDATE "ModelRelease" SET "seriesId" = 'tampered' WHERE "id" = $1"#).bind(rid).execute(&ctx.p.pool).await.unwrap();
    let back = mr::rotate_release_keys(&ctx.p, &ring, &to, &from, false).await.unwrap();
    assert_eq!((back.total, back.rewrapped, back.failed.clone()), (2, 1, vec![rid.clone()]));
}

/// Deleting a draft removes its encrypted release files.
#[tokio::test]
async fn deleting_a_draft_removes_its_releases() {
    let ctx = setup_with(|s| s.with("MODEL_RELEASE_KEY", KEY_A)).await;
    set_flag(&ctx, "modelReleases", true).await;
    let id = draft_ready(&ctx).await;
    mr::attest_depicted(&ctx.p, &ctx.creator, &id, Some(&[person("Alice", false)])).await.unwrap();
    let alice = people(&ctx, &id).await[0].0.clone();
    let rid = mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, PDF.to_vec()).await.unwrap();
    let key = scalar_str(&ctx, &format!(r#"SELECT "storageKey" FROM "ModelRelease" WHERE "id" = '{rid}'"#)).await;
    creator::delete_series(&ctx.p, &ctx.creator, &id).await.unwrap();
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "ModelRelease""#).await, 0);
    assert!(!ctx.storage.path().join(key).exists());
}
