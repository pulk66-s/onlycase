//! Envelope encryption of model releases (`src/lib/release-crypto.ts`, flag `modelReleases`, docs/MODEL_RELEASES.md).
//!
//! - Each file gets its own random 256-bit data key and is encrypted with AES-256-GCM (random 96-bit IV); the
//!   authenticated data binds it to its release, collection and person.
//! - The data key is wrapped with AES-256-GCM under the key-encryption key `MODEL_RELEASE_KEY` (random IV); its
//!   authenticated data adds the `keyId`, a fingerprint of that key. Rotation re-wraps data keys only.
//! - `MODEL_RELEASE_KEY` is not `SEED_MASTER_KEY`: 32 bytes, as 64 hex characters or base64. Old keys still needed to
//!   read go in `MODEL_RELEASE_KEYS_PREVIOUS` (comma-separated).
//! - Every decryption failure is the same [`ReleaseCryptoError`]; no message ever carries key material.
//!
//! Byte for byte the formats of the TypeScript twin: file = `"OCR1"` ‖ IV(12) ‖ tag(16) ‖ ciphertext, wrapped key =
//! IV(12) ‖ tag(16) ‖ encrypted data key(32).

use aes_gcm::aead::{AeadInPlace, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce, Tag};
use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig};
use base64::engine::DecodePaddingMode;
use base64::{alphabet, Engine};
use platform::text::js_trim;
use platform::Settings;
use rand::RngCore;
use sha2::{Digest, Sha256};

const FILE_MAGIC: &[u8; 4] = b"OCR1";
const IV_BYTES: usize = 12;
const TAG_BYTES: usize = 16;
const KEY_BYTES: usize = 32;
/// IV + tag + the encrypted 32-byte data key.
pub const WRAPPED_KEY_BYTES: usize = IV_BYTES + TAG_BYTES + KEY_BYTES;
const KEY_ID_LABEL: &str = "onlycase-model-release-key-id-v1";

/// The one error of a failed decryption, whatever failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseCryptoError;

impl std::fmt::Display for ReleaseCryptoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Model release unreadable")
    }
}
impl std::error::Error for ReleaseCryptoError {}

/// A key-encryption key and its fingerprint. `Debug` never prints the key.
#[derive(Clone)]
pub struct ReleaseKey {
    pub id: String,
    key: [u8; KEY_BYTES],
}

impl ReleaseKey {
    /// The key itself, for [`seal`] / [`open`] (never printed).
    pub fn key(&self) -> &[u8; KEY_BYTES] {
        &self.key
    }
}

impl std::fmt::Debug for ReleaseKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "ReleaseKey({})", self.id)
    }
}

/// `current` wraps new releases; `keys` (current and previous) unwrap; `problem` says why `current` is missing;
/// `skipped`: 1-based positions of `MODEL_RELEASE_KEYS_PREVIOUS` entries ignored as malformed or weak.
#[derive(Debug, Clone, Default)]
pub struct Keyring {
    pub current: Option<ReleaseKey>,
    pub keys: Vec<ReleaseKey>,
    pub problem: Option<String>,
    pub skipped: Vec<usize>,
}

/// `MIN_DISTINCT_BYTES`: a real random key has ~30 distinct byte values; fewer is a typo or a placeholder.
pub const MIN_DISTINCT_BYTES: usize = 16;

impl Keyring {
    pub fn get(&self, id: &str) -> Option<&ReleaseKey> {
        self.keys.iter().find(|k| k.id == id)
    }
}

/// What the encryption is bound to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Binding {
    pub release_id: String,
    pub series_id: String,
    pub person_id: String,
}

/// `keyIdOf`: the first 16 hex characters of SHA-256(label ‖ key).
pub fn key_id_of(key: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(KEY_ID_LABEL.as_bytes());
    h.update(key);
    hex::encode(h.finalize())[..16].to_string()
}

/// Lenient like Node's base64 decoder (padding optional, trailing bits ignored).
const B64: GeneralPurpose =
    GeneralPurpose::new(&alphabet::STANDARD, GeneralPurposeConfig::new().with_decode_allow_trailing_bits(true).with_decode_padding_mode(DecodePaddingMode::Indifferent));

/// `isWeakKey`: too few distinct byte values to be a random key.
pub fn is_weak_key(key: &[u8]) -> bool {
    key.iter().collect::<std::collections::HashSet<_>>().len() < MIN_DISTINCT_BYTES
}

/// `parseReleaseKey`: a usable key, well formed and not weak.
pub fn parse_release_key(raw: &str) -> Option<[u8; KEY_BYTES]> {
    decode_release_key(raw).filter(|k| !is_weak_key(k))
}

/// `decodeReleaseKey`: 64 hex characters, or base64 / base64url (padded or not) of exactly 32 bytes.
pub fn decode_release_key(raw: &str) -> Option<[u8; KEY_BYTES]> {
    let s = js_trim(raw);
    if s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return hex::decode(s).ok()?.try_into().ok();
    }
    let body = s.strip_suffix('=').unwrap_or(s);
    if body.len() != 43 || !body.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/_-".contains(&b)) {
        return None;
    }
    let normalized: String = body.chars().map(|c| match c { '-' => '+', '_' => '/', c => c }).collect();
    B64.decode(normalized).ok()?.try_into().ok()
}

const KEY_FORMAT: &str = "must be 32 bytes, written as 64 hexadecimal characters or base64";
const KEY_WEAK: &str = "is too weak (too few distinct bytes): generate it with `openssl rand -base64 32`";

fn release_key(key: [u8; KEY_BYTES]) -> ReleaseKey {
    ReleaseKey { id: key_id_of(&key), key }
}

/// `loadKeyring`: reads `MODEL_RELEASE_KEY` and `MODEL_RELEASE_KEYS_PREVIOUS`. Never fails: a bad current key leaves
/// `current` empty, with the reason; a bad previous key is skipped (position in `skipped`) without disabling the others.
pub fn load_keyring(settings: &Settings) -> Keyring {
    load_named_keyring(settings, "MODEL_RELEASE_KEY", "MODEL_RELEASE_KEYS_PREVIOUS")
}

/// `loadNamedKeyring(name, previousName)`: [`load_keyring`] for another pair of variables (same formats, checks, messages).
pub fn load_named_keyring(settings: &Settings, name: &str, previous_name: &str) -> Keyring {
    let mut keys: Vec<ReleaseKey> = Vec::new();
    let mut skipped = Vec::new();
    let previous = settings.var(previous_name).unwrap_or("");
    for (i, p) in previous.split(',').map(js_trim).filter(|p| !p.is_empty()).enumerate() {
        match parse_release_key(p) {
            Some(k) => {
                let k = release_key(k);
                if keys.iter().all(|x| x.id != k.id) {
                    keys.push(k);
                }
            }
            None => skipped.push(i + 1),
        }
    }
    let problem = |problem: String, keys: Vec<ReleaseKey>, skipped: Vec<usize>| Keyring { current: None, keys, problem: Some(problem), skipped };
    let Some(raw) = settings.var(name).map(js_trim).filter(|s| !s.is_empty()) else {
        return problem(format!("{name} is not set"), keys, skipped);
    };
    let Some(key) = decode_release_key(raw) else {
        return problem(format!("{name} {KEY_FORMAT}"), keys, skipped);
    };
    if is_weak_key(&key) {
        return problem(format!("{name} {KEY_WEAK}"), keys, skipped);
    }
    let current = release_key(key);
    if keys.iter().all(|x| x.id != current.id) {
        keys.insert(0, current.clone());
    }
    Keyring { current: Some(current), keys, problem: None, skipped }
}

fn file_aad(b: &Binding) -> Vec<u8> {
    ["onlycase-release-file-v1", &b.release_id, &b.series_id, &b.person_id].join("\n").into_bytes()
}

fn key_aad(key_id: &str, b: &Binding) -> Vec<u8> {
    ["onlycase-release-key-v1", key_id, &b.release_id, &b.series_id, &b.person_id].join("\n").into_bytes()
}

/// AES-256-GCM with a random IV: IV(12) ‖ tag(16) ‖ ciphertext (`seal`).
pub fn seal(key: &[u8; KEY_BYTES], plain: &[u8], aad: &[u8]) -> Vec<u8> {
    let mut iv = [0u8; IV_BYTES];
    rand::thread_rng().fill_bytes(&mut iv);
    let cipher = Aes256Gcm::new_from_slice(key).expect("32-byte key");
    let mut buf = plain.to_vec();
    let tag = cipher.encrypt_in_place_detached(Nonce::from_slice(&iv), aad, &mut buf).expect("AES-GCM encryption");
    let mut out = Vec::with_capacity(IV_BYTES + TAG_BYTES + buf.len());
    out.extend_from_slice(&iv);
    out.extend_from_slice(&tag);
    out.extend_from_slice(&buf);
    out
}

/// Opens what [`seal`] made (`open`); any failure → [`ReleaseCryptoError`].
pub fn open(key: &[u8; KEY_BYTES], sealed: &[u8], aad: &[u8]) -> Result<Vec<u8>, ReleaseCryptoError> {
    if sealed.len() < IV_BYTES + TAG_BYTES {
        return Err(ReleaseCryptoError);
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| ReleaseCryptoError)?;
    let mut buf = sealed[IV_BYTES + TAG_BYTES..].to_vec();
    cipher
        .decrypt_in_place_detached(Nonce::from_slice(&sealed[..IV_BYTES]), aad, &mut buf, Tag::from_slice(&sealed[IV_BYTES..IV_BYTES + TAG_BYTES]))
        .map_err(|_| ReleaseCryptoError)?;
    Ok(buf)
}

fn unwrap_data_key(key_id: &str, wrapped: &[u8], b: &Binding, keyring: &Keyring) -> Result<[u8; KEY_BYTES], ReleaseCryptoError> {
    let kek = keyring.get(key_id).ok_or(ReleaseCryptoError)?;
    if wrapped.len() != WRAPPED_KEY_BYTES {
        return Err(ReleaseCryptoError);
    }
    open(&kek.key, wrapped, &key_aad(key_id, b))?.try_into().map_err(|_| ReleaseCryptoError)
}

/// An encrypted release: the file to store and the record's `keyId` / `wrappedKey`.
#[derive(Debug, Clone)]
pub struct Sealed {
    pub blob: Vec<u8>,
    pub key_id: String,
    pub wrapped_key: Vec<u8>,
}

/// `encryptRelease`: a fresh data key, wrapped by the current key. `None` without a current key (callers check first).
pub fn encrypt_release(plain: &[u8], b: &Binding, keyring: &Keyring) -> Option<Sealed> {
    let kek = keyring.current.as_ref()?;
    let mut dk = [0u8; KEY_BYTES];
    rand::thread_rng().fill_bytes(&mut dk);
    let mut blob = FILE_MAGIC.to_vec();
    blob.extend(seal(&dk, plain, &file_aad(b)));
    let wrapped_key = seal(&kek.key, &dk, &key_aad(&kek.id, b));
    dk.fill(0);
    Some(Sealed { blob, key_id: kek.id.clone(), wrapped_key })
}

/// `decryptRelease`: in memory; any failure → [`ReleaseCryptoError`].
pub fn decrypt_release(blob: &[u8], key_id: &str, wrapped_key: &[u8], b: &Binding, keyring: &Keyring) -> Result<Vec<u8>, ReleaseCryptoError> {
    if blob.len() < FILE_MAGIC.len() || &blob[..FILE_MAGIC.len()] != FILE_MAGIC {
        return Err(ReleaseCryptoError);
    }
    let mut dk = unwrap_data_key(key_id, wrapped_key, b, keyring)?;
    let out = open(&dk, &blob[FILE_MAGIC.len()..], &file_aad(b));
    dk.fill(0);
    out
}

/// `rewrapDataKey`: the record's data key re-wrapped under `to_key_id` (the file is untouched). Returns `(keyId, wrappedKey)`.
pub fn rewrap_data_key(key_id: &str, wrapped_key: &[u8], b: &Binding, keyring: &Keyring, to_key_id: &str) -> Result<(String, Vec<u8>), ReleaseCryptoError> {
    let to = keyring.get(to_key_id).ok_or(ReleaseCryptoError)?;
    let mut dk = unwrap_data_key(key_id, wrapped_key, b, keyring)?;
    let wrapped = seal(&to.key, &dk, &key_aad(&to.id, b));
    dk.fill(0);
    Ok((to.id.clone(), wrapped))
}
