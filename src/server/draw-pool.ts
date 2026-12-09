import { parseDrawConfig, PITY_DISABLED, type DrawConfig } from "@/lib/draw/config";
import { parseTiers, type Tier } from "@/lib/rarity";
import { prisma, type Tx } from "./db";
import { isEnabled } from "./flags";

/**
 * Photos a draw leaves out (flag `excludeHiddenFromDraws`, off by default).
 *
 * While the flag is off, nothing changes: every released photo of the collection can be drawn, a hidden one included.
 * While it is on, a photo hidden by moderation (`hiddenAt`: a moderator, enough reports, an emergency takedown) or under
 * an active emergency takedown is never dealt by a new draw. The odds stay the published ones: the rarity is rolled exactly
 * as before, and the photo is then picked among the other photos of that rarity (a hidden photo only leaves its rarity's
 * share, so the odds per rarity shown on the case page stay exact). Each opening records the photos of its rarity it left
 * out (`Opening.excludedPhotoIds`), so the verification of the fair draw rebuilds the same pool (src/server/seeds.ts).
 *
 * A rarity the draw can reach with no photo left would make the draw impossible: rather than changing the published odds
 * or the pity promise, the drop can't be opened (CASE_UNAVAILABLE) until a moderator restores a photo of that rarity.
 * Mirrored in Rust (rust/crates/economy/src/draw_pool.rs).
 */

type Db = Pick<Tx, "photo" | "takedown"> | typeof prisma;

/** Ids of the photos of a collection a draw must leave out; null while the flag is off (nothing is left out). */
export async function drawExclusions(db: Db, seriesId: string): Promise<Set<string> | null> {
  if (!(await isEnabled("excludeHiddenFromDraws"))) return null;
  const [hidden, takedowns] = await Promise.all([
    db.photo.findMany({ where: { seriesId, hiddenAt: { not: null } }, select: { id: true } }),
    db.takedown.findMany({ where: { targetType: "PHOTO", liftedAt: null }, select: { targetId: true } }),
  ]);
  return new Set([...hidden.map((p) => p.id), ...takedowns.map((t) => t.targetId)]);
}

/** Can the draw land on rarity `i`? Any rarity with a rate, and the top one while its pity can force it. */
export function reachable(cfg: DrawConfig, i: number): boolean {
  return cfg.rates[i] > 0 || (i === cfg.rates.length - 1 && cfg.pity.hard < PITY_DISABLED);
}

/** Keys of the rarities the draw can reach that have no drawable photo left (the drop can't be opened while any). */
export function emptyRarities(cfg: DrawConfig, tiers: readonly Tier[], photos: readonly { id: string; rarity: string }[], excluded: ReadonlySet<string> | null): string[] {
  return tiers
    .filter((t, i) => reachable(cfg, i) && !photos.some((p) => p.rarity === t.key && !excluded?.has(p.id)))
    .map((t) => t.key);
}

/**
 * Can a new opening of this case be dealt? Always while the flag is off; while it is on, not when a rarity the draw can
 * reach has no drawable photo left. Checked before a purchase is created, so nothing is charged for a drop that can't be
 * dealt; the dealing itself checks again (src/server/draw.ts).
 */
export async function caseOpenable(db: Pick<Tx, "photo" | "takedown">, kase: { seriesId: string; drawConfig: unknown; series: { rarities: unknown } }): Promise<boolean> {
  const excluded = await drawExclusions(db, kase.seriesId);
  if (!excluded) return true;
  const photos = await db.photo.findMany({ where: { seriesId: kase.seriesId, isBonus: false, pendingAt: null }, select: { id: true, rarity: true } });
  return emptyRarities(parseDrawConfig(kase.drawConfig), parseTiers(kase.series.rarities), photos, excluded).length === 0;
}
