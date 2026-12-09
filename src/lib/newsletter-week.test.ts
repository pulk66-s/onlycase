import { describe, expect, it } from "vitest";
import { isoWeek, notifyAt, parisMidnight, periodOfWeek, previousWeek, weekContaining } from "./newsletter-week";

describe("newsletter weeks (Paris time)", () => {
  it("run from Monday 00:00 to the next Monday 00:00 in Paris, winter and summer", () => {
    const winter = weekContaining(new Date("2026-12-09T13:00:00Z"));
    expect(winter).toEqual({ week: "2026-W50", start: new Date("2026-12-06T23:00:00Z"), end: new Date("2026-12-13T23:00:00Z") });
    const summer = weekContaining(new Date("2026-07-15T12:00:00Z"));
    expect([summer.week, summer.start.toISOString(), summer.end.toISOString()]).toEqual(["2026-W29", "2026-07-12T22:00:00.000Z", "2026-07-19T22:00:00.000Z"]);
  });

  it("switch at midnight Paris, not UTC", () => {
    // Sunday 23:30 in Paris (22:30 UTC) is still the old week; 00:30 on Monday (23:30 UTC on Sunday) is the new one.
    expect(weekContaining(new Date("2026-12-13T22:30:00Z")).week).toBe("2026-W50");
    expect(weekContaining(new Date("2026-12-13T23:30:00Z")).week).toBe("2026-W51");
  });

  it("span the clock changes (a week of 167 or 169 hours)", () => {
    const spring = weekContaining(new Date("2026-03-25T12:00:00Z"));
    expect((+spring.end - +spring.start) / 3_600_000).toBe(167);
    const autumn = weekContaining(new Date("2026-10-21T12:00:00Z"));
    expect((+autumn.end - +autumn.start) / 3_600_000).toBe(169);
  });

  it("are named by their ISO week, across new year", () => {
    expect(isoWeek(2026, 12, 31)).toBe("2026-W53");
    expect(isoWeek(2027, 1, 3)).toBe("2026-W53");
    expect(isoWeek(2027, 1, 4)).toBe("2027-W01");
    expect(isoWeek(2025, 12, 29)).toBe("2026-W01");
  });

  it("give the last full week from any moment of the next one, and the Monday 10:00 notification", () => {
    const monday = new Date("2026-12-14T08:00:00Z");
    const last = previousWeek(monday);
    expect(last.week).toBe("2026-W50");
    expect(previousWeek(new Date("2026-12-20T20:00:00Z")).week).toBe("2026-W50");
    expect(notifyAt(last)).toEqual(new Date("2026-12-14T09:00:00Z"));
  });

  it("read a week name back, and refuse an impossible one", () => {
    for (const at of ["2026-12-09T13:00:00Z", "2027-01-02T12:00:00Z", "2026-03-30T00:00:00Z"]) {
      const p = weekContaining(new Date(at));
      expect(periodOfWeek(p.week)).toEqual(p);
    }
    expect(periodOfWeek("2025-W53")).toBeNull();
    expect(periodOfWeek("2026-W54")).toBeNull();
    expect(periodOfWeek("nope")).toBeNull();
    expect(parisMidnight(2026, 1, 1)).toEqual(new Date("2025-12-31T23:00:00Z"));
  });
});
