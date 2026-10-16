import { describe, expect, it } from "vitest";
import { FLAG_KEYS } from "./flags";
import { currentPeriod, levelOf, LEVELS, parisDayStart, parseQuestSource, QUEST_CATALOG, questsFor, questSourceId, weekStart } from "./quests";
import { streakDay } from "./streak";

const allOn = () => true;

describe("quest periods", () => {
  it("starts the week on Monday (Paris)", () => {
    const thursday = streakDay(new Date("2026-10-15T12:00:00Z"));
    const monday = streakDay(new Date("2026-10-12T12:00:00Z"));
    expect(weekStart(thursday)).toBe(monday);
    expect(weekStart(monday)).toBe(monday);
    expect(weekStart(monday + 6)).toBe(monday);
    expect(weekStart(monday + 7)).toBe(monday + 7);
  });

  it("flips at midnight in Paris, summer and winter time", () => {
    expect(parisDayStart(streakDay(new Date("2026-07-01T12:00:00Z"))).toISOString()).toBe("2026-06-30T22:00:00.000Z");
    expect(parisDayStart(streakDay(new Date("2026-12-01T12:00:00Z"))).toISOString()).toBe("2026-11-30T23:00:00.000Z");
    // The clocks go back on 2026-10-25: that day starts in summer time, the next one in winter time.
    expect(parisDayStart(streakDay(new Date("2026-10-25T12:00:00Z"))).toISOString()).toBe("2026-10-24T22:00:00.000Z");
    expect(parisDayStart(streakDay(new Date("2026-10-26T12:00:00Z"))).toISOString()).toBe("2026-10-25T23:00:00.000Z");
  });

  it("ends a day at the next Paris midnight and a week on Sunday night", () => {
    const at = new Date("2026-10-15T21:30:00Z"); // Thursday 23:30 in Paris
    expect(currentPeriod("daily", at).endsAt.toISOString()).toBe("2026-10-15T22:00:00.000Z");
    expect(currentPeriod("weekly", at).endsAt.toISOString()).toBe("2026-10-18T22:00:00.000Z");
    expect(currentPeriod("daily", new Date("2026-10-15T22:30:00Z")).key).not.toBe(currentPeriod("daily", at).key);
    expect(currentPeriod("weekly", new Date("2026-10-18T21:59:00Z")).key).toBe(currentPeriod("weekly", at).key);
  });
});

describe("quest draw", () => {
  it("gives everyone the same quests for a period, a fixed one first and the sweep bonus last", () => {
    for (let day = 20_000; day < 20_060; day++) {
      for (const period of ["daily", "weekly"] as const) {
        const quests = questsFor({ period, firstDay: day }, allOn);
        expect(questsFor({ period, firstDay: day }, allOn)).toEqual(quests);
        expect(quests).toHaveLength(5);
        expect(quests[0].key).toBe(period === "daily" ? "visit" : "regular");
        expect(quests.at(-1)).toMatchObject({ key: "sweep", target: 4 });
        const metrics = quests.map((q) => q.metric);
        expect(new Set(metrics).size).toBe(metrics.length);
      }
    }
  });

  it("rotates: the daily quests change from day to day", () => {
    const keys = new Set(Array.from({ length: 14 }, (_, i) => questsFor({ period: "daily", firstDay: 20_000 + i }, allOn).map((q) => q.key).join()));
    expect(keys.size).toBeGreaterThan(5);
  });

  it("only offers quests whose feature is on", () => {
    const only = (...on: string[]) => (f: string) => on.includes(f);
    expect(questsFor({ period: "daily", firstDay: 20_000 }, only()).map((q) => q.key)).toEqual(["visit", "sweep"]);
    expect(questsFor({ period: "weekly", firstDay: 20_000 }, only("feedback")).map((q) => q.key)).toEqual(["regular", "feedback1", "sweep"]);
    const quests = questsFor({ period: "daily", firstDay: 20_000 }, (f) => f !== "trading");
    expect(quests.some((q) => q.flag === "trading")).toBe(false);
    for (const q of quests) expect(!q.flag || FLAG_KEYS.includes(q.flag)).toBe(true);
  });

  it("names a claim by member, period and quest", () => {
    const id = questSourceId("cuid123", currentPeriod("weekly", new Date("2026-10-15T12:00:00Z")).key, "open50");
    expect(parseQuestSource(id)).toEqual({ period: "weekly", day: streakDay(new Date("2026-10-12T12:00:00Z")), key: "open50" });
    expect(parseQuestSource("feedback-id")).toBeNull();
  });
});

describe("quest translations", () => {
  it("translates every quest title and level, with the same {placeholders}", async () => {
    const { fr } = await import("@/i18n/fr");
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const en of [...QUEST_CATALOG.map((q) => q.title), ...LEVELS.map((l) => l.title)]) {
      expect(fr[en], en).toBeDefined();
      expect({ en, vars: names(fr[en]) }).toEqual({ en, vars: names(en) });
    }
  });
});

describe("levels", () => {
  it("climbs with the beta score", () => {
    expect(levelOf(0)).toMatchObject({ level: 1, title: "Newcomer", from: 0, to: 20, progress: 0 });
    expect(levelOf(19).level).toBe(1);
    expect(levelOf(20)).toMatchObject({ level: 2, title: "Explorer", progress: 0 });
    expect(levelOf(35).progress).toBeCloseTo(0.5);
    expect(levelOf(1530)).toMatchObject({ level: 12, title: "Mythic", to: 1880 });
    expect(levelOf(5000).title).toBe("Mythic");
  });

  it("asks a bit more for each level", () => {
    const steps = LEVELS.slice(1).map((l, i) => l.from - LEVELS[i].from);
    for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeGreaterThanOrEqual(steps[i - 1]);
  });
});
