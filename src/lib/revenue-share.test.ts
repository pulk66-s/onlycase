import { describe, expect, it } from "vitest";
import { creatorShareCents, creatorShareOfSales, pspFeeBps, pspFeeCents, pspFeeFixedCents, type ShareConfig } from "./revenue-share";

const FR: ShareConfig = { vatRateBps: 2000, pspFeeFixedCents: 0, pspFeeBps: 0 };
const sale = (amountCents: number, netCents: number | null = null) => ({ amountCents, netCents });

describe("creatorShareCents: excluding VAT and PSP fees, rounded down", () => {
  it("×1 at 2,99 € and 80 %: 1,99 € (was 2,39 € on the price incl. VAT)", () => {
    expect(creatorShareCents(sale(299), 8000, FR)).toBe(199); // net 2,49 € × 80 % = 1,992 €
    expect(Math.floor((299 * 8000) / 10_000)).toBe(239); // before
  });

  it("×10 bundle at 26,90 € and 80 %: 17,93 € (was 21,52 €)", () => {
    expect(creatorShareCents(sale(2690), 8000, FR)).toBe(1793); // net 22,42 € × 80 % = 17,936 €
  });

  it("4,99 € at a non-default 70 %: 2,91 € (was 3,49 €)", () => {
    expect(creatorShareCents(sale(499), 7000, FR)).toBe(291); // net 4,16 € × 70 % = 2,912 €
  });

  it("takes the VAT actually invoiced when the purchase has an invoice", () => {
    expect(creatorShareCents(sale(299, 283), 8000, FR)).toBe(226); // invoiced at 5,5 %: net 2,83 €
    expect(creatorShareCents(sale(299), 8000, { ...FR, vatRateBps: 550 })).toBe(226); // no invoice: current rate
  });

  it("takes the PSP fee off when one is configured", () => {
    const fee = { ...FR, pspFeeFixedCents: 25, pspFeeBps: 140 }; // 0,25 € + 1,4 %
    expect(pspFeeCents(299, fee)).toBe(29); // 25 + round(4,186)
    expect(creatorShareCents(sale(299), 8000, fee)).toBe(176); // (249 − 29) × 80 % = 176
    expect(creatorShareCents(sale(2690), 8000, fee)).toBe(1743); // (2242 − 25 − 38) × 80 % = 1743,2
  });

  it("is never negative, and nothing on a free or zero amount", () => {
    expect(creatorShareCents(sale(10), 8000, { ...FR, pspFeeFixedCents: 100 })).toBe(0);
    expect(creatorShareCents(sale(0), 8000, FR)).toBe(0);
    expect(pspFeeCents(0, { ...FR, pspFeeFixedCents: 25 })).toBe(0);
  });

  it("sums per-purchase shares (the dashboard total: 2 × 2,99 € + 1 × 26,90 € = 21,91 €, was 26,30 €)", () => {
    expect(creatorShareOfSales([{ ...sale(299, 249), count: BigInt(2) }, { ...sale(2690, 2242), count: 1 }], 8000, FR)).toBe(2191);
    expect(Math.floor(((2 * 299 + 2690) * 8000) / 10_000)).toBe(2630); // before
  });
});

describe("PSP fee variables", () => {
  it("read integers in range, 0 otherwise", () => {
    expect([undefined, "", "25", " 25 ", "1000", "1001", "-1", "2.5", "abc"].map((v) => pspFeeFixedCents(v))).toEqual([0, 0, 25, 25, 1000, 0, 0, 0, 0]);
    expect([undefined, "140", "2000", "2001"].map((v) => pspFeeBps(v))).toEqual([0, 140, 2000, 0]);
  });
});
