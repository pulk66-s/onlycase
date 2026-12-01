import { createHash, createHmac } from "node:crypto";

/**
 * Card combat, version 1 (docs: my_world #37, « Combat de cartes — cadrage »): a pure, deterministic engine.
 *
 * - Every card is worth CARD_POINTS points, split between attack (ATK) and hit points (PV) by a public hash of the photo
 *   (`cardStats`): the same photo has the same profile for everyone, whatever its rarity, its price or a foil copy.
 * - Two decks of DECK_SIZE cards. The member plays first. On a turn, one of your cards attacks one of the other side: the
 *   target loses the attacker's ATK; if it survives, it strikes back (the attacker loses the target's ATK). A card at 0 PV is
 *   « hors jeu » for this game only. A side wins once every card of the other side is out; after MAX_TURNS turns each, the
 *   higher total of PV left wins (equal totals: a draw).
 * - No draw, no critical hit, no dodge. The trainer's choice is fixed by its rules (`trainerMove`); only an exact tie between
 *   equally good moves is broken by the game's combat seed, committed (hashed) at the start and revealed at the end. That seed
 *   is never a draw seed (see `combatSeed`).
 * - The server replays every game from its decks and its full move log (`replay`): an illegal or altered move is refused.
 *
 * Mirrored in rust/crates/engagement/src/combat/engine.rs (keep both in step).
 */
export const RULES_VERSION = "combat-v1";
export const DECK_SIZE = 5;
export const CARD_POINTS = 10;
/** Turns per side: 12 for the member, 12 for the trainer. */
export const MAX_TURNS = 12;

export type Stats = { atk: number; hp: number };
/** 0: the member, 1: the trainer. */
export type Side = 0 | 1;
export type Move = { side: Side; attacker: number; target: number };
export type Outcome = "won" | "lost" | "draw";
/** What one move did: damage dealt, the riposte taken, and who went « hors jeu ». */
export type MoveEvent = Move & { damage: number; riposte: number; targetOut: boolean; attackerOut: boolean };

export class CombatRuleError extends Error {}

/**
 * Stats of a photo: h = SHA-256("combat-v1:" + seriesId + ":" + number) read as a 256-bit integer,
 * ATK = 2 + (h mod 5) (2 to 6), PV = 2 × (10 − ATK) (16 to 8). Nothing else counts: not the rarity, not a foil copy, not the price.
 */
export function cardStats(seriesId: string, number: number): Stats {
  const h = createHash("sha256").update(`${RULES_VERSION}:${seriesId}:${number}`).digest();
  let mod = 0;
  for (const byte of h) mod = (mod * 256 + byte) % 5;
  const atk = 2 + mod;
  return { atk, hp: 2 * (CARD_POINTS - atk) };
}

/** Points of a card: ATK + PV / 2 (10 for every photo and training card). */
export const pointsOf = (s: Stats) => s.atk + s.hp / 2;

/** Generic training cards (illustrations, never photos): they complete a deck, so anyone can play without owning anything. */
export const TRAINING_CARDS = [
  { key: "rempart", name: "Rampart", atk: 2, hp: 16 },
  { key: "garde", name: "Guard", atk: 3, hp: 14 },
  { key: "equilibre", name: "Balance", atk: 4, hp: 12 },
  { key: "elan", name: "Momentum", atk: 5, hp: 10 },
  { key: "eclair", name: "Lightning", atk: 6, hp: 8 },
] as const;
export type TrainingKey = (typeof TRAINING_CARDS)[number]["key"];

/** The three trainers, levels 1 to 3, with decks of illustrations worth 45, 50 and 55 points. */
export const TRAINERS = [
  { level: 1, key: "capucine", name: "Capucine", deck: [{ atk: 2, hp: 14 }, { atk: 3, hp: 12 }, { atk: 4, hp: 10 }, { atk: 5, hp: 8 }, { atk: 3, hp: 12 }] },
  { level: 2, key: "basile", name: "Basile", deck: [{ atk: 2, hp: 16 }, { atk: 3, hp: 14 }, { atk: 4, hp: 12 }, { atk: 5, hp: 10 }, { atk: 6, hp: 8 }] },
  { level: 3, key: "ines", name: "Inès", deck: [{ atk: 3, hp: 16 }, { atk: 4, hp: 14 }, { atk: 5, hp: 12 }, { atk: 6, hp: 10 }, { atk: 7, hp: 8 }] },
] as const satisfies readonly { level: number; key: string; name: string; deck: readonly Stats[] }[];
export const MAX_LEVEL = TRAINERS.length;
export const trainerOf = (level: number) => TRAINERS.find((t) => t.level === level);

/**
 * Seed of one game: HMAC-SHA256(server key, "combat-v1|" + gameId). Its own label, never "onlycase-server-seed:" (the draw
 * seeds): a game neither reads nor changes a draw seed, and no draw depends on a game. Only its hash is shown during the game.
 */
export const combatSeed = (key: string, gameId: string) => createHmac("sha256", key).update(`${RULES_VERSION}|${gameId}`).digest("hex");
export const hashCombatSeed = (seed: string) => createHash("sha256").update(seed).digest("hex");

export type Game = {
  decks: [Stats[], Stats[]];
  /** PV left, per side and card. */
  hp: [number[], number[]];
  moves: Move[];
  events: MoveEvent[];
  outcome: Outcome | null;
};

export function newGame(player: Stats[], trainer: Stats[]): Game {
  for (const deck of [player, trainer]) {
    if (deck.length !== DECK_SIZE) throw new CombatRuleError(`A deck has ${DECK_SIZE} cards.`);
    for (const c of deck) if (!Number.isInteger(c.atk) || !Number.isInteger(c.hp) || c.atk < 1 || c.hp < 1) throw new CombatRuleError("Invalid card.");
  }
  return { decks: [player.map((c) => ({ ...c })), trainer.map((c) => ({ ...c }))], hp: [player.map((c) => c.hp), trainer.map((c) => c.hp)], moves: [], events: [], outcome: null };
}

/** Whose turn it is: the member on even plies, the trainer on odd ones. */
export const sideToMove = (g: Game): Side => (g.moves.length % 2) as Side;
/** Turns the member has played. */
export const turnOf = (g: Game) => Math.ceil(g.moves.length / 2);
const alive = (hp: number[]) => hp.some((v) => v > 0);
const total = (hp: number[]) => hp.reduce((a, b) => a + b, 0);

/** Applies one move (pure: returns a new game). Throws CombatRuleError on anything the rules don't allow. */
export function applyMove(g: Game, move: Move): Game {
  if (g.outcome) throw new CombatRuleError("The game is over.");
  if (move.side !== sideToMove(g)) throw new CombatRuleError("Not this side's turn.");
  const me = move.side, them = (1 - me) as Side;
  const ok = (i: unknown, n: number): i is number => Number.isInteger(i) && (i as number) >= 0 && (i as number) < n;
  if (!ok(move.attacker, g.hp[me].length) || !ok(move.target, g.hp[them].length)) throw new CombatRuleError("No such card.");
  if (g.hp[me][move.attacker] <= 0) throw new CombatRuleError("This card is out of play.");
  if (g.hp[them][move.target] <= 0) throw new CombatRuleError("The target is out of play.");

  const hp: [number[], number[]] = [[...g.hp[0]], [...g.hp[1]]];
  const damage = g.decks[me][move.attacker].atk;
  hp[them][move.target] = Math.max(0, hp[them][move.target] - damage);
  const targetOut = hp[them][move.target] === 0;
  let riposte = 0;
  if (!targetOut) {
    riposte = g.decks[them][move.target].atk;
    hp[me][move.attacker] = Math.max(0, hp[me][move.attacker] - riposte);
  }
  const attackerOut = !targetOut && hp[me][move.attacker] === 0;
  const moves = [...g.moves, { side: move.side, attacker: move.attacker, target: move.target }];
  const events = [...g.events, { side: move.side, attacker: move.attacker, target: move.target, damage, riposte, targetOut, attackerOut }];

  let outcome: Outcome | null = null;
  if (!alive(hp[1])) outcome = "won";
  else if (!alive(hp[0])) outcome = "lost";
  else if (moves.length >= 2 * MAX_TURNS) {
    const [a, b] = [total(hp[0]), total(hp[1])];
    outcome = a > b ? "won" : a < b ? "lost" : "draw";
  }
  return { decks: g.decks, hp, moves, events, outcome };
}

/** A number in [0, n) from the seed and the ply: breaks an exact tie between equally good trainer moves. */
export function tieBreak(seed: string, ply: number, n: number) {
  if (n <= 1) return 0;
  return createHmac("sha256", seed).update(`tie:${ply}`).digest().readUInt32BE(0) % n;
}

/**
 * The trainer's move: put a card out of play if it can (the most dangerous target first, with its weakest card able to do it);
 * otherwise strike the card that strikes back the least, with a card that survives the riposte if possible, the strongest one.
 * Exact ties: `tieBreak` on the game's seed.
 */
export function trainerMove(g: Game, seed: string): Move {
  if (g.outcome || sideToMove(g) !== 1) throw new CombatRuleError("Not the trainer's turn.");
  const mine = g.decks[1], theirs = g.decks[0];
  let best: { score: number[]; move: Move }[] = [];
  const better = (a: number[], b: number[]) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1; return 0; };
  for (let a = 0; a < mine.length; a++) {
    if (g.hp[1][a] <= 0) continue;
    for (let t = 0; t < theirs.length; t++) {
      if (g.hp[0][t] <= 0) continue;
      const knocksOut = mine[a].atk >= g.hp[0][t];
      const survives = mine[a].atk >= g.hp[0][t] || g.hp[1][a] > theirs[t].atk;
      const score = knocksOut ? [1, theirs[t].atk, -mine[a].atk, 0] : [0, -theirs[t].atk, survives ? 1 : 0, mine[a].atk];
      const c = best.length ? better(score, best[0].score) : 1;
      if (c > 0) best = [{ score, move: { side: 1, attacker: a, target: t } }];
      else if (c === 0) best.push({ score, move: { side: 1, attacker: a, target: t } });
    }
  }
  return best[tieBreak(seed, g.moves.length, best.length)].move;
}

/** The member's move, then (unless the game ended) the trainer's answer. */
export function playTurn(g: Game, move: { attacker: number; target: number }, seed: string): Game {
  const after = applyMove(g, { side: 0, attacker: move.attacker, target: move.target });
  return after.outcome ? after : applyMove(after, trainerMove(after, seed));
}

/**
 * Replays a whole game from its decks and move log, checking every move: the member's must be legal, the trainer's must be
 * exactly what its rules choose. Any other log (a move edited, added, removed or reordered) throws CombatRuleError.
 */
export function replay(player: Stats[], trainer: Stats[], moves: Move[], seed: string): Game {
  let g = newGame(player, trainer);
  for (const m of moves) {
    if (m.side === 1) {
      const expected = trainerMove(g, seed);
      if (m.attacker !== expected.attacker || m.target !== expected.target) throw new CombatRuleError("The trainer's move does not follow its rules.");
    }
    g = applyMove(g, m);
  }
  return g;
}

/* ---------- Rewards: badges and trainer levels only ---------- */

/** Badges, in display order (names in English, translated by the UI). Nothing else is ever won: no éclats, no case, no photo, no beta points. */
export const BADGES = [
  { key: "first-win", name: "First steps" },
  { key: "trainer-1", name: "Capucine's badge" },
  { key: "trainer-2", name: "Basile's badge" },
  { key: "trainer-3", name: "Inès's badge" },
  { key: "untouched", name: "Not a card lost" },
  { key: "ten-wins", name: "Loyal" },
] as const;
export type BadgeKey = (typeof BADGES)[number]["key"];

export type Progress = { level: number; wins: number; played: number; badges: string[] };
export const NEW_PROGRESS: Progress = { level: 1, wins: 0, played: 0, badges: [] };

/**
 * Progress after a finished game: one more game played; on a win, one more win, the badges it earns and the next trainer
 * unlocked (level = highest trainer you may face, at most MAX_LEVEL). A loss, a draw or a forfeit changes nothing else.
 */
export function progressAfter(p: Progress, game: { trainerLevel: number; outcome: Outcome | "forfeit"; cardsLost: number }) {
  const next: Progress = { ...p, badges: [...p.badges], played: p.played + 1 };
  const earned: BadgeKey[] = [];
  let levelUp: number | null = null;
  if (game.outcome === "won") {
    next.wins = p.wins + 1;
    const add = (k: BadgeKey) => { if (!next.badges.includes(k)) { next.badges.push(k); earned.push(k); } };
    add("first-win");
    add(`trainer-${game.trainerLevel}` as BadgeKey);
    if (game.cardsLost === 0) add("untouched");
    if (next.wins >= 10) add("ten-wins");
    const unlocked = Math.min(MAX_LEVEL, game.trainerLevel + 1);
    if (unlocked > p.level) { next.level = unlocked; levelUp = unlocked; }
  }
  return { progress: next, earned, levelUp };
}
