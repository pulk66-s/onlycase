import { z } from "zod";
import { DEFAULT_TIERS, MAX_TIERS, MIN_TIERS } from "../rarity";

/** Index des raretés de la configuration historique à 5 raretés (tests et collection de démonstration). */
export const COMMON = 0, UNCOMMON = 1, RARE = 2, EPIC = 3, LEGENDARY = 4;

/** Valeur de `pity.hard` / `pity.rareEvery` qui désactive la garantie correspondante. */
export const PITY_DISABLED = 1_000_000;
/** Palier minimal garanti par défaut (index 2 = « Rare » dans la configuration historique à 5 raretés). */
export const DEFAULT_RARE_FROM = 2;

export const rareFromOf = (c: { pity: { rareFrom?: number } }) => c.pity.rareFrom ?? DEFAULT_RARE_FROM;
/** Somme des taux des raretés couvertes par la garantie « rare ou mieux » (de rareFrom jusqu'à celle juste sous la plus haute). */
export const guaranteeMass = (rates: readonly number[], rareFrom: number) => rates.slice(rareFrom, rates.length - 1).reduce((a, b) => a + b, 0);

/**
 * Probabilités et pitié d'une case (colonne Case.drawConfig). Les taux suivent l'ordre des raretés de la collection
 * (de la plus commune à la plus rare). La pitié « légendaire » vise la rareté la plus haute ; la garantie « rare ou mieux »
 * porte sur les raretés de `rareFrom` jusqu'à celle juste sous la plus haute.
 */
export const drawConfigSchema = z
  .object({
    /** Probabilités de base par rareté, somme = 1. */
    rates: z.array(z.number().min(0).max(1)).min(MIN_TIERS).max(MAX_TIERS),
    pity: z.object({
      /** La pitié douce commence après ce nombre d'ouvertures sans la rareté la plus haute. */
      softStart: z.int().min(1),
      /** Probabilité ajoutée à la rareté la plus haute à chaque ouverture en pitié douce. */
      softStep: z.number().gt(0).max(1),
      /** Rareté la plus haute garantie à cette ouverture. */
      hard: z.int().min(2),
      /** Rare ou mieux garanti toutes les N ouvertures. */
      rareEvery: z.int().min(1),
      /** Index de la première rareté couverte par la garantie (2 par défaut). */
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

/** Économie des éclats d'une collection (colonne Series.shardConfig), indexée comme les raretés. */
export const shardConfigSchema = z.object({
  /** Éclats gagnés par doublon, par rareté. */
  perDuplicate: z.array(z.int().min(0)).min(MIN_TIERS).max(MAX_TIERS),
  /** Coût de fabrication d'une photo manquante, par rareté. */
  craftCost: z.array(z.int().min(1)).min(MIN_TIERS).max(MAX_TIERS),
});
export type ShardConfig = z.infer<typeof shardConfigSchema>;

export const DEFAULT_DRAW_CONFIG: DrawConfig = {
  rates: [0.6, 0.25, 0.1, 0.04, 0.01],
  pity: { softStart: 75, softStep: 0.06, hard: 90, rareEvery: 10 },
};

export const DEFAULT_SHARD_CONFIG: ShardConfig = {
  perDuplicate: DEFAULT_TIERS.map((t) => t.shards),
  craftCost: DEFAULT_TIERS.map((t) => t.shards * 5),
};

export const parseDrawConfig = (raw: unknown) => drawConfigSchema.parse(raw);
export const parseShardConfig = (raw: unknown) => shardConfigSchema.parse(raw);
