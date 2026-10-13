import { describe, expect, it } from "vitest";
import { DEFAULT_VAT_RATE_BPS, splitVat, vatRateBps } from "./vat";

describe("splitVat", () => {
  it("splits a 20 % price", () => {
    expect(splitVat(1200, 2000)).toEqual({ netCents: 1000, vatCents: 200 });
    expect(splitVat(499, 2000)).toEqual({ netCents: 416, vatCents: 83 });
  });
  it("always adds back to the total", () => {
    for (let c = 1; c < 5000; c += 7) {
      const { netCents, vatCents } = splitVat(c, 2000);
      expect(netCents + vatCents).toBe(c);
    }
  });
  it("handles a zero rate", () => {
    expect(splitVat(500, 0)).toEqual({ netCents: 500, vatCents: 0 });
  });
});

describe("vatRateBps", () => {
  it("reads the env, falling back to 20 %", () => {
    expect(vatRateBps("550")).toBe(550);
    expect(vatRateBps(undefined)).toBe(DEFAULT_VAT_RATE_BPS);
    expect(vatRateBps("abc")).toBe(DEFAULT_VAT_RATE_BPS);
    expect(vatRateBps("9999")).toBe(DEFAULT_VAT_RATE_BPS);
  });
});
