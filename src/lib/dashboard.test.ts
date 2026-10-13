import { describe, expect, it } from "vitest";
import { fillDays, trend } from "./dashboard";

describe("fillDays", () => {
  it("returns one point per day, zero-filled, oldest first", () => {
    const now = new Date("2026-10-13T15:00:00Z");
    const out = fillDays([{ day: new Date("2026-10-12T00:00:00Z"), value: 5 }], 3, now);
    expect(out).toEqual([{ day: "2026-10-11", value: 0 }, { day: "2026-10-12", value: 5 }, { day: "2026-10-13", value: 0 }]);
  });
});

describe("trend", () => {
  it("compares with the previous period", () => {
    expect(trend(150, 100)).toBe(0.5);
    expect(trend(50, 100)).toBe(-0.5);
    expect(trend(10, 0)).toBeNull();
  });
});
