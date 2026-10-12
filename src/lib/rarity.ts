import { z } from "zod";

/**
 * Raretés d'une collection : définies par le créateur (nom, couleur, éclats), ordonnées de la plus commune à la plus rare.
 * La position dans la liste est l'index utilisé par le moteur de tirage ; `key` est ce qui est stocké sur les photos et les ouvertures.
 */
export type Tier = { key: string; label: string; color: string; /** Éclats gagnés par doublon (fabriquer coûte 5×). */ shards: number };

export const MIN_TIERS = 2;
export const MAX_TIERS = 7;
export const CRAFT_FACTOR = 5;
export const SHARD_LADDER = [1, 3, 10, 30, 100, 300, 1000];
export const TIER_PALETTE = ["#9aa5b1", "#22c55e", "#3b82f6", "#a855f7", "#f5b301", "#ef4444", "#14b8a6"];

export const DEFAULT_TIERS: Tier[] = [
  { key: "COMMON", label: "Commune", color: "#9aa5b1", shards: 1 },
  { key: "UNCOMMON", label: "Peu commune", color: "#22c55e", shards: 3 },
  { key: "RARE", label: "Rare", color: "#3b82f6", shards: 10 },
  { key: "EPIC", label: "Épique", color: "#a855f7", shards: 30 },
  { key: "LEGENDARY", label: "Légendaire", color: "#f5b301", shards: 100 },
];

export const tierSchema = z.object({
  key: z.string().regex(/^[A-Za-z0-9_]{1,24}$/),
  label: z.string().trim().min(1).max(24),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  shards: z.int().min(1).max(10_000),
});
export const tiersSchema = z.array(tierSchema).min(MIN_TIERS).max(MAX_TIERS).refine(
  (t) => new Set(t.map((x) => x.key)).size === t.length && new Set(t.map((x) => x.label.toLowerCase())).size === t.length,
  { message: "Deux raretés ne peuvent pas porter le même nom." },
);
export const parseTiers = (raw: unknown): Tier[] => tiersSchema.parse(raw);

/** Niveau d'effets (0 = discret … 4 = légendaire) d'une rareté : la plus haute déclenche toujours les effets maximum. */
export const fxLevel = (index: number, count: number) => (count <= 1 ? 0 : Math.round((index * 4) / (count - 1)));

/** Économie des éclats déduite des raretés (stockée dans Series.shardConfig). */
export const shardConfigFromTiers = (tiers: readonly Tier[]) => ({
  perDuplicate: tiers.map((t) => t.shards),
  craftCost: tiers.map((t) => t.shards * CRAFT_FACTOR),
});

/** Taux par défaut pour n raretés : chaque palier est ~2,5× moins fréquent que le précédent, arrondis à 0,1 %. */
export function defaultRates(n: number): number[] {
  const w = Array.from({ length: n }, (_, i) => 0.4 ** i);
  const total = w.reduce((a, b) => a + b, 0);
  const pct = w.map((x) => Math.round((x / total) * 1000) / 10);
  pct[0] = Math.round((100 - pct.slice(1).reduce((a, b) => a + b, 0)) * 10) / 10;
  return pct.map((p) => p / 100);
}

/** Clé stable à partir d'un nom (« Super rare » → SUPER_RARE), unique parmi `taken`. */
export function tierKey(label: string, taken: readonly string[]): string {
  const base = label.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 20) || "RARETE";
  let key = base, i = 2;
  while (taken.includes(key)) key = `${base}_${i++}`;
  return key;
}

export type TierInfo = { key: string; label: string; color: string; level: number; index: number };

/** Infos d'affichage d'une rareté d'après sa clé (repli sur la plus commune si la clé est inconnue). */
export function tierInfo(tiers: readonly Tier[], key: string): TierInfo {
  const i = Math.max(0, tiers.findIndex((t) => t.key === key));
  const t = tiers[i];
  return { key: t.key, label: t.label, color: t.color, level: fxLevel(i, tiers.length), index: i };
}
