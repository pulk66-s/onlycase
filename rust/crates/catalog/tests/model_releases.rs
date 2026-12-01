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
use catalog::release_crypto::{decrypt_release, encrypt_release, key_id_of, load_keyring, parse_release_key, rewrap_data_key, Binding, ReleaseCryptoError, WRAPPED_KEY_BYTES};
use common::*;
use platform::{ErrorCode, Settings};
use serde_json::json;

const KEY_A: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
/// 32 × 0xb2 in base64.
const KEY_B: &str = "srKysrKysrKysrKysrKysrKysrKysrKysrKysrKysrI=";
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

/// 64 hex characters or base64 (padded, unpadded, url-safe) of 32 bytes, nothing else.
#[test]
fn keys_are_32_bytes_in_hex_or_base64() {
    assert_eq!(parse_release_key(&"11".repeat(32)), Some([0x11; 32]));
    assert_eq!(parse_release_key(KEY_B), Some([0xb2; 32]));
    assert_eq!(parse_release_key(KEY_B.trim_end_matches('=')), Some([0xb2; 32]));
    assert_eq!(parse_release_key("-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_s"), Some([0xfb; 32]));
    for bad in ["", &"11".repeat(31), &"11".repeat(33), &"zz".repeat(32), "AAAA", "not a key"] {
        assert_eq!(parse_release_key(bad), None, "{bad}");
    }
}

/// The key id is a fingerprint (same as TypeScript), and a missing or malformed key leaves no current key, with a
/// reason that never quotes the value.
#[test]
fn the_keyring_never_fails_and_never_leaks() {
    let k = load_keyring(&keys(&"11".repeat(32), None));
    assert_eq!(k.current.as_ref().unwrap().id, "6e7e8c31ad713f9f");
    assert_eq!(key_id_of(&[0x11; 32]), "6e7e8c31ad713f9f");
    assert!(!format!("{k:?}").contains("1111"));
    assert_eq!(load_keyring(&Settings::development()).problem.as_deref(), Some("MODEL_RELEASE_KEY is not set"));
    let bad = load_keyring(&keys("secret-but-too-short", None));
    assert!(bad.current.is_none());
    assert!(bad.problem.as_deref().unwrap().starts_with("MODEL_RELEASE_KEY must be 32 bytes"));
    assert!(!bad.problem.unwrap().contains("secret"));
    let bad_prev = load_keyring(&keys(KEY_A, Some(&format!("{KEY_B}, oops"))));
    assert!(bad_prev.current.is_none());
    assert!(bad_prev.problem.unwrap().contains("entry 2"));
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

/// The vector made by the TypeScript implementation (src/lib/release-crypto.test.ts) decrypts here.
#[test]
fn decrypts_the_typescript_vector() {
    let k = load_keyring(&keys(&"11".repeat(32), None));
    let b = Binding { release_id: "rel-fixture".into(), series_id: "series-fixture".into(), person_id: "person-fixture".into() };
    let wrapped = hex::decode("bc776c821ceb0dadaf9da1cabd3b27486b15542583ef30e4720684cc7fd9e439c6688dfe390a101caf2a87112ae201eda2be9ca1a6f854931e9794a4").unwrap();
    let blob = hex::decode("4f43523145b7940472ebeafe63c12533495b18df7ddc7131ffe99e329c6d6a2575bae6bf68472d5b35165ab76229dcfb94fc92966c3b9397").unwrap();
    assert_eq!(decrypt_release(&blob, "6e7e8c31ad713f9f", &wrapped, &b, &k).unwrap(), b"%PDF-1.4 fixture release");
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

/// Updating the list keeps a person with a release on file, removes the others; another creator gets 404.
#[tokio::test]
async fn the_list_keeps_people_with_a_release() {
    let ctx = setup_with(|s| s.with("MODEL_RELEASE_KEY", KEY_A)).await;
    let (id, alice, lea) = submitted(&ctx).await;
    mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, PDF.to_vec()).await.unwrap();
    mr::attest_depicted(&ctx.p, &ctx.creator, &id, Some(&[DepictedInput { id: Some(lea.clone()), ..person("Lea", true) }])).await.unwrap();
    assert_eq!(people(&ctx, &id).await.len(), 2);
    mr::attest_depicted(&ctx.p, &ctx.creator, &id, Some(&[person("Carol", false)])).await.unwrap();
    assert_eq!(people(&ctx, &id).await.into_iter().map(|p| p.1).collect::<Vec<_>>(), vec!["Alice", "Carol"]);
    let other = new_user(&ctx.p, "o@test.local", "other").await;
    creator::enable_creator(&ctx.p, &other, creator::EnableCreatorInput { handle: "other_x".into(), display_name: "Other".into(), bio: None, accept_terms: true }).await.unwrap();
    assert_eq!(code(mr::attest_depicted(&ctx.p, &other, &id, Some(&[person("X", false)])).await), ErrorCode::NOT_FOUND);
}

/* ---------- uploads ---------- */

/// Missing or malformed key (or a malformed previous key): 503 RELEASE_KEY_UNAVAILABLE, nothing stored.
#[tokio::test]
async fn uploads_need_a_valid_key() {
    for settings in [None, Some(("MODEL_RELEASE_KEY", "")), Some(("MODEL_RELEASE_KEY", "too-short")), Some(("MODEL_RELEASE_KEYS_PREVIOUS", "nope"))] {
        let ctx = setup_with(|s| match settings {
            None => s,
            Some(("MODEL_RELEASE_KEYS_PREVIOUS", v)) => s.with("MODEL_RELEASE_KEY", KEY_A).with("MODEL_RELEASE_KEYS_PREVIOUS", v),
            Some((k, v)) => s.with(k, v),
        })
        .await;
        let (id, alice, _) = submitted(&ctx).await;
        let e = mr::upload_release(&ctx.p, &ctx.creator, &id, &alice, PDF.to_vec()).await.unwrap_err();
        assert_eq!((e.code(), e.code().unwrap().status()), (Some(ErrorCode::RELEASE_KEY_UNAVAILABLE), 503));
        assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "ModelRelease""#).await, 0);
    }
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
    let (ct, body) = multipart(&[("file", Some("release.pdf"), PDF)]);
    let r = send(&ctx, "POST", &format!("/api/creator/series/{id}/depicted/{alice}/release"), Some(&cookie), Some(&ct), body, &[]).await;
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
