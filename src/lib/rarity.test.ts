import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TIERS, MAX_TIER_LABEL, tiersOrNull, tiersSchema } from "./rarity";

const withLabel = (label: string) => DEFAULT_TIERS.map((t, i) => (i === 0 ? { ...t, label } : t));

describe("tiersSchema", () => {
  it(`accepts a rarity name of ${MAX_TIER_LABEL} characters and refuses one more`, () => {
    expect(MAX_TIER_LABEL).toBe(100);
    expect(tiersSchema.safeParse(withLabel("a".repeat(MAX_TIER_LABEL))).success).toBe(true);
    expect(tiersSchema.safeParse(withLabel("a".repeat(MAX_TIER_LABEL + 1))).success).toBe(false);
  });

  it("counts the name without its surrounding spaces and refuses an empty one", () => {
    expect(tiersSchema.safeParse(withLabel(`  ${"a".repeat(MAX_TIER_LABEL)}  `)).success).toBe(true);
    expect(tiersSchema.safeParse(withLabel("   ")).success).toBe(false);
  });
});

describe("tiersOrNull", () => {
  it("returns valid rarities as parsed, logging nothing", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(tiersOrNull(DEFAULT_TIERS, "collection ok")).toEqual(DEFAULT_TIERS);
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });
  it("returns null for invalid rarities and logs a [bad-rarities] line naming the collection", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = DEFAULT_TIERS.map((t, i) => (i === 0 ? { ...t, label: "x".repeat(MAX_TIER_LABEL + 1) } : t));
    expect(tiersOrNull(bad, "collection pistes")).toBeNull();
    expect(tiersOrNull("not json tiers", "collection junk")).toBeNull();
    expect(err).toHaveBeenCalledTimes(2);
    expect(String(err.mock.calls[0][0])).toMatch(/^\[bad-rarities\] collection pistes: 0\.label /);
    err.mockRestore();
  });
});
