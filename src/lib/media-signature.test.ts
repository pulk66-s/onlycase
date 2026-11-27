import * as crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { deriveMediaKey, MEDIA_URL_BUCKET_S, mediaSignature, mediaUrlExpiry, signedMaxAge, verifyMediaSignature } from "./media-signature";

vi.mock("node:crypto", async (original) => {
  const real = await original<typeof import("node:crypto")>();
  return { ...real, timingSafeEqual: vi.fn(real.timingSafeEqual) };
});

const MASTER = "0".repeat(64);
const key = deriveMediaKey(MASTER);
// 2026-11-27 10:15:00 UTC.
const NOW = Date.UTC(2026, 10, 27, 10, 15);
const H = 3600;

describe("media URL signatures", () => {
  it("derives a dedicated key: never the master secret itself, and the same in Rust (fixed vector)", () => {
    expect(key.equals(Buffer.from(MASTER, "hex"))).toBe(false);
    expect(key.toString("hex")).toBe(crypto.createHmac("sha256", MASTER).update("onlycase-media-url-v1").digest("hex"));
    // Shared with rust/crates/platform/src/media_url.rs (`same_signature_as_node`).
    expect(mediaSignature(key, "photo", "ph1", "full", "u1", 1_800_000_000)).toBe("HVfGuvy-JHXtFXg4aUIwum6bX0Khw5ROb3GY8BPVqlk");
  });

  it("rounds the expiry up to hour buckets: 1 to 2 hours of validity, the same URL all hour long", () => {
    const start = Math.floor(NOW / 1000 / H) * H; // 10:00
    expect(mediaUrlExpiry(NOW)).toBe(start + 2 * H); // 12:00
    expect(mediaUrlExpiry(start * 1000)).toBe(start + 2 * H);
    expect(mediaUrlExpiry((start + H) * 1000 - 1)).toBe(start + 2 * H);
    expect(mediaUrlExpiry((start + H) * 1000)).toBe(start + 3 * H);
    for (const t of [start * 1000, NOW, (start + H) * 1000 - 1]) {
      const left = mediaUrlExpiry(t) - Math.floor(t / 1000);
      expect(left).toBeGreaterThanOrEqual(MEDIA_URL_BUCKET_S);
      expect(left).toBeLessThanOrEqual(2 * MEDIA_URL_BUCKET_S);
    }
  });

  it("verifies its own signature only for the same media, size, member and expiry", () => {
    const exp = mediaUrlExpiry(NOW);
    const sig = mediaSignature(key, "photo", "ph1", "full", "u1", exp);
    const ok = (id: string, size: "full" | "thumb", userId: string, e: string | null, s: string | null, now = NOW) =>
      verifyMediaSignature(key, "photo", id, size, userId, e, s, now);
    expect(ok("ph1", "full", "u1", String(exp), sig)).toBe(true);
    expect(ok("ph2", "full", "u1", String(exp), sig)).toBe(false);
    expect(ok("ph1", "thumb", "u1", String(exp), sig)).toBe(false);
    expect(ok("ph1", "full", "u2", String(exp), sig)).toBe(false);
    expect(ok("ph1", "full", "u1", String(exp + H), sig)).toBe(false);
    expect(ok("ph1", "full", "u1", String(exp), `${sig.slice(0, -1)}x`)).toBe(false);
    expect(ok("ph1", "full", "u1", String(exp), sig.slice(1))).toBe(false);
    expect(ok("ph1", "full", "u1", null, sig)).toBe(false);
    expect(ok("ph1", "full", "u1", String(exp), null)).toBe(false);
    expect(ok("ph1", "full", "u1", `${exp}.0`, sig)).toBe(false);
    // Only the canonical decimal form: no leading zero, no sign.
    expect(ok("ph1", "full", "u1", `0${exp}`, sig)).toBe(false);
    expect(ok("ph1", "full", "u1", `+${exp}`, sig)).toBe(false);
    // Another key (another master secret) never verifies.
    expect(verifyMediaSignature(deriveMediaKey("1".repeat(64)), "photo", "ph1", "full", "u1", String(exp), sig, NOW)).toBe(false);
  });

  it("refuses an expired URL, and an expiry further than any URL handed out", () => {
    const exp = mediaUrlExpiry(NOW);
    const sig = mediaSignature(key, "photo", "ph1", "full", "u1", exp);
    expect(verifyMediaSignature(key, "photo", "ph1", "full", "u1", String(exp), sig, exp * 1000 - 1)).toBe(true);
    expect(verifyMediaSignature(key, "photo", "ph1", "full", "u1", String(exp), sig, exp * 1000)).toBe(false);
    const far = exp + 2 * H;
    expect(verifyMediaSignature(key, "photo", "ph1", "full", "u1", String(far), mediaSignature(key, "photo", "ph1", "full", "u1", far), NOW)).toBe(false);
  });

  it("compares signatures of the right length in constant time", () => {
    const spy = vi.mocked(crypto.timingSafeEqual);
    spy.mockClear();
    const exp = mediaUrlExpiry(NOW);
    const sig = mediaSignature(key, "photo", "ph1", "full", "u1", exp);
    verifyMediaSignature(key, "photo", "ph1", "full", "u1", String(exp), sig, NOW);
    verifyMediaSignature(key, "photo", "ph1", "full", "u1", String(exp), `${sig.slice(0, -1)}x`, NOW);
    expect(spy).toHaveBeenCalledTimes(2);
    // A signature of another length is refused before any comparison (timingSafeEqual would throw).
    verifyMediaSignature(key, "photo", "ph1", "full", "u1", String(exp), "short", NOW);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("caches a signed answer for what is left of its validity, an hour at most", () => {
    const exp = mediaUrlExpiry(NOW);
    expect(signedMaxAge(exp, NOW)).toBe(H);
    expect(signedMaxAge(exp, (exp - 600) * 1000)).toBe(600);
    expect(signedMaxAge(exp, exp * 1000 + 5000)).toBe(0);
  });
});
