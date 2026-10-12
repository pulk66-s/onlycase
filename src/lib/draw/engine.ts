import { rareFromOf, type DrawConfig } from "./config";

export type RarityIndex = number;

/** Compteurs de pitié d'un utilisateur pour une case. */
export type Pity = {
  /** Ouvertures depuis le dernier légendaire. */
  sinceLegendary: number;
  /** Ouvertures depuis la dernière Rare ou mieux. */
  sinceRare: number;
};

export const EMPTY_PITY: Pity = { sinceLegendary: 0, sinceRare: 0 };

/** Probabilité de légendaire pour la prochaine ouverture. */
export function legendaryChance(pity: Pity, cfg: DrawConfig): number {
  const n = pity.sinceLegendary + 1;
  if (n >= cfg.pity.hard) return 1;
  let p = cfg.rates[cfg.rates.length - 1];
  if (n > cfg.pity.softStart) p += cfg.pity.softStep * (n - cfg.pity.softStart);
  return Math.min(1, p);
}

/**
 * Tire une rareté à partir d'un nombre uniforme u ∈ [0, 1).
 *
 * 1. Légendaire avec la probabilité donnée par la pitié.
 * 2. Sinon, si la garantie Rare+ tombe : Rare ou Épique au prorata de leurs taux.
 * 3. Sinon, tirage dans les autres raretés au prorata de leurs taux de base.
 */
export function rollRarity(u: number, pity: Pity, cfg: DrawConfig): RarityIndex {
  const top = cfg.rates.length - 1;
  const pTop = legendaryChance(pity, cfg);
  if (u < pTop) return top;

  // Ramène u dans [0, 1) pour la partie hors rareté la plus haute.
  const w = (u - pTop) / (1 - pTop);

  if (pity.sinceRare + 1 >= cfg.pity.rareEvery) {
    // Garantie : parmi les raretés de rareFrom à top-1, de la plus haute à la plus basse, au prorata de leurs taux.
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
 * Choisit une photo dans la rareté tirée, en privilégiant celles que l'utilisateur
 * n'a pas encore (anti-doublon). `pool` doit être trié de façon stable (par numéro)
 * pour que le tirage soit rejouable.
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
  /** Nombre d'ouvertures nécessaires pour chaque légendaire obtenu. */
  legendaryGaps: number[];
};

/** Simule `draws` ouvertures d'un même joueur (pour calculer les taux réels avec pitié). */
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
