import { z } from "../zod";
import { DEFAULT_TIERS, MAX_TIERS, MIN_TIERS } from "../rarity";

/** Rarity indexes of the legacy 5-rarity configuration (tests and demo collection). */
export const COMMON = 0, UNCOMMON = 1, RARE = 2, EPIC = 3, LEGENDARY = 4;

/** Value of `pity.hard` / `pity.rareEvery` that disables the matching guarantee. */
export const PITY_DISABLED = 1_000_000;
/** Default minimum guaranteed tier (index 2 = "Rare" in the legacy 5-rarity configuration). */
export const DEFAULT_RARE_FROM = 2;

export const rareFromOf = (c: { pity: { rareFrom?: number } }) => c.pity.rareFrom ?? DEFAULT_RARE_FROM;
/** Sum of the rates of the rarities covered by the "rare or better" guarantee (from rareFrom up to the one just below the highest). */
export const guaranteeMass = (rates: readonly number[], rareFrom: number) => rates.slice(rareFrom, rates.length - 1).reduce((a, b) => a + b, 0);

/**
 * Probabilities and pity of a case (Case.drawConfig column). Rates follow the order of the collection's rarities
 * (from most common to rarest). The "legendary" pity targets the highest rarity; the "rare or better" guarantee
 * applies to the rarities from `rareFrom` up to the one just below the highest.
 */
export const drawConfigSchema = z
  .object({
    /** Base probabilities per rarity, sum = 1. */
    rates: z.array(z.number().min(0).max(1)).min(MIN_TIERS).max(MAX_TIERS),
    pity: z.object({
      /** Soft pity starts after this many openings without the highest rarity. */
      softStart: z.int().min(1),
      /** Probability added to the highest rarity on each opening under soft pity. */
      softStep: z.number().gt(0).max(1),
      /** Highest rarity guaranteed at this opening. */
      hard: z.int().min(2),
      /** Rare or better guaranteed every N openings. */
      rareEvery: z.int().min(1),
      /** Index of the first rarity covered by the guarantee (2 by default). */
      rareFrom: z.int().min(1).optional(),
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
  .refine((c) => c.pity.rareEvery >= PITY_DISABLED || guaranteeMass(c.rates, rareFromOf(c)) > 0, {
    message: "the rare+ guarantee needs at least one rarity with a rate between rareFrom and the top rarity",
    path: ["pity", "rareEvery"],
  });
export type DrawConfig = z.infer<typeof drawConfigSchema>;

/** Shard economy of a collection (Series.shardConfig column), indexed like the rarities. */
export const shardConfigSchema = z.object({
  /** Shards earned per duplicate, per rarity. */
  perDuplicate: z.array(z.int().min(0)).min(MIN_TIERS).max(MAX_TIERS),
});
export type ShardConfig = z.infer<typeof shardConfigSchema>;

export const DEFAULT_DRAW_CONFIG: DrawConfig = {
  rates: [0.6, 0.25, 0.1, 0.04, 0.01],
  pity: { softStart: 75, softStep: 0.06, hard: 90, rareEvery: 10 },
};

export const DEFAULT_SHARD_CONFIG: ShardConfig = {
  perDuplicate: DEFAULT_TIERS.map((t) => t.shards),
};

/** A crafted case costs this many "average duplicates" worth of shards. */
export const CASE_CRAFT_FACTOR = 10;

/**
 * Shard cost of crafting (= opening for free) one case. It follows the case's own odds and the collection's shard values:
 * the average shards a duplicate draw yields, times CASE_CRAFT_FACTOR. A generous case therefore costs more than a stingy one,
 * and a creator who inflates shard values cannot make crafting trivially cheap.
 */
export function caseCraftCost(draw: DrawConfig, shards: ShardConfig): number {
  const expected = draw.rates.reduce((sum, rate, i) => sum + rate * (shards.perDuplicate[i] ?? 0), 0);
  return Math.max(1, Math.ceil(expected * CASE_CRAFT_FACTOR - 1e-9));
}

/** Same as `caseCraftCost`, from a case row and its series row (JSON columns). */
export function craftCostOf(kase: { drawConfig: unknown; series: { shardConfig: unknown } }): number {
  return caseCraftCost(parseDrawConfig(kase.drawConfig), parseShardConfig(kase.series.shardConfig));
}

export const parseDrawConfig = (raw: unknown) => drawConfigSchema.parse(raw);
export const parseShardConfig = (raw: unknown) => shardConfigSchema.parse(raw);
