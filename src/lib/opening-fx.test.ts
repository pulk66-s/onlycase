import { describe, expect, it } from "vitest";
import { customizedSteps, emptyOpeningFx, FX_STEPS, FX_THEMES, isDefaultFx, openingFxSchema, readOpeningFx } from "./opening-fx";

describe("opening effects config", () => {
  it("fills every step with platform defaults", () => {
    const fx = emptyOpeningFx();
    expect(Object.keys(fx.steps).sort()).toEqual([...FX_STEPS].sort());
    expect(fx.steps.open.visual.mode).toBe("default");
    expect(isDefaultFx(fx)).toBe(true);
    expect(customizedSteps(fx)).toBe(0);
  });

  it("builds every ready-made theme as a valid config", () => {
    for (const th of FX_THEMES) {
      const fx = th.build();
      expect(openingFxSchema.safeParse(fx).success).toBe(true);
      expect(customizedSteps(fx)).toBeGreaterThan(0);
    }
  });

  it("rejects out-of-range values and readable text in emoji particles", () => {
    const layer = (p: object) => ({ steps: { open: { visual: { mode: "add", layers: [{ kind: "burst", ...p }] } } } });
    expect(openingFxSchema.safeParse(layer({ count: 5000 })).success).toBe(false);
    expect(openingFxSchema.safeParse(layer({ shape: "emoji", emoji: "buy now" })).success).toBe(false);
    expect(openingFxSchema.safeParse(layer({ shape: "emoji", emoji: "🔥" })).success).toBe(true);
    expect(openingFxSchema.safeParse(layer({ shape: "emoji", emoji: "👩🏽‍🚀" })).success).toBe(true);
    expect(openingFxSchema.safeParse({ steps: { open: { visual: { layers: Array(5).fill({ kind: "ring" }) } } } }).success).toBe(false);
  });

  it("never lets a broken stored value break an opening", () => {
    expect(readOpeningFx(null)).toBeNull();
    expect(readOpeningFx({ tempo: "fast" })).toBeNull();
    expect(readOpeningFx({ steps: { reveal: { minLevel: 3 } } })?.steps.reveal.minLevel).toBe(3);
  });
});
