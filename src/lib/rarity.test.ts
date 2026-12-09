import { describe, expect, it } from "vitest";
import { DEFAULT_TIERS, MAX_TIER_LABEL, tiersSchema } from "./rarity";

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
