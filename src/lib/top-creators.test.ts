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
    // « [Bot] » is not part of the order: « [Bot] Zoé » after « Yann », « [Bot] Anouk » before « Bruno ».
    expect(byCreatorName({ displayName: "[Bot] Zoé", handle: "z" }, { displayName: "Yann", handle: "y" })).toBeGreaterThan(0);
    expect(byCreatorName({ displayName: "[Bot] Anouk", handle: "z" }, { displayName: "Bruno", handle: "a" })).toBeLessThan(0);
    // Code points, like Rust: U+1F600 (😀) after U+FF21 (Ａ), although its UTF-16 units come first.
    expect(byCreatorName({ displayName: "😀", handle: "a" }, { displayName: "\uFF21", handle: "a" })).toBeGreaterThan(0);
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

/** Every module a source loads: `from "x"`, `from 'x'`, `import "x"`, `import("x")`, `require("x")`. */
const importsOf = (src: string) => [
  ...[...src.matchAll(/\bfrom\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]),
  ...[...src.matchAll(/\bimport\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]),
  ...[...src.matchAll(/\b(?:import|require)\s*\(\s*([^)]*)\)/g)].map((m) => m[1].trim().replace(/^["'`]|["'`]$/g, "")),
];
/** Named bindings imported from `module` (`import { a, b as c } from "module"`). */
const namesFrom = (src: string, module: string) => [...src.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)]
  .filter((m) => m[2] === module).flatMap((m) => m[1].split(",").map((x) => x.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]).filter(Boolean));
/** The code without its string literals (the UI's French and English texts may name what never counts). */
const withoutStrings = (src: string) => src.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '""');

describe("top creators: never any spending data", () => {
  const FORBIDDEN = /purchase|opening|subscription|invoice|payment|amount|cents|price|shard|spend|budget|referral|streakreward/i;
  const SERVER: Record<string, string[]> = {
    "./top-creators.ts": [],
    "../server/top-creators.ts": ["zod", "@/lib/top-creators", "./db"],
    "../app/api/top-creators/route.ts": ["@/server/auth", "@/server/http", "@/server/top-creators"],
  };
  for (const [path, allowed] of Object.entries(SERVER)) {
    it(`${path} neither imports nor queries payments, openings, subscriptions, invoices or amounts`, () => {
      const src = code(path);
      expect(importsOf(src).filter((m) => !allowed.includes(m))).toEqual([]);
      expect(src).not.toMatch(FORBIDDEN);
    });
  }

  it("the screen only reads the ranking: its imports, its code and the one endpoint it calls", () => {
    const src = code("../components/top-creators.tsx");
    expect(importsOf(src).sort()).toEqual(["./collection", "./types", "@/i18n/config", "@/i18n/provider", "@/lib/top-creators", "react"]);
    expect(namesFrom(src, "./collection").sort()).toEqual(["Sheet", "useDesktop"]);
    expect(namesFrom(src, "./types")).toEqual(["api"]);
    expect(withoutStrings(src)).not.toMatch(FORBIDDEN);
    expect([...src.matchAll(/\/api\/[\w/-]*/g)].map((m) => m[0])).toEqual(["/api/top-creators"]);
  });

  it("the French and Spanish texts are data only", () => {
    for (const l of ["fr", "es"]) {
      const src = code(`../i18n/${l}/top-creators.ts`);
      expect(importsOf(src)).toEqual([]);
      expect(withoutStrings(src).replace(/\s+/g, " ")).toMatch(/^ const topCreators: Record<string, string> = \{ ("": "",? ?)+\}; export default topCreators; $/);
    }
  });

  it("the scan does catch a forbidden word or import, however it is written", () => {
    expect("prisma.purchase.findMany()").toMatch(FORBIDDEN);
    expect('FROM "Opening" o').toMatch(FORBIDDEN);
    expect('sum("amountCents")').toMatch(FORBIDDEN);
    expect(importsOf(`import x from './purchases'; const y = await import("./payments"); require('./invoices'); import "./side"; import(name)`))
      .toEqual(["./purchases", "./side", "./payments", "./invoices", "name"]);
    expect(namesFrom(`import { Sheet, buyCase as b, type X } from "./collection";`, "./collection")).toEqual(["Sheet", "buyCase", "X"]);
  });
});
