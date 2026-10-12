import { z } from "zod";

/** Rarity order: the index is used everywhere (0 = Common … 4 = Legendary). */
export const RARITIES = ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"] as const;
export type RarityName = (typeof RARITIES)[number];
export type RarityIndex = 0 | 1 | 2 | 3 | 4;

export const COMMON = 0, UNCOMMON = 1, RARE = 2, EPIC = 3, LEGENDARY = 4;

export const RARITY_LABELS_FR: Record<RarityName, string> = {
  COMMON: "Common",
  UNCOMMON: "Uncommon",
  RARE: "Rare",
  EPIC: "Epic",
  LEGENDARY: "Legendary",
};

export const rarityIndex = (name: RarityName) => RARITIES.indexOf(name) as RarityIndex;

const perRarity = <T extends z.ZodType>(item: T) => z.array(item).length(RARITIES.length);

/** Value of `pity.hard` / `pity.rareEvery` that disables the matching guarantee (series with no photo of this rarity). */
export const PITY_DISABLED = 1_000_000;

/** Probabilities and pity of a case (Case.drawConfig column). */
export const drawConfigSchema = z
  .object({
    /** Base probabilities per rarity, sum = 1. */
    rates: perRarity(z.number().min(0).max(1)),
    pity: z.object({
      /** Soft pity starts after this number of openings without a legendary. */
      softStart: z.int().min(1),
      /** Probability added to the legendary on each opening in soft pity. */
      softStep: z.number().gt(0).max(1),
      /** Legendary guaranteed at this opening. */
      hard: z.int().min(2),
      /** Rare or better guaranteed every N openings. */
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

/** Shard economy of a series (Series.shardConfig column). */
export const shardConfigSchema = z.object({
  /** Shards gained per duplicate, per rarity. */
  perDuplicate: perRarity(z.int().min(0)),
  /** Crafting cost of a missing photo, per rarity. */
  craftCost: perRarity(z.int().min(1)),
});
export type ShardConfig = z.infer<typeof shardConfigSchema>;

export const DEFAULT_DRAW_CONFIG: DrawConfig = {
  rates: [0.6, 0.25, 0.1, 0.04, 0.01],
  pity: { softStart: 75, softStep: 0.06, hard: 90, rareEvery: 10 },
};

/**
 * Draw configuration of a creator's case: the default rates, restricted to the rarities that have at least one photo
 * then renormalized. Without a legendary photo, legendary pity is disabled; without Rare or Epic, the Rare+ guarantee too.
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
