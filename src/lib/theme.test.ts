import { describe, expect, it } from "vitest";
import { hexToHsl, hslToHex, onAccent, PRESETS, randomPreset, themeBootScript } from "@/lib/theme";

describe("theme colours", () => {
  it("converts HSL to hex and back", () => {
    expect(hslToHex(0, 100, 50)).toBe("#ff0000");
    expect(hslToHex(240, 100, 50)).toBe("#0000ff");
    const [h, s, l] = hexToHsl(hslToHex(200, 82, 45));
    expect([h, s, l]).toEqual([200, 82, 45]);
  });
  it("keeps white text on dark accents and switches to dark text on light ones", () => {
    expect(onAccent("#4f46e5")).toBe("#ffffff");
    expect(onAccent("#00aff0")).toBe("#ffffff");
    expect(onAccent("#f28c0f")).toBe("#15181e");
  });
});

describe("first-visit combo", () => {
  it("is drawn from the presets marked random, in the boot script too", () => {
    const pool = PRESETS.filter((p) => p.random).map((p) => p.id);
    for (let i = 0; i < 200; i++) expect(pool).toContain(randomPreset().id);
    const script = themeBootScript();
    for (const p of PRESETS) expect(script.includes(`"${p.id}"`)).toBe(p.random);
  });
});
