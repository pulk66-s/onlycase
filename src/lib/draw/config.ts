import { z } from "zod";

/** Ordre des raretés : l'index sert partout (0 = Commune … 4 = Légendaire). */
export const RARITIES = ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"] as const;
export type RarityName = (typeof RARITIES)[number];
export type RarityIndex = 0 | 1 | 2 | 3 | 4;

export const COMMON = 0, UNCOMMON = 1, RARE = 2, EPIC = 3, LEGENDARY = 4;

export const RARITY_LABELS_FR: Record<RarityName, string> = {
  COMMON: "Commune",
  UNCOMMON: "Peu commune",
  RARE: "Rare",
  EPIC: "Épique",
  LEGENDARY: "Légendaire",
};

export const rarityIndex = (name: RarityName) => RARITIES.indexOf(name) as RarityIndex;

const perRarity = <T extends z.ZodType>(item: T) => z.array(item).length(RARITIES.length);

/** Valeur de `pity.hard` / `pity.rareEvery` qui désactive la garantie correspondante (série sans photo de cette rareté). */
export const PITY_DISABLED = 1_000_000;

/** Probabilités et pitié d'une case (colonne Case.drawConfig). */
export const drawConfigSchema = z
  .object({
    /** Probabilités de base par rareté, somme = 1. */
    rates: perRarity(z.number().min(0).max(1)),
    pity: z.object({
      /** La pitié douce commence après ce nombre d'ouvertures sans légendaire. */
      softStart: z.int().min(1),
      /** Probabilité ajoutée au légendaire à chaque ouverture en pitié douce. */
      softStep: z.number().gt(0).max(1),
      /** Légendaire garanti à cette ouverture. */
      hard: z.int().min(2),
      /** Rare ou mieux garanti toutes les N ouvertures. */
      rareEvery: z.int().min(1),
    }),
  })
  .refine((c) => Math.abs(c.rates.reduce((a, b) => a + b, 0) - 1) < 1e-9, {
    message: "rates must sum to 1",
    path: ["rates"],
  })
  .refine((c) => c.pity.hard > c.pity.softStart, {
    message: "pity.hard must be greater than pity.softStart",
    path: ["pity", "hard"],
  })
  .refine((c) => c.rates[RARE] + c.rates[EPIC] > 0 || c.pity.rareEvery >= PITY_DISABLED, {
    message: "rare and epic rates cannot both be 0 (rare+ guarantee) unless it is disabled",
    path: ["rates"],
  });
export type DrawConfig = z.infer<typeof drawConfigSchema>;

/** Économie des éclats d'une série (colonne Series.shardConfig). */
export const shardConfigSchema = z.object({
  /** Éclats gagnés par doublon, par rareté. */
  perDuplicate: perRarity(z.int().min(0)),
  /** Coût de fabrication d'une photo manquante, par rareté. */
  craftCost: perRarity(z.int().min(1)),
});
export type ShardConfig = z.infer<typeof shardConfigSchema>;

export const DEFAULT_DRAW_CONFIG: DrawConfig = {
  rates: [0.6, 0.25, 0.1, 0.04, 0.01],
  pity: { softStart: 75, softStep: 0.06, hard: 90, rareEvery: 10 },
};

/**
 * Configuration de tirage d'une case de créateur : les taux par défaut, restreints aux raretés qui ont au moins une photo
 * puis renormalisés. Sans photo légendaire, la pitié légendaire est désactivée ; sans Rare ni Épique, la garantie Rare+ aussi.
 */
export function buildCreatorDrawConfig(present: readonly boolean[]): DrawConfig {
  if (present.length !== RARITIES.length || !present.some(Boolean)) throw new Error("buildCreatorDrawConfig: no rarity");
  const weights = DEFAULT_DRAW_CONFIG.rates.map((r, i) => (present[i] ? r : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  const pity = { ...DEFAULT_DRAW_CONFIG.pity };
  if (!present[LEGENDARY]) { pity.softStart = PITY_DISABLED - 2; pity.hard = PITY_DISABLED; }
  if (!present[RARE] && !present[EPIC]) pity.rareEvery = PITY_DISABLED;
  return { rates: weights.map((w) => w / total), pity };
}

export const DEFAULT_SHARD_CONFIG: ShardConfig = {
  perDuplicate: [1, 3, 10, 30, 100],
  craftCost: [5, 15, 50, 150, 500],
};

export const parseDrawConfig = (raw: unknown) => drawConfigSchema.parse(raw);
export const parseShardConfig = (raw: unknown) => shardConfigSchema.parse(raw);
