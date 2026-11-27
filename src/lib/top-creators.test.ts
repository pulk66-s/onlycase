import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  byCreatorName, initialsOf, isNewCreator, lastRefreshAt, MIN_FANS, parisRefreshAt, rankCreators, type TopCandidate, type TopScore,
} from "./top-creators";

const NOW = new Date("2026-11-27T12:00:00Z");
const DAY = 86_400_000;
const creator = (id: string, displayName: string, daysAgo = 200, seriesCount = 1): TopCandidate =>
  ({ id, handle: id, displayName, createdAt: new Date(NOW.getTime() - daysAgo * DAY), seriesCount });
const scores = (entries: [string, number, number?][]) => new Map<string, TopScore>(entries.map(([id, value, fans]) => [id, { value, fans: fans ?? value }]));

describe("top creators: the ranking", () => {
  it("ranks by value, highest first, with ranks 1, 2, 3…", () => {
    const list = [creator("a", "Anouk"), creator("b", "Bruno"), creator("c", "Clara"), creator("d", "Dora")];
    const r = rankCreators("collected", list, scores([["a", 5], ["b", 12], ["c", 8], ["d", 3]]), NOW);
    expect(r.ranked.map((x) => [x.rank, x.handle, x.value])).toEqual([[1, "b", 12], [2, "c", 8], [3, "a", 5], [4, "d", 3]]);
    expect(r.lowData).toBe(false);
    expect(r.discover).toEqual([]);
  });

  it(`needs ${MIN_FANS} distinct fans: many completions by two fans are not enough`, () => {
    const list = [creator("a", "Anouk"), creator("b", "Bruno"), creator("c", "Clara"), creator("d", "Dora")];
    const r = rankCreators("collected", list, scores([["a", 40, 2], ["b", 3, 3], ["c", 4, 3], ["d", 5, 3]]), NOW);
    expect(r.ranked.map((x) => x.handle)).toEqual(["d", "c", "b"]);
  });

  it("breaks ties alphabetically: display name (accents and case ignored), then handle", () => {
    const list = [creator("zed", "Élodie"), creator("abe", "Bruno"), creator("emy", "elodie"), creator("bob", "Bruno")];
    const r = rankCreators("liked", list, scores([["zed", 4], ["abe", 4], ["emy", 4], ["bob", 4]]), NOW);
    expect(r.ranked.map((x) => x.handle)).toEqual(["abe", "bob", "emy", "zed"]);
    expect(byCreatorName({ displayName: "Émile", handle: "x" }, { displayName: "Fanny", handle: "a" })).toBeLessThan(0);
  });

  it("« Nouveaux talents »: only creators who joined less than 90 days ago", () => {
    const list = [creator("old", "Old", 90), creator("new", "New", 89), creator("fresh", "Fresh", 1), creator("mid", "Mid", 30)];
    const r = rankCreators("new", list, scores([["old", 50], ["new", 9], ["fresh", 4], ["mid", 3]]), NOW);
    expect(r.ranked.map((x) => x.handle)).toEqual(["new", "fresh", "mid"]);
    expect(r.ranked[0].joinedDaysAgo).toBe(89);
    expect(isNewCreator(new Date(NOW.getTime() - 90 * DAY + 1), NOW)).toBe(true);
    expect(isNewCreator(new Date(NOW.getTime() - 90 * DAY), NOW)).toBe(false);
  });

  it("with fewer than 3 ranked: low data, and the others in alphabetical order, without a rank", () => {
    const list = [creator("noah", "Noah Vidal", 200, 3), creator("maelle", "Maëlle Surf"), creator("hugo", "Hugo Lens", 200, 2), creator("jules", "Jules Monti", 12)];
    const r = rankCreators("collected", list, scores([["maelle", 9, 4], ["noah", 4, 3], ["hugo", 5, 2]]), NOW);
    expect(r.lowData).toBe(true);
    expect(r.ranked.map((x) => x.handle)).toEqual(["maelle", "noah"]);
    expect(r.discover).toEqual([
      { handle: "hugo", displayName: "Hugo Lens", initials: "HL", seriesCount: 2, isNew: false },
      { handle: "jules", displayName: "Jules Monti", initials: "JM", seriesCount: 1, isNew: true },
    ]);
    // « Nouveaux talents » only suggests new creators.
    expect(rankCreators("new", list, new Map(), NOW).discover.map((x) => x.handle)).toEqual(["jules"]);
  });

  it("initials: first letters of the first two words, without the [Bot] prefix; the handle otherwise", () => {
    expect(initialsOf("Maëlle Surf", "m")).toBe("MS");
    expect(initialsOf("Inès K.", "i")).toBe("IK");
    expect(initialsOf("[Bot] Gérard Mobilier", "g")).toBe("GM");
    expect(initialsOf("  élodie  ", "e")).toBe("É");
    expect(initialsOf("✨ ✨", "zoe_k")).toBe("ZO");
  });
});

describe("top creators: the daily refresh time", () => {
  it("is 6 h in Paris, winter (UTC+1) and summer (UTC+2) alike", () => {
    expect(lastRefreshAt(new Date("2026-11-27T12:00:00Z")).toISOString()).toBe("2026-11-27T05:00:00.000Z");
    expect(lastRefreshAt(new Date("2026-07-14T12:00:00Z")).toISOString()).toBe("2026-07-14T04:00:00.000Z");
    // Before 6 h, the latest refresh was yesterday's.
    expect(lastRefreshAt(new Date("2026-11-27T04:59:59Z")).toISOString()).toBe("2026-11-26T05:00:00.000Z");
    expect(lastRefreshAt(new Date("2026-11-27T05:00:00Z")).toISOString()).toBe("2026-11-27T05:00:00.000Z");
    // Clock changes: 29 March and 25 October 2026.
    expect(parisRefreshAt(Date.UTC(2026, 2, 29) / DAY).toISOString()).toBe("2026-03-29T04:00:00.000Z");
    expect(parisRefreshAt(Date.UTC(2026, 9, 25) / DAY).toISOString()).toBe("2026-10-25T05:00:00.000Z");
  });
});

/** Code only: comments and doc text may say what is excluded. */
const code = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

describe("top creators: never any spending data", () => {
  const FORBIDDEN = /purchase|opening|subscription|invoice|payment|amount|cents|price|shard|spend|budget|referral|streakreward|"Purchase"|"Opening"/i;
  for (const path of ["./top-creators.ts", "../server/top-creators.ts", "../app/api/top-creators/route.ts"]) {
    it(`${path} neither imports nor queries payments, openings, subscriptions, invoices or amounts`, () => {
      const src = code(path);
      const imports = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
      expect(imports.every((m) => ["zod", "@/lib/top-creators", "./db", "@/server/auth", "@/server/http", "@/server/top-creators"].includes(m))).toBe(true);
      expect(src).not.toMatch(FORBIDDEN);
    });
  }
  it("the scan does catch a forbidden word", () => {
    expect('prisma.purchase.findMany()').toMatch(FORBIDDEN);
    expect('FROM "Opening" o').toMatch(FORBIDDEN);
    expect('sum("amountCents")').toMatch(FORBIDDEN);
  });
});
