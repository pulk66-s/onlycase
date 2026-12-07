/**
 * Reference vectors for the Rust card-combat engine (rust/crates/engagement/src/combat/engine.rs), computed by the
 * TypeScript engine itself. Run from the repository root: `npx tsx rust/tools/combat-golden.ts`. It rewrites
 * rust/crates/engagement/tests/combat_golden.json. `src/lib/combat/golden.test.ts` recomputes it in memory and fails when
 * the committed file is stale.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cardStats, combatSeed, hashCombatSeed, newGame, playTurn, progressAfter, tieBreak, TRAINERS, NEW_PROGRESS, type Game, type Stats,
} from "../../src/lib/combat/engine";

export const GOLDEN_PATH = fileURLToPath(new URL("../crates/engagement/tests/combat_golden.json", import.meta.url));

/** The reference vectors, as written to combat_golden.json. */
export function combatGolden() {
const out: Record<string, unknown> = {};

out.cardStats = ["golden-hour", "cm4x2k9l00001abcd", "s1", "série-été", ""].flatMap((series) =>
  [0, 1, 2, 7, 42, 99, 250].map((n) => ({ series, number: n, ...cardStats(series, n) })));

out.seeds = [["0".repeat(64), "game-1"], ["0".repeat(64), "c0ffee"], ["ab".repeat(32), "8f14e45f-ceea-4e7a-9d1c-1a2b3c4d5e6f"]].map(([key, id]) => {
  const seed = combatSeed(key, id);
  return { key, gameId: id, seed, hash: hashCombatSeed(seed) };
});

out.ties = [["a".repeat(64), 0, 2], ["a".repeat(64), 5, 3], ["1".repeat(64), 11, 4], ["f0".repeat(32), 23, 7], ["f0".repeat(32), 1, 1]].map(([seed, ply, n]) =>
  ({ seed, ply, n, pick: tieBreak(seed as string, ply as number, n as number) }));

/** The member strikes, every turn, with the card in play picked by `pick` on the first trainer card in play. */
function autoplay(player: Stats[], trainer: Stats[], seed: string, pick: (g: Game) => number): Game {
  let g = newGame(player, trainer);
  while (!g.outcome) g = playTurn(g, { attacker: pick(g), target: g.hp[1].findIndex((h) => h > 0) }, seed);
  return g;
}
const strongest = (player: Stats[]) => (g: Game) => g.hp[0].map((h, i) => [h, i]).filter(([h]) => h > 0).sort((x, y) => player[y[1]].atk - player[x[1]].atk)[0][1];
const first = (g: Game) => g.hp[0].findIndex((h) => h > 0);
const decks: Stats[][] = [
  [{ atk: 6, hp: 8 }, { atk: 4, hp: 12 }, { atk: 2, hp: 16 }, { atk: 5, hp: 10 }, { atk: 3, hp: 14 }],
  [{ atk: 6, hp: 8 }, { atk: 5, hp: 10 }, { atk: 4, hp: 12 }, { atk: 3, hp: 14 }, { atk: 2, hp: 16 }],
  [{ atk: 4, hp: 12 }, { atk: 4, hp: 12 }, { atk: 4, hp: 12 }, { atk: 4, hp: 12 }, { atk: 4, hp: 12 }],
];
out.games = [];
for (const [di, player] of decks.entries()) {
  for (const t of TRAINERS) {
    for (const seed of ["a".repeat(64), "3".repeat(64)]) {
      for (const [mode, pick] of [["strongest", strongest(player)], ["first", first]] as const) {
        const g = autoplay(player, t.deck.map((c) => ({ ...c })), seed, pick);
        (out.games as unknown[]).push({ deck: di, player, trainer: t.level, trainerDeck: t.deck, seed, mode, moves: g.moves, events: g.events, hp: g.hp, outcome: g.outcome });
      }
    }
  }
}
// Games that reach the 12-turn cap: decided by the PV left (won, lost) or a draw on equal totals.
const wall = (atk: number, hp = 100): Stats[] => Array.from({ length: 5 }, () => ({ atk, hp }));
for (const [player, trainer] of [[wall(1), wall(1)], [[{ atk: 2, hp: 100 }, ...wall(1).slice(1)], wall(1)], [wall(1), [{ atk: 2, hp: 100 }, ...wall(1).slice(1)]], [wall(1, 60), wall(1, 60)]] as const) {
  for (const seed of ["a".repeat(64), "3".repeat(64)]) {
    for (const [mode, pick] of [["strongest", strongest([...player])], ["first", first]] as const) {
      const g = autoplay([...player], trainer.map((c) => ({ ...c })), seed, pick);
      (out.games as unknown[]).push({ deck: -1, player, trainer: 0, trainerDeck: trainer, seed, mode, moves: g.moves, events: g.events, hp: g.hp, outcome: g.outcome });
    }
  }
}

out.progress = [];
let p = { ...NEW_PROGRESS, badges: [] as string[] };
for (const [level, outcome, lost] of [[1, "lost", 3], [1, "won", 0], [2, "draw", 1], [2, "won", 2], [3, "forfeit", 0], [3, "won", 1], [1, "won", 0], [3, "won", 0], [3, "won", 4], [2, "won", 0], [3, "won", 0], [3, "won", 0], [1, "won", 0]] as const) {
  const r = progressAfter(p, { trainerLevel: level, outcome, cardsLost: lost });
  (out.progress as unknown[]).push({ before: p, trainerLevel: level, outcome, cardsLost: lost, ...r });
  p = r.progress;
}

return out;
}

export const goldenText = () => JSON.stringify(combatGolden(), null, 1) + "\n";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(GOLDEN_PATH, goldenText());
  console.log("combat golden written");
}
