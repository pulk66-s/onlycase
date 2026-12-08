import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GOLDEN_PATH, goldenText } from "../../../rust/tools/combat-golden";

describe("combat: the Rust reference vectors stay in step with this engine", () => {
  it("rust/crates/engagement/tests/combat_golden.json is exactly what the TypeScript engine computes today", () => {
    // Stale? Run `npx tsx rust/tools/combat-golden.ts` and commit the file (the Rust tests then check the Rust engine against it).
    expect(readFileSync(GOLDEN_PATH, "utf8")).toBe(goldenText());
  });

  it("covers games won and lost before the cap, and games decided at the 12-turn cap, a draw among them", () => {
    const games = JSON.parse(goldenText()).games as { moves: unknown[]; outcome: string }[];
    const capped = games.filter((g) => g.moves.length === 24);
    expect(new Set(capped.map((g) => g.outcome))).toEqual(new Set(["won", "lost", "draw"]));
    expect(games.some((g) => g.moves.length < 24 && g.outcome === "won")).toBe(true);
  });
});
