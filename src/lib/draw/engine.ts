import { EPIC, LEGENDARY, RARE, type DrawConfig, type RarityIndex } from "./config";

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
  let p = cfg.rates[LEGENDARY];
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
  const pLeg = legendaryChance(pity, cfg);
  if (u < pLeg) return LEGENDARY;

  // Ramène u dans [0, 1) pour la partie non légendaire.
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
