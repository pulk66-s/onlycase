import { z } from "./zod";

/**
 * Rarities of a collection: defined by the creator (name, color, shards), ordered from most common to rarest.
 * The position in the list is the index used by the draw engine; `key` is what is stored on photos and openings.
 */
export type Tier = { key: string; label: string; color: string; /** Shards earned per duplicate; spent to craft free case openings. */ shards: number };

export const MIN_TIERS = 2;
export const MAX_TIERS = 7;
/** Longest rarity name, in characters (the key derived from it stays at most 24). */
export const MAX_TIER_LABEL = 100;
export const SHARD_LADDER = [1, 3, 10, 30, 100, 300, 1000];
export const TIER_PALETTE = ["#9aa5b1", "#22c55e", "#3b82f6", "#a855f7", "#f5b301", "#ef4444", "#14b8a6"];

export const DEFAULT_TIERS: Tier[] = [
  { key: "COMMON", label: "Common", color: "#9aa5b1", shards: 1 },
  { key: "UNCOMMON", label: "Uncommon", color: "#22c55e", shards: 3 },
  { key: "RARE", label: "Rare", color: "#3b82f6", shards: 10 },
  { key: "EPIC", label: "Epic", color: "#a855f7", shards: 30 },
  { key: "LEGENDARY", label: "Legendary", color: "#f5b301", shards: 100 },
];

export const tierSchema = z.object({
  key: z.string().regex(/^[A-Za-z0-9_]{1,24}$/),
  label: z.string().trim().min(1).max(MAX_TIER_LABEL),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  shards: z.int().min(1).max(10_000),
});
export const tiersSchema = z.array(tierSchema).min(MIN_TIERS).max(MAX_TIERS).refine(
  (t) => new Set(t.map((x) => x.key)).size === t.length && new Set(t.map((x) => x.label.toLowerCase())).size === t.length,
  { message: "Two rarities cannot have the same name." },
);
export const parseTiers = (raw: unknown): Tier[] => tiersSchema.parse(raw);

/**
 * `parseTiers` for the readers that list many collections (search, creator pages, marketplace): one collection whose
 * stored rarities fail the schema is left out of the list instead of failing it whole (2026-12-08: one demo label over
 * the limit broke the search and every creator page). It is logged as `[bad-rarities]`, which the monitor's
 * journal_errors check counts, so the bad row is still reported. `where` names the collection (never personal data).
 */
export function tiersOrNull(raw: unknown, where: string): Tier[] | null {
  const r = tiersSchema.safeParse(raw);
  if (r.success) return r.data;
  console.error(`[bad-rarities] ${where}: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  return null;
}

/** Effects level (0 = subtle ... 4 = legendary) of a rarity: the highest always triggers the maximum effects. */
export const fxLevel = (index: number, count: number) => (count <= 1 ? 0 : Math.round((index * 4) / (count - 1)));

/** Shard economy derived from the rarities (stored in Series.shardConfig). */
export const shardConfigFromTiers = (tiers: readonly Tier[]) => ({
  perDuplicate: tiers.map((t) => t.shards),
});

/** Default rates for n rarities: each tier is ~2.5x less frequent than the previous one, rounded to 0.1%. */
export function defaultRates(n: number): number[] {
  const w = Array.from({ length: n }, (_, i) => 0.4 ** i);
  const total = w.reduce((a, b) => a + b, 0);
  const pct = w.map((x) => Math.round((x / total) * 1000) / 10);
  pct[0] = Math.round((100 - pct.slice(1).reduce((a, b) => a + b, 0)) * 10) / 10;
  return pct.map((p) => p / 100);
}

/** Stable key from a name ("Super rare" -> SUPER_RARE), unique among `taken`. */
export function tierKey(label: string, taken: readonly string[]): string {
  const base = label.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 20) || "RARITY";
  let key = base, i = 2;
  while (taken.includes(key)) key = `${base}_${i++}`;
  return key;
}

export type TierInfo = { key: string; label: string; color: string; level: number; index: number };

/** Display info of a rarity from its key (falls back to the most common if the key is unknown). */
export function tierInfo(tiers: readonly Tier[], key: string): TierInfo {
  const i = Math.max(0, tiers.findIndex((t) => t.key === key));
  const t = tiers[i];
  return { key: t.key, label: t.label, color: t.color, level: fxLevel(i, tiers.length), index: i };
}
