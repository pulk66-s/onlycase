import { describe, expect, it } from "vitest";
import { decryptRelease, encryptRelease, keyIdOf, loadKeyring, parseReleaseKey, ReleaseCryptoError, rewrapDataKey, WRAPPED_KEY_BYTES } from "./release-crypto";

const KEY_A = "11".repeat(32);
const KEY_B = Buffer.alloc(32, 0x22).toString("base64");
const binding = { releaseId: "rel-1", seriesId: "series-1", personId: "person-1" };
const pdf = Buffer.from("%PDF-1.7 a signed release, not a real one");

/** Made once by this implementation; the Rust twin (rust/crates/catalog/tests/model_releases.rs) decrypts the same bytes. */
const FIXTURE = {
  keyId: "6e7e8c31ad713f9f",
  wrappedKey: "bc776c821ceb0dadaf9da1cabd3b27486b15542583ef30e4720684cc7fd9e439c6688dfe390a101caf2a87112ae201eda2be9ca1a6f854931e9794a4",
  blob: "4f43523145b7940472ebeafe63c12533495b18df7ddc7131ffe99e329c6d6a2575bae6bf68472d5b35165ab76229dcfb94fc92966c3b9397",
  binding: { releaseId: "rel-fixture", seriesId: "series-fixture", personId: "person-fixture" },
  plain: "%PDF-1.4 fixture release",
};

function sealed(keys = loadKeyring({ MODEL_RELEASE_KEY: KEY_A })) {
  const out = encryptRelease(pdf, binding, keys);
  return { keys, out, record: { ...binding, keyId: out.keyId, wrappedKey: out.wrappedKey } };
}
const flip = (b: Buffer, i: number) => { const c = Buffer.from(b); c[i] ^= 0x01; return c; };

describe("model release keys", () => {
  it("accept 32 bytes as hex or base64 (padded, unpadded, url-safe), nothing else", () => {
    expect(parseReleaseKey(KEY_A)?.equals(Buffer.alloc(32, 0x11))).toBe(true);
    expect(parseReleaseKey(KEY_B)?.equals(Buffer.alloc(32, 0x22))).toBe(true);
    expect(parseReleaseKey(KEY_B.replace(/=$/, ""))?.length).toBe(32);
    const urlSafe = Buffer.alloc(32, 0xfb).toString("base64url");
    expect(parseReleaseKey(urlSafe)?.equals(Buffer.alloc(32, 0xfb))).toBe(true);
    for (const bad of ["", "11".repeat(31), "11".repeat(33), "zz".repeat(32), Buffer.alloc(31).toString("base64"), Buffer.alloc(33).toString("base64"), "not a key"]) {
      expect(parseReleaseKey(bad)).toBeNull();
    }
  });

  it("are named by a fingerprint, never by the key itself", () => {
    const keys = loadKeyring({ MODEL_RELEASE_KEY: KEY_A });
    expect(keys.current?.id).toBe(keyIdOf(Buffer.alloc(32, 0x11)));
    expect(keys.current?.id).toMatch(/^[0-9a-f]{16}$/);
    expect(KEY_A).not.toContain(keys.current!.id);
    expect(keys.current?.id).toBe(FIXTURE.keyId);
  });

  it("missing or malformed: no current key and a reason that never quotes the value (no throw)", () => {
    expect(loadKeyring({})).toMatchObject({ current: null, problem: "MODEL_RELEASE_KEY is not set" });
    expect(loadKeyring({ MODEL_RELEASE_KEY: "   " }).current).toBeNull();
    const bad = loadKeyring({ MODEL_RELEASE_KEY: "secret-but-too-short" });
    expect(bad.current).toBeNull();
    expect(bad.problem).toContain("MODEL_RELEASE_KEY must be 32 bytes");
    expect(bad.problem).not.toContain("secret-but-too-short");
    const badPrev = loadKeyring({ MODEL_RELEASE_KEY: KEY_A, MODEL_RELEASE_KEYS_PREVIOUS: `${KEY_B}, oops` });
    expect(badPrev).toMatchObject({ current: null, problem: expect.stringContaining("entry 2") });
    expect(badPrev.problem).not.toContain("oops");
    const both = loadKeyring({ MODEL_RELEASE_KEY: KEY_A, MODEL_RELEASE_KEYS_PREVIOUS: KEY_B });
    expect([...both.keys.keys()].sort()).toEqual([keyIdOf(Buffer.alloc(32, 0x11)), keyIdOf(Buffer.alloc(32, 0x22))].sort());
    expect(() => encryptRelease(pdf, binding, loadKeyring({}))).toThrow();
  });
});

describe("model release encryption", () => {
  it("round-trips, with a fresh data key and IV each time and no plaintext in the output", () => {
    const { keys, out, record } = sealed();
    expect(out.wrappedKey).toHaveLength(WRAPPED_KEY_BYTES);
    expect(out.blob.subarray(0, 4).toString()).toBe("OCR1");
    expect(out.blob.includes(Buffer.from("signed release"))).toBe(false);
    expect(decryptRelease(out.blob, record, keys).equals(pdf)).toBe(true);
    const again = encryptRelease(pdf, binding, keys);
    expect(again.blob.equals(out.blob)).toBe(false);
    expect(again.wrappedKey.equals(out.wrappedKey)).toBe(false);
  });

  it("decrypts the fixed vector (the same bytes as the Rust twin)", () => {
    const keys = loadKeyring({ MODEL_RELEASE_KEY: KEY_A });
    const record = { ...FIXTURE.binding, keyId: FIXTURE.keyId, wrappedKey: Buffer.from(FIXTURE.wrappedKey, "hex") };
    expect(decryptRelease(Buffer.from(FIXTURE.blob, "hex"), record, keys).toString()).toBe(FIXTURE.plain);
  });

  it("detects tampering with the file: ciphertext, tag, IV, magic, truncation", () => {
    const { keys, out, record } = sealed();
    const last = out.blob.length - 1;
    for (const blob of [flip(out.blob, last), flip(out.blob, 4 + 12), flip(out.blob, 4), flip(out.blob, 0), out.blob.subarray(0, 20), Buffer.alloc(0)]) {
      expect(() => decryptRelease(blob, record, keys)).toThrow(ReleaseCryptoError);
    }
  });

  it("detects tampering with the record: wrapped key, its IV, the authenticated ids", () => {
    const { keys, out, record } = sealed();
    const w = out.wrappedKey;
    for (const r of [
      { ...record, wrappedKey: flip(w, w.length - 1) },
      { ...record, wrappedKey: flip(w, 0) },
      { ...record, wrappedKey: w.subarray(0, 40) },
      { ...record, releaseId: "rel-2" },
      { ...record, seriesId: "series-2" },
      { ...record, personId: "person-2" },
    ]) {
      expect(() => decryptRelease(out.blob, r, keys)).toThrow(ReleaseCryptoError);
    }
  });

  it("refuses the wrong key and a wrong or relabelled keyId, with the same error every time", () => {
    const { out, record } = sealed();
    const other = loadKeyring({ MODEL_RELEASE_KEY: KEY_B });
    const both = loadKeyring({ MODEL_RELEASE_KEY: KEY_B, MODEL_RELEASE_KEYS_PREVIOUS: KEY_A });
    const errors: string[] = [];
    for (const [r, k] of [
      [record, other],
      [{ ...record, keyId: "0000000000000000" }, both],
      [{ ...record, keyId: other.current!.id }, both],
    ] as const) {
      try { decryptRelease(out.blob, r, k); } catch (e) { expect(e).toBeInstanceOf(ReleaseCryptoError); errors.push((e as Error).message); }
    }
    expect(errors).toEqual(Array(3).fill("Model release unreadable"));
  });

  it("re-wraps a data key under another key without touching the file", () => {
    const keys = loadKeyring({ MODEL_RELEASE_KEY: KEY_B, MODEL_RELEASE_KEYS_PREVIOUS: KEY_A });
    const old = loadKeyring({ MODEL_RELEASE_KEY: KEY_A });
    const { out, record } = sealed(old);
    const next = rewrapDataKey(record, keys, keys.current!.id);
    expect(next.keyId).toBe(keys.current!.id);
    const moved = { ...record, ...next };
    expect(decryptRelease(out.blob, moved, loadKeyring({ MODEL_RELEASE_KEY: KEY_B })).equals(pdf)).toBe(true);
    expect(() => decryptRelease(out.blob, moved, old)).toThrow(ReleaseCryptoError);
    expect(() => rewrapDataKey(record, keys, "ffffffffffffffff")).toThrow(ReleaseCryptoError);
  });
});
