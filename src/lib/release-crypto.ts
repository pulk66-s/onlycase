import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Envelope encryption of model releases (flag `modelReleases`, docs/MODEL_RELEASES.md).
 *
 * - Each file gets its own random 256-bit data key and is encrypted with AES-256-GCM (random 96-bit IV). The authenticated
 *   data binds the file to its release, collection and person, so a file swapped between records fails to decrypt.
 * - The data key is encrypted ("wrapped") with AES-256-GCM under the key-encryption key MODEL_RELEASE_KEY (random IV too).
 *   Its authenticated data adds the `keyId`, so a record relabelled with another key id fails too.
 * - `keyId` is a fingerprint of the key-encryption key (never the key itself), stored next to the wrapped key: rotating the
 *   key re-wraps the data keys only (`rewrapDataKey`), the files never change.
 * - MODEL_RELEASE_KEY is NOT SEED_MASTER_KEY: a separate 32-byte secret, given as 64 hex characters or base64. Old keys still
 *   needed for reading (before or during a rotation) go in MODEL_RELEASE_KEYS_PREVIOUS, comma-separated.
 * - Every decryption failure (wrong key, unknown key id, tampered file, IV, tag, record or authenticated data) throws the same
 *   `ReleaseCryptoError`, with the same message: nothing tells which part was wrong. No key material is ever put in a message.
 *
 * The Rust twin (rust/crates/catalog/src/release_crypto.rs) reads and writes byte for byte the same formats.
 */

const FILE_MAGIC = Buffer.from("OCR1", "latin1");
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
/** IV + tag + the encrypted 32-byte data key. */
export const WRAPPED_KEY_BYTES = IV_BYTES + TAG_BYTES + KEY_BYTES;
const KEY_ID_LABEL = "onlycase-model-release-key-id-v1";

export type ReleaseKey = { id: string; key: Buffer };
/** `current` wraps new releases; `keys` (current and previous) unwrap. `problem` says why `current` is missing, never the key. */
export type Keyring = { current: ReleaseKey | null; keys: Map<string, ReleaseKey>; problem: string | null };
/** What the encryption is bound to. Ids never contain a newline (cuid / uuid). */
export type ReleaseBinding = { releaseId: string; seriesId: string; personId: string };
export type WrappedRecord = ReleaseBinding & { keyId: string; wrappedKey: Uint8Array };

/** The one error of a failed decryption, whatever failed. */
export class ReleaseCryptoError extends Error {
  constructor() {
    super("Model release unreadable");
    this.name = "ReleaseCryptoError";
  }
}

/** Fingerprint of a key-encryption key: the first 16 hex characters of SHA-256(label ‖ key). */
export const keyIdOf = (key: Buffer) => createHash("sha256").update(KEY_ID_LABEL).update(key).digest("hex").slice(0, 16);

/** 64 hex characters, or base64 / base64url (padded or not) of exactly 32 bytes; anything else is refused (null). */
export function parseReleaseKey(raw: string): Buffer | null {
  const s = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, "hex");
  if (!/^[A-Za-z0-9+/_-]{43}={0,1}$/.test(s)) return null;
  const b = Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return b.length === KEY_BYTES ? b : null;
}

const KEY_FORMAT = "must be 32 bytes, written as 64 hexadecimal characters or base64";

/** Reads MODEL_RELEASE_KEY (current) and MODEL_RELEASE_KEYS_PREVIOUS. Never throws: a bad configuration leaves `current` null. */
export function loadKeyring(env: Record<string, string | undefined> = process.env): Keyring {
  const keys = new Map<string, ReleaseKey>();
  const raw = env.MODEL_RELEASE_KEY?.trim();
  if (!raw) return { current: null, keys, problem: "MODEL_RELEASE_KEY is not set" };
  const key = parseReleaseKey(raw);
  if (!key) return { current: null, keys, problem: `MODEL_RELEASE_KEY ${KEY_FORMAT}` };
  const current = { id: keyIdOf(key), key };
  keys.set(current.id, current);
  const previous = (env.MODEL_RELEASE_KEYS_PREVIOUS ?? "").split(",").map((k) => k.trim()).filter(Boolean);
  for (const [i, p] of previous.entries()) {
    const k = parseReleaseKey(p);
    if (!k) return { current: null, keys: new Map(), problem: `MODEL_RELEASE_KEYS_PREVIOUS entry ${i + 1} ${KEY_FORMAT}` };
    keys.set(keyIdOf(k), { id: keyIdOf(k), key: k });
  }
  return { current, keys, problem: null };
}

const fileAad = (b: ReleaseBinding) => Buffer.from(["onlycase-release-file-v1", b.releaseId, b.seriesId, b.personId].join("\n"), "utf8");
const keyAad = (keyId: string, b: ReleaseBinding) => Buffer.from(["onlycase-release-key-v1", keyId, b.releaseId, b.seriesId, b.personId].join("\n"), "utf8");

function seal(key: Buffer, plain: Buffer, aad: Buffer) {
  const iv = randomBytes(IV_BYTES);
  const c = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  c.setAAD(aad);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

function open(key: Buffer, sealed: Buffer, aad: Buffer) {
  try {
    if (sealed.length < IV_BYTES + TAG_BYTES) throw new Error();
    const d = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    d.setAAD(aad);
    d.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([d.update(sealed.subarray(IV_BYTES + TAG_BYTES)), d.final()]);
  } catch {
    throw new ReleaseCryptoError();
  }
}

function wrap(kek: ReleaseKey, dataKey: Buffer, b: ReleaseBinding) {
  return seal(kek.key, dataKey, keyAad(kek.id, b));
}

/** The data key of a record, unwrapped with the key its `keyId` names. */
function unwrapDataKey(record: WrappedRecord, keyring: Keyring) {
  const kek = keyring.keys.get(record.keyId);
  const wrapped = Buffer.from(record.wrappedKey);
  if (!kek || wrapped.length !== WRAPPED_KEY_BYTES) throw new ReleaseCryptoError();
  const dk = open(kek.key, wrapped, keyAad(record.keyId, record));
  if (dk.length !== KEY_BYTES) throw new ReleaseCryptoError();
  return dk;
}

/** Encrypts a release with a fresh data key, wrapped by the current key. Throws if no current key (callers check first). */
export function encryptRelease(plain: Buffer, binding: ReleaseBinding, keyring: Keyring) {
  if (!keyring.current) throw new Error("No model release key configured");
  const dataKey = randomBytes(KEY_BYTES);
  try {
    const blob = Buffer.concat([FILE_MAGIC, seal(dataKey, plain, fileAad(binding))]);
    return { blob, keyId: keyring.current.id, wrappedKey: wrap(keyring.current, dataKey, binding) };
  } finally {
    dataKey.fill(0);
  }
}

/** Decrypts a stored release in memory. Any failure → ReleaseCryptoError. */
export function decryptRelease(blob: Buffer, record: WrappedRecord, keyring: Keyring): Buffer {
  if (blob.length < FILE_MAGIC.length || !blob.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)) throw new ReleaseCryptoError();
  const dk = unwrapDataKey(record, keyring);
  try {
    return open(dk, blob.subarray(FILE_MAGIC.length), fileAad(record));
  } finally {
    dk.fill(0);
  }
}

/** Key rotation: the record's data key, re-wrapped under the key `toKeyId` (the file is untouched). */
export function rewrapDataKey(record: WrappedRecord, keyring: Keyring, toKeyId: string): { keyId: string; wrappedKey: Buffer } {
  const to = keyring.keys.get(toKeyId);
  if (!to) throw new ReleaseCryptoError();
  const dk = unwrapDataKey(record, keyring);
  try {
    return { keyId: to.id, wrappedKey: wrap(to, dk, record) };
  } finally {
    dk.fill(0);
  }
}
