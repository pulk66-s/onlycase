import { describe, expect, it } from "vitest";
import { decodeReleaseKey, decryptRelease, encryptRelease, keyIdOf, loadKeyring, parseReleaseKey, ReleaseCryptoError, rewrapDataKey, WRAPPED_KEY_BYTES } from "./release-crypto";

/** 32 consecutive byte values from `from`: a well-formed, non-weak test key. */
const range = (from: number) => Buffer.from(Array.from({ length: 32 }, (_, i) => from + i));
const KEY_A = range(0).toString("hex");
const KEY_B = range(32).toString("base64");
const binding = { releaseId: "rel-1", seriesId: "series-1", personId: "person-1" };
const pdf = Buffer.from("%PDF-1.7 a signed release, not a real one");

/** Key of the vectors shared with the Rust twin (rust/crates/catalog/tests/model_releases.rs). */
const KEY_FIXTURE = range(64).toString("hex");
const FIXTURE_BINDING = { releaseId: "rel-fixture", seriesId: "series-fixture", personId: "person-fixture" };
/** Made once by this implementation; the Rust twin decrypts the same bytes. */
const FIXTURE = {
  keyId: "35bb240c9f6c20c0",
  wrappedKey: "37deb4d9bd1308ffdd7699ac055bf3fc49a92e0e91663ba813ef39548f22a0b635b124f64ca7e1ae72010159a084b2ec309c743ab5379be3416eec2a",
  blob: "4f435231e75a22d3bd8730c4e1b9ad4c2d98578fd2f22c38ebdbe3afc58ed6321aecc10b8c92d0267e018f95c65922ee99920674c7a2fca0",
  plain: "%PDF-1.4 fixture release",
};
/** Made by the Rust twin (`print_the_rust_vector`); decrypted here. */
const RUST_VECTOR = {
  keyId: "35bb240c9f6c20c0",
  wrappedKey: "c95e0898f920894776f0d154a2d74de4bd0bdab027ac71e62621390af7fe74adc4be42463d9f8da5648b6df3275991d8d31ef1d490d1c9b7704f01f9",
  blob: "4f435231b02cf3a494fff608135b410b018ccc804bc37ef866ddc01d4603989d72137cef74b66b171a1ba335725840ab113a3e6301425f9fc02d4e16d06b",
  plain: "%PDF-1.4 made by the Rust twin",
};

function sealed(keys = loadKeyring({ MODEL_RELEASE_KEY: KEY_A })) {
  const out = encryptRelease(pdf, binding, keys);
  return { keys, out, record: { ...binding, keyId: out.keyId, wrappedKey: out.wrappedKey } };
}
const flip = (b: Buffer, i: number) => { const c = Buffer.from(b); c[i] ^= 0x01; return c; };

describe("model release keys", () => {
  it("accept 32 bytes as hex or base64 (padded, unpadded, url-safe), nothing else", () => {
    expect(parseReleaseKey(KEY_A)?.equals(range(0))).toBe(true);
    expect(parseReleaseKey(KEY_B)?.equals(range(32))).toBe(true);
    expect(parseReleaseKey(KEY_B.replace(/=$/, ""))?.length).toBe(32);
    const urlSafe = range(224).toString("base64url");
    expect(urlSafe).toMatch(/[-_]/);
    expect(parseReleaseKey(urlSafe)?.equals(range(224))).toBe(true);
    for (const bad of ["", "11".repeat(31), "11".repeat(33), "zz".repeat(32), Buffer.alloc(31).toString("base64"), Buffer.alloc(33).toString("base64"), "not a key"]) {
      expect(parseReleaseKey(bad)).toBeNull();
    }
  });

  it("refuse weak keys: well formed but too few distinct bytes", () => {
    const few = Buffer.from(Array.from({ length: 32 }, (_, i) => i % 15));
    for (const weak of ["11".repeat(32), "00".repeat(32), few.toString("hex")]) {
      expect(decodeReleaseKey(weak)).not.toBeNull();
      expect(parseReleaseKey(weak)).toBeNull();
    }
    expect(parseReleaseKey(Buffer.from(Array.from({ length: 32 }, (_, i) => i % 16)).toString("hex"))).not.toBeNull();
    expect(loadKeyring({ MODEL_RELEASE_KEY: "a1".repeat(32) })).toMatchObject({ current: null, problem: expect.stringContaining("MODEL_RELEASE_KEY is too weak") });
  });

  it("are named by a fingerprint, never by the key itself", () => {
    const keys = loadKeyring({ MODEL_RELEASE_KEY: KEY_FIXTURE });
    expect(keys.current?.id).toBe(keyIdOf(range(64)));
    expect(keys.current?.id).toMatch(/^[0-9a-f]{16}$/);
    expect(KEY_FIXTURE).not.toContain(keys.current!.id);
    expect(keys.current?.id).toBe(FIXTURE.keyId);
  });

  it("missing or malformed: no current key and a reason that never quotes the value (no throw)", () => {
    expect(loadKeyring({})).toMatchObject({ current: null, problem: "MODEL_RELEASE_KEY is not set" });
    expect(loadKeyring({ MODEL_RELEASE_KEY: "   " }).current).toBeNull();
    const bad = loadKeyring({ MODEL_RELEASE_KEY: "secret-but-too-short" });
    expect(bad.current).toBeNull();
    expect(bad.problem).toContain("MODEL_RELEASE_KEY must be 32 bytes");
    expect(bad.problem).not.toContain("secret-but-too-short");
    // One bad previous entry is skipped (its position kept): the current key and the other previous keys still work.
    const badPrev = loadKeyring({ MODEL_RELEASE_KEY: KEY_A, MODEL_RELEASE_KEYS_PREVIOUS: `${KEY_B}, oops, ${"00".repeat(32)}` });
    expect(badPrev).toMatchObject({ problem: null, skipped: [2, 3] });
    expect(badPrev.current?.id).toBe(keyIdOf(range(0)));
    expect([...badPrev.keys.keys()].sort()).toEqual([keyIdOf(range(0)), keyIdOf(range(32))].sort());
    const both = loadKeyring({ MODEL_RELEASE_KEY: KEY_A, MODEL_RELEASE_KEYS_PREVIOUS: KEY_B });
    expect([...both.keys.keys()].sort()).toEqual([keyIdOf(range(0)), keyIdOf(range(32))].sort());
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

  it("decrypts the fixed vectors, its own and the one the Rust twin encrypted", () => {
    const keys = loadKeyring({ MODEL_RELEASE_KEY: KEY_FIXTURE });
    for (const v of [FIXTURE, RUST_VECTOR]) {
      const record = { ...FIXTURE_BINDING, keyId: v.keyId, wrappedKey: Buffer.from(v.wrappedKey, "hex") };
      expect(decryptRelease(Buffer.from(v.blob, "hex"), record, keys).toString()).toBe(v.plain);
    }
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
