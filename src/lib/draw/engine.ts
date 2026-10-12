import { rareFromOf, type DrawConfig } from "./config";

export type RarityIndex = number;

/** Pity counters of a user for a case. */
export type Pity = {
  /** Openings since the last legendary. */
  sinceLegendary: number;
  /** Openings since the last Rare or better. */
  sinceRare: number;
};

export const EMPTY_PITY: Pity = { sinceLegendary: 0, sinceRare: 0 };

/** Legendary probability for the next opening. */
export function legendaryChance(pity: Pity, cfg: DrawConfig): number {
  const n = pity.sinceLegendary + 1;
  if (n >= cfg.pity.hard) return 1;
  let p = cfg.rates[cfg.rates.length - 1];
  if (n > cfg.pity.softStart) p += cfg.pity.softStep * (n - cfg.pity.softStart);
  return Math.min(1, p);
}

/**
 * Draws a rarity from a uniform number u in [0, 1).
 *
 * 1. Legendary with the probability given by the pity.
 * 2. Otherwise, if the Rare+ guarantee triggers: Rare or Epic in proportion to their rates.
 * 3. Otherwise, draw among the other rarities in proportion to their base rates.
 */
export function rollRarity(u: number, pity: Pity, cfg: DrawConfig): RarityIndex {
  const top = cfg.rates.length - 1;
  const pTop = legendaryChance(pity, cfg);
  if (u < pTop) return top;

  // Rescales u into [0, 1) for the part outside the highest rarity.
  const w = (u - pTop) / (1 - pTop);

  if (pity.sinceRare + 1 >= cfg.pity.rareEvery) {
    // Guarantee: among the rarities from rareFrom to top-1, highest to lowest, in proportion to their rates.
    const from = rareFromOf(cfg);
    let mass = 0;
    for (let r = from; r < top; r++) mass += cfg.rates[r];
    let acc = 0;
    for (let r = top - 1; r >= from; r--) {
      acc += cfg.rates[r] / mass;
      if (w < acc) return r;
    }
    return from; // arrondi flottant
  }

  const v = w * (1 - cfg.rates[top]);
  let acc = 0;
  for (let r = 0; r < top; r++) {
    acc += cfg.rates[r];
    if (v < acc) return r;
  }
  return top - 1; // arrondi flottant
}

export function nextPity(pity: Pity, rarity: RarityIndex, cfg: DrawConfig): Pity {
  return {
    sinceLegendary: rarity === cfg.rates.length - 1 ? 0 : pity.sinceLegendary + 1,
    sinceRare: rarity >= rareFromOf(cfg) ? 0 : pity.sinceRare + 1,
  };
}

/**
 * Picks a photo within the drawn rarity, favoring those the user
 * does not own yet (anti-duplicate). `pool` must be sorted stably (by number)
 * so the draw is replayable.
 */
export function pickPhoto<T extends { id: string }>(u: number, pool: readonly T[], owned: ReadonlySet<string>): T {
  if (pool.length === 0) throw new Error("pickPhoto: empty pool");
  const fresh = pool.filter((p) => !owned.has(p.id));
  const candidates = fresh.length > 0 ? fresh : pool;
  return candidates[Math.min(candidates.length - 1, Math.floor(u * candidates.length))];
}

export type Simulation = {
  draws: number;
  counts: number[];
  /** Openings needed per legendary obtained. */
  legendaryGaps: number[];
};

/** Simulates `draws` openings by a single player (to compute real rates with pity). */
export function simulate(cfg: DrawConfig, draws: number, rng: () => number = Math.random): Simulation {
  const counts = cfg.rates.map(() => 0);
  const legendaryGaps: number[] = [];
  let pity = EMPTY_PITY;
  for (let i = 0; i < draws; i++) {
    const r = rollRarity(rng(), pity, cfg);
    counts[r]++;
    if (r === cfg.rates.length - 1) legendaryGaps.push(pity.sinceLegendary + 1);
    pity = nextPity(pity, r, cfg);
  }
  return { draws, counts, legendaryGaps };
}
