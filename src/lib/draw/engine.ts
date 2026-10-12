import { EPIC, LEGENDARY, RARE, type DrawConfig, type RarityIndex } from "./config";

/** A user's pity counters for a case. */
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
  let p = cfg.rates[LEGENDARY];
  if (n > cfg.pity.softStart) p += cfg.pity.softStep * (n - cfg.pity.softStart);
  return Math.min(1, p);
}

/**
 * Draws a rarity from a uniform number u ∈ [0, 1).
 *
 * 1. Legendary with the probability given by pity.
 * 2. Otherwise, if the Rare+ guarantee triggers: Rare or Epic in proportion to their rates.
 * 3. Otherwise, draw among the other rarities in proportion to their base rates.
 */
export function rollRarity(u: number, pity: Pity, cfg: DrawConfig): RarityIndex {
  const pLeg = legendaryChance(pity, cfg);
  if (u < pLeg) return LEGENDARY;

  // Rescales u into [0, 1) for the non-legendary part.
  const w = (u - pLeg) / (1 - pLeg);

  if (pity.sinceRare + 1 >= cfg.pity.rareEvery) {
    const epicShare = cfg.rates[EPIC] / (cfg.rates[RARE] + cfg.rates[EPIC]);
    return w < epicShare ? EPIC : RARE;
  }

  const v = w * (1 - cfg.rates[LEGENDARY]);
  let acc = 0;
  for (let r = 0; r < LEGENDARY; r++) {
    acc += cfg.rates[r];
    if (v < acc) return r as RarityIndex;
  }
  return EPIC; // arrondi flottant
}

export function nextPity(pity: Pity, rarity: RarityIndex): Pity {
  return {
    sinceLegendary: rarity === LEGENDARY ? 0 : pity.sinceLegendary + 1,
    sinceRare: rarity >= RARE ? 0 : pity.sinceRare + 1,
  };
}

/**
 * Picks a photo within the drawn rarity, favoring those the user
 * doesn't have yet (anti-duplicate). `pool` must be sorted stably (by number)
 * so that the draw is replayable.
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
  /** Number of openings needed for each legendary obtained. */
  legendaryGaps: number[];
};

/** Simulates `draws` openings by the same player (to compute real rates with pity). */
export function simulate(cfg: DrawConfig, draws: number, rng: () => number = Math.random): Simulation {
  const counts = [0, 0, 0, 0, 0];
  const legendaryGaps: number[] = [];
  let pity = EMPTY_PITY;
  for (let i = 0; i < draws; i++) {
    const r = rollRarity(rng(), pity, cfg);
    counts[r]++;
    if (r === LEGENDARY) legendaryGaps.push(pity.sinceLegendary + 1);
    pity = nextPity(pity, r);
  }
  return { draws, counts, legendaryGaps };
}
