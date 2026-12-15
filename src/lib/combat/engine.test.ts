import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deriveServerSeed, hashSeed } from "@/lib/draw/fairness";
import {
  applyMove, BADGES, cardStats, CARD_POINTS, combatSeed, CombatRuleError, hashCombatSeed, MAX_TURNS, newGame, NEW_PROGRESS, playTurn, pointsOf,
  progressAfter, replay, sideToMove, tieBreak, TRAINERS, trainerMove, TRAINING_CARDS, type Game, type Move, type Stats,
} from "./engine";

const SEED = "a".repeat(64);
const deck = (...s: [number, number][]): Stats[] => s.map(([atk, hp]) => ({ atk, hp }));
const P = deck([6, 8], [4, 12], [2, 16], [5, 10], [3, 14]);
const T1 = TRAINERS[0].deck.map((c) => ({ ...c }));

/** Plays a whole game: the member always strikes the first trainer card still in play with its strongest card in play. */
function autoplay(player: Stats[], trainer: Stats[], seed: string): Game {
  let g = newGame(player, trainer);
  while (!g.outcome) {
    const a = g.hp[0].map((h, i) => [h, i]).filter(([h]) => h > 0).sort((x, y) => player[y[1]].atk - player[x[1]].atk)[0][1];
    const t = g.hp[1].findIndex((h) => h > 0);
    g = playTurn(g, { attacker: a, target: t }, seed);
  }
  return g;
}

describe("combat: card stats from the public hash", () => {
  it("ATK = 2 + (SHA-256(\"combat-v1:\" + seriesId + \":\" + number) mod 5), PV = 2 × (10 − ATK)", () => {
    for (const [series, n] of [["s1", 1], ["cmabc", 7], ["golden-hour", 99], ["x", 0]] as const) {
      const h = BigInt(`0x${createHash("sha256").update(`combat-v1:${series}:${n}`).digest("hex")}`);
      const atk = 2 + Number(h % BigInt(5));
      expect(cardStats(series, n)).toEqual({ atk, hp: 2 * (10 - atk) });
    }
  });

  it("every card is worth 10 points; the three profiles all exist; same photo, same stats, always", () => {
    const seen = new Set<number>();
    for (let n = 1; n <= 200; n++) {
      const s = cardStats("series-a", n);
      expect(pointsOf(s)).toBe(CARD_POINTS);
      expect(s.atk).toBeGreaterThanOrEqual(2);
      expect(s.atk).toBeLessThanOrEqual(6);
      seen.add(s.atk);
      expect(cardStats("series-a", n)).toEqual(s);
    }
    expect([...seen].sort()).toEqual([2, 3, 4, 5, 6]);
    for (const c of TRAINING_CARDS) expect(pointsOf(c)).toBe(CARD_POINTS);
  });

  it("rarity and foil play no part: the stats only take the series and the number", () => {
    expect(cardStats.length).toBe(2);
    const src = readFileSync(new URL("./engine.ts", import.meta.url), "utf8");
    const body = src.slice(src.indexOf("export function cardStats"), src.indexOf("export const pointsOf"));
    expect(body).not.toMatch(/rarity|foil|price|tier/i);
  });

  it("trainers: levels 1 to 3 with decks of 45, 50 and 55 points", () => {
    expect(TRAINERS.map((t) => [t.level, t.deck.length, t.deck.reduce((a, c) => a + pointsOf(c), 0)])).toEqual([[1, 5, 45], [2, 5, 50], [3, 5, 55]]);
  });
});

describe("combat: the rules", () => {
  it("the target loses the attacker's ATK and strikes back if it survives; a card at 0 is out", () => {
    let g = newGame(P, T1);
    g = applyMove(g, { side: 0, attacker: 1, target: 0 }); // 4 on (2,14): survives, strikes back 2
    expect(g.hp).toEqual([[8, 10, 16, 10, 14], [10, 12, 10, 8, 12]]);
    expect(g.events[0]).toEqual({ side: 0, attacker: 1, target: 0, damage: 4, riposte: 2, targetOut: false, attackerOut: false });
    g = applyMove(g, { side: 1, attacker: 3, target: 0 }); // 5 on (6,8): survives at 3, strikes back 6 → (5,8) at 2
    expect(g.hp).toEqual([[3, 10, 16, 10, 14], [10, 12, 10, 2, 12]]);
    g = applyMove(g, { side: 0, attacker: 0, target: 3 }); // 6 on 2: out, no riposte
    expect(g.events.at(-1)).toMatchObject({ damage: 6, riposte: 0, targetOut: true });
    expect(g.hp[1][3]).toBe(0);
    expect(() => applyMove(g, { side: 1, attacker: 3, target: 0 })).toThrow(CombatRuleError); // out of play
    expect(() => applyMove(g, { side: 0, attacker: 0, target: 0 })).toThrow(CombatRuleError); // not the member's turn
    expect(() => applyMove(g, { side: 1, attacker: 0, target: 5 })).toThrow(CombatRuleError);
    expect(() => applyMove(g, { side: 1, attacker: 0.5, target: 0 })).toThrow(CombatRuleError);
  });

  it("the member plays first; a side with every card out loses", () => {
    const g0 = newGame(deck([6, 8], [6, 8], [6, 8], [6, 8], [6, 8]), deck([1, 1], [1, 1], [1, 1], [1, 1], [1, 1]));
    expect(sideToMove(g0)).toBe(0);
    let g = g0;
    while (!g.outcome) g = playTurn(g, { attacker: 0, target: g.hp[1].findIndex((h) => h > 0) }, SEED);
    expect(g.outcome).toBe("won");
    expect(g.hp[0].every((h) => h > 0)).toBe(true);
    expect(() => playTurn(g, { attacker: 0, target: 0 }, SEED)).toThrow(CombatRuleError);
  });

  it(`after ${MAX_TURNS} turns each, the higher total of PV left wins; equal totals draw`, () => {
    const wall = deck([1, 100], [1, 100], [1, 100], [1, 100], [1, 100]);
    let g = newGame(wall, wall);
    for (let i = 0; i < MAX_TURNS; i++) g = playTurn(g, { attacker: 0, target: 0 }, SEED);
    expect(g.moves).toHaveLength(2 * MAX_TURNS);
    expect(g.outcome).toBe("draw");
    const stronger = deck([2, 100], [1, 100], [1, 100], [1, 100], [1, 100]);
    let h = newGame(stronger, wall);
    for (let i = 0; i < MAX_TURNS; i++) h = playTurn(h, { attacker: 0, target: 1 }, SEED);
    expect(h.outcome).toBe("won");
  });

  it("the trainer puts a card out when it can, else strikes the card that strikes back the least", () => {
    let g = newGame(deck([6, 8], [2, 16], [4, 12], [5, 10], [3, 14]), T1);
    g = applyMove(g, { side: 0, attacker: 1, target: 0 }); // nothing out yet
    // No knock-out possible: the target with the lowest ATK is the member's (2,16); the attacker survives its riposte and hits hardest.
    expect(trainerMove(g, SEED)).toEqual({ side: 1, attacker: 3, target: 1 });
    const weak = applyMove(applyMove(g, { side: 1, attacker: 3, target: 1 }), { side: 0, attacker: 0, target: 4 });
    const hurt: Game = { ...weak, hp: [[3, ...weak.hp[0].slice(1)], weak.hp[1]] };
    // A knock-out is possible on the (6,8) card left at 3 PV: the most dangerous target, with the weakest card able to do it
    // (two cards of ATK 3 tie: the seed picks one, the same one every time).
    const ko = trainerMove(hurt, SEED);
    expect(ko).toMatchObject({ side: 1, target: 0 });
    expect([1, 4]).toContain(ko.attacker);
    expect(trainerMove(hurt, SEED)).toEqual(ko);
  });
});

describe("combat: determinism and replay", () => {
  it("the same decks, moves and seed give the same game, every time", () => {
    for (const t of TRAINERS) {
      const a = autoplay(P, t.deck.map((c) => ({ ...c })), SEED), b = autoplay(P, t.deck.map((c) => ({ ...c })), SEED);
      expect(a).toEqual(b);
      expect(a.outcome).not.toBeNull();
      expect(replay(P, t.deck.map((c) => ({ ...c })), a.moves, SEED)).toEqual(a);
    }
  });

  it("refuses a tampered log: an edited, added, removed or reordered move, or another seed", () => {
    const g = autoplay(P, T1, SEED);
    const moves = g.moves;
    const edited: Move[] = moves.map((m, i) => (i === 1 ? { ...m, target: (m.target + 1) % 5 } : m));
    expect(() => replay(P, T1, edited, SEED)).toThrow(CombatRuleError);
    expect(() => replay(P, T1, [...moves, { side: 0, attacker: 0, target: 0 }], SEED)).toThrow(CombatRuleError);
    expect(() => replay(P, T1, [moves[1], moves[0], ...moves.slice(2)], SEED)).toThrow(CombatRuleError);
    expect(() => replay(P, T1, moves.filter((_, i) => i !== 0), SEED)).toThrow(CombatRuleError);
    // A member move turned into an illegal one (a card already out of play).
    const outAt = g.events.findIndex((e) => e.side === 1 && e.targetOut);
    if (outAt >= 0) {
      const dead = g.events[outAt].target;
      const later = moves.findIndex((m, i) => i > outAt && m.side === 0);
      if (later >= 0) expect(() => replay(P, T1, moves.map((m, i) => (i === later ? { ...m, attacker: dead } : m)), SEED)).toThrow(CombatRuleError);
    }
    // Decks changed after the fact: a stronger card replays differently, so the stored trainer moves no longer follow.
    expect(() => replay(deck([9, 30], [9, 30], [9, 30], [9, 30], [9, 30]), T1, moves, SEED)).toThrow(CombatRuleError);
  });

  it("ties between equally good trainer moves follow the seed, and only them", () => {
    expect(tieBreak(SEED, 3, 1)).toBe(0);
    const spread = new Set(Array.from({ length: 40 }, (_, i) => tieBreak(SEED, i, 4)));
    expect(spread.size).toBeGreaterThan(1);
    // Symmetric decks: many exact ties. Two seeds may pick differently, each replays only with its own seed.
    const same = deck([4, 12], [4, 12], [4, 12], [4, 12], [4, 12]);
    const games = ["1", "2", "3", "4"].map((s) => autoplay(same, same, s.repeat(64)));
    expect(new Set(games.map((g) => JSON.stringify(g.moves))).size).toBeGreaterThan(1);
    const [a, b] = games.filter((g, i) => games.findIndex((x) => JSON.stringify(x.moves) === JSON.stringify(g.moves)) === i);
    expect(() => replay(same, same, a.moves, "1".repeat(64))).not.toThrow();
    expect(() => replay(same, same, b.moves, "1".repeat(64))).toThrow(CombatRuleError);
  });
});

describe("combat: seeds of their own, never draw seeds", () => {
  it("HMAC(server key, \"combat-v1|\" + gameId), committed by its hash, distinct from every draw seed", () => {
    const key = "0".repeat(64);
    const seed = combatSeed(key, "game-1");
    expect(seed).toMatch(/^[0-9a-f]{64}$/);
    expect(combatSeed(key, "game-1")).toBe(seed);
    expect(combatSeed(key, "game-2")).not.toBe(seed);
    expect(hashCombatSeed(seed)).toBe(createHash("sha256").update(seed).digest("hex"));
    // The draw seed of a salt equal to the game id is another value: the labels differ ("onlycase-server-seed:" vs "combat-v1|").
    expect(deriveServerSeed(key, "game-1")).not.toBe(seed);
    expect(hashSeed(deriveServerSeed(key, "game-1"))).not.toBe(hashCombatSeed(seed));
    const src = code("./engine.ts");
    expect(src).not.toMatch(/from\s+["'][^"']*draw\//);
    expect(src).not.toMatch(/onlycase-server-seed|ServerSeed|nonce|clientSeed/);
  });
});

describe("combat: rewards are badges and levels, nothing else", () => {
  it("a win adds badges and unlocks the next trainer; a loss, a draw or a forfeit only counts the game", () => {
    const r = progressAfter(NEW_PROGRESS, { trainerLevel: 1, outcome: "won", cardsLost: 0 });
    expect(r.progress).toEqual({ level: 2, wins: 1, played: 1, badges: ["first-win", "trainer-1", "untouched"] });
    expect(r).toMatchObject({ earned: ["first-win", "trainer-1", "untouched"], levelUp: 2 });
    expect(Object.keys(r).sort()).toEqual(["earned", "levelUp", "progress"]);
    expect(Object.keys(r.progress).sort()).toEqual(["badges", "level", "played", "wins"]);
    for (const outcome of ["lost", "draw", "forfeit"] as const) {
      expect(progressAfter(r.progress, { trainerLevel: 2, outcome, cardsLost: 5 })).toEqual({ progress: { ...r.progress, played: 2, badges: r.progress.badges }, earned: [], levelUp: null });
    }
    // Level 3 at most; a badge is earned once.
    let p = r.progress;
    for (let i = 0; i < 12; i++) p = progressAfter(p, { trainerLevel: 3, outcome: "won", cardsLost: 2 }).progress;
    expect(p.level).toBe(3);
    expect(p.badges).toEqual(["first-win", "trainer-1", "untouched", "trainer-3", "ten-wins"]);
    expect(BADGES.map((b) => b.key)).toEqual(["first-win", "trainer-1", "trainer-2", "trainer-3", "untouched", "ten-wins"]);
  });
});

/* ---------- Tripwire: combat never touches money, draws or anything of value ---------- */

const code = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const importsOf = (src: string) => [
  ...[...src.matchAll(/\bfrom\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]),
  ...[...src.matchAll(/\bimport\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]),
  ...[...src.matchAll(/\b(?:import|require)\s*\(\s*([^)]*)\)/g)].map((m) => m[1].trim().replace(/^["'`]|["'`]$/g, "")),
];
const namesFrom = (src: string, module: string) => [...src.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)]
  .filter((m) => m[2] === module).flatMap((m) => m[1].split(",").map((x) => x.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]).filter(Boolean));
const withoutStrings = (src: string) => src.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, '""');

describe("combat: never any spending, draw or value", () => {
  const FORBIDDEN = /purchase|opening|shard|subscription|invoice|payment|amount|cents|price|spend|budget|referral|betapoint|streak|testbudget|completion|pity|trade/i;
  const SERVER: Record<string, string[]> = {
    "./engine.ts": ["node:crypto"],
    "../../server/combat.ts": [
      "node:crypto", "@/generated/prisma/client", "@/lib/combat/engine", "@/lib/media", "@/lib/rarity", "./db", "./errors", "./jurisdiction", "./media-url", "./ratelimit", "./seeds",
    ],
    "../../app/api/combat/route.ts": ["@/server/auth", "@/server/combat", "@/server/flags", "@/server/http"],
    "../../app/api/combat/games/route.ts": ["zod", "@/server/auth", "@/server/combat", "@/server/flags", "@/server/http", "@/server/request-body"],
    "../../app/api/combat/games/[id]/route.ts": ["zod", "@/server/auth", "@/server/combat", "@/server/flags", "@/server/http", "@/server/request-body"],
  };
  for (const [path, allowed] of Object.entries(SERVER)) {
    it(`${path} neither imports nor queries purchases, openings, éclats, subscriptions, invoices or amounts`, () => {
      const src = code(path);
      expect(importsOf(src).filter((m) => !allowed.includes(m))).toEqual([]);
      expect(src).not.toMatch(FORBIDDEN);
    });
  }

  it("the server only borrows the key loader from the seeds module, and the age guards from jurisdiction", () => {
    const src = code("../../server/combat.ts");
    expect(namesFrom(src, "./seeds")).toEqual(["masterKey"]);
    expect(namesFrom(src, "./jurisdiction").sort()).toEqual(["ageOk", "ageSelect", "assertAgeVerified"]);
    expect(namesFrom(src, "./ratelimit")).toEqual(["rateLimit"]);
    // The tables it writes: its own two, nothing else.
    const writes = [...src.matchAll(/\b(?:tx|prisma)\.(\w+)\.(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\b/g)].map((m) => m[1]);
    expect([...new Set(writes)].sort()).toEqual(["combatGame", "combatProgress"]);
  });

  it("the combat screen has no purchase, no case link and calls only the combat endpoints", () => {
    const src = code("../../components/combat.tsx");
    expect(withoutStrings(src)).not.toMatch(FORBIDDEN);
    expect(src).not.toMatch(/onOpenCase|onBuy|buyCase|\/api\/cases|eur\(/);
    expect([...new Set([...src.matchAll(/\/api\/[\w/-]*/g)].map((m) => m[0]))].sort()).toEqual(["/api/combat", "/api/combat/games", "/api/combat/games/"]);
  });

  it("the French texts are data only", () => {
    const src = code("../../i18n/fr/combat.ts");
    expect(importsOf(src)).toEqual([]);
    expect(withoutStrings(src).replace(/\s+/g, " ")).toMatch(/^ const combat: Record<string, string> = \{ ("": "",? ?)+\}; export default combat; $/);
  });

  it("the scan does catch a forbidden word or import", () => {
    expect("prisma.purchase.findMany()").toMatch(FORBIDDEN);
    expect('FROM "Opening" o').toMatch(FORBIDDEN);
    expect("tx.shardBalance.update").toMatch(FORBIDDEN);
    expect("Invoice").toMatch(FORBIDDEN);
    expect('sum("amountCents")').toMatch(FORBIDDEN);
    for (const t of ["tx.streakReward.create", "prisma.creatorStreak", "seriesCompletion", "pityState", "tradeOffer", "Referral"]) expect(t).toMatch(FORBIDDEN);
  });
});
