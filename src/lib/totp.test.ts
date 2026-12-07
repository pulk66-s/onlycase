import { describe, expect, it } from "vitest";
import { FLAGS } from "./flags";
import {
  base32Decode, base32Encode, hotp, isRecoveryCode, isTotpCode, matchStep, newRecoveryCode, newSecret, normalizeCode, otpauthUri, recoveryHash, timeStep, totp,
} from "./totp";

/** TOTP (RFC 6238) and HOTP (RFC 4226) against the RFCs' own test vectors; base32 against RFC 4648's. */
describe("totp", () => {
  it("is behind the twoFactor flag, off by default", () => {
    expect(FLAGS.twoFactor.default).toBe(false);
  });

  it("HOTP: the RFC 4226 appendix D values", () => {
    const secret = Buffer.from("12345678901234567890");
    const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    expect(expected.map((_, i) => hotp(secret, BigInt(i)))).toEqual(expected);
  });

  it("TOTP: the RFC 6238 appendix B values (SHA-1, SHA-256, SHA-512, 8 digits)", () => {
    const seeds = {
      sha1: Buffer.from("12345678901234567890"),
      sha256: Buffer.from("12345678901234567890123456789012"),
      sha512: Buffer.from("1234567890123456789012345678901234567890123456789012345678901234"),
    } as const;
    const table: [number, string, string, string][] = [
      [59, "94287082", "46119246", "90693936"],
      [1111111109, "07081804", "68084774", "25091201"],
      [1111111111, "14050471", "67062674", "99943326"],
      [1234567890, "89005924", "91819424", "93441116"],
      [2000000000, "69279037", "90698825", "38618901"],
      [20000000000, "65353130", "77737706", "47863826"],
    ];
    for (const [t, sha1, sha256, sha512] of table) {
      expect(totp(seeds.sha1, t * 1000, 8, "sha1")).toBe(sha1);
      expect(totp(seeds.sha256, t * 1000, 8, "sha256")).toBe(sha256);
      expect(totp(seeds.sha512, t * 1000, 8, "sha512")).toBe(sha512);
    }
    // What the apps show: the last 6 digits.
    expect(totp(seeds.sha1, 59_000)).toBe("287082");
    expect(timeStep(59_000)).toBe(BigInt(1));
  });

  it("base32: RFC 4648 vectors, round trip, case and spaces ignored", () => {
    const vectors: [string, string][] = [["", ""], ["f", "MY"], ["fo", "MZXQ"], ["foo", "MZXW6"], ["foob", "MZXW6YQ"], ["fooba", "MZXW6YTB"], ["foobar", "MZXW6YTBOI"]];
    for (const [plain, b32] of vectors) {
      expect(base32Encode(Buffer.from(plain))).toBe(b32);
      expect(base32Decode(b32)?.toString()).toBe(plain);
    }
    const secret = newSecret();
    expect(secret).toHaveLength(20);
    const text = base32Encode(secret);
    expect(text).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(text.toLowerCase().replace(/(.{4})/g, "$1 "))?.equals(secret)).toBe(true);
    expect(base32Decode("MZ1W")).toBeNull();
  });

  it("matchStep: the current step and its neighbours only", () => {
    const secret = Buffer.from("12345678901234567890");
    const now = 1_700_000_000_000;
    expect(matchStep(secret, totp(secret, now), now)).toBe(timeStep(now));
    expect(matchStep(secret, totp(secret, now - 30_000), now)).toBe(timeStep(now) - BigInt(1));
    expect(matchStep(secret, totp(secret, now + 30_000), now)).toBe(timeStep(now) + BigInt(1));
    expect(matchStep(secret, totp(secret, now - 60_000), now)).toBeNull();
    expect(matchStep(secret, totp(secret, now + 60_000), now)).toBeNull();
    expect(matchStep(secret, "12345", now)).toBeNull();
    expect(matchStep(secret, "abcdef", now)).toBeNull();
  });

  it("otpauth URI for the authenticator apps", () => {
    const secret = Buffer.from("12345678901234567890");
    expect(otpauthUri(secret, "jo+x@test.local")).toBe("otpauth://totp/OnlyCase:jo%2Bx%40test.local?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=OnlyCase&algorithm=SHA1&digits=6&period=30");
  });

  it("recovery codes: 10 unambiguous characters as xxxxx-xxxxx, normalized before hashing", () => {
    const codes = Array.from({ length: 200 }, newRecoveryCode);
    for (const c of codes) {
      expect(c).toMatch(/^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/);
      expect(isRecoveryCode(normalizeCode(c))).toBe(true);
    }
    expect(new Set(codes).size).toBe(200);
    expect(recoveryHash("ABCDE-fghjk")).toBe(recoveryHash(" abcde fghjk "));
    expect(recoveryHash("abcde-fghjk")).toMatch(/^[0-9a-f]{64}$/);
    expect(isTotpCode(normalizeCode("123 456"))).toBe(true);
    expect(isTotpCode("12345a")).toBe(false);
    expect(isRecoveryCode("abcde01234")).toBe(false);
  });
});
