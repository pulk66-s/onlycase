import type { TFunction } from "@/i18n/translate";

/**
 * How screens talk about a duplicate. While `shardsOnDecraftOnly` is off (or `decraft` is), a duplicate credits its
 * shards at draw time (`shardsGained`) and the screen says « Doublon · +n ✦ ». While both are on, a duplicate that
 * decraft can take credits nothing and the answer carries `decraftValue` instead: the screen says the duplicate can be
 * turned into shards, for that value. A copy decraft can never take (a foil duplicate when a foil is already held)
 * still credits at draw time, so it keeps « +n ✦ ». The server reads the flags once per opening, so the labels follow
 * the answer, never the flags seen by the browser.
 */
export type DrawnCopy = { isNew: boolean; foil?: boolean; shardsGained: number; decraftValue?: number };

/** Shards a duplicate is worth: credited by the draw, or given when it is decrafted (`decraftValue`). */
export const duplicateValue = (o: DrawnCopy): number => o.decraftValue ?? o.shardsGained;

/** The duplicate earned nothing at draw time: its shards come when a copy of it is decrafted. */
export const paidOnDecraft = (o: DrawnCopy): boolean => !o.isNew && o.decraftValue !== undefined;

/**
 * The opening screen may offer to decraft this duplicate: always when its shards come on decraft (even a foil: decraft
 * then takes a regular copy, which became spare); otherwise only a regular copy (a foil is never decrafted), as before.
 */
export const decraftableFromOpening = (o: DrawnCopy): boolean => !o.isNew && (paidOnDecraft(o) || !o.foil);

/**
 * Themes and history lines: `withShards(n)` when the draw credited n > 0 shards, `bare` otherwise, so a duplicate
 * whose shards come on decraft never reads « +0 ».
 */
export const creditedOr = (o: { shardsGained: number }, withShards: (n: number) => string, bare: string): string =>
  o.shardsGained > 0 ? withShards(o.shardsGained) : bare;

/**
 * Badge of a single duplicate. `shown` is the count-up value while the shards credited by the draw roll in.
 * `decraft`: the decraft feature is on in the browser (otherwise the screen does not offer to turn anything into shards).
 */
export function duplicateBadge(o: DrawnCopy, t: TFunction, decraft: boolean, shown = o.shardsGained): string {
  if (!paidOnDecraft(o)) return t("Duplicate · +{n} ✦", { n: shown });
  if (!decraft) return t("Duplicate photo");
  return t("Duplicate · turn it into shards (+{n} ✦)", { n: duplicateValue(o) });
}

/** Tag of a duplicate on its mini card of a ×10. */
export function duplicateTag(o: DrawnCopy, t: TFunction): string {
  return paidOnDecraft(o) ? t("DUPLICATE") : `+${o.shardsGained}✦`;
}

/**
 * Recap badge of the duplicates of a ×10 whose shards come on decraft (null when there are none, or when decrafting
 * is off). The shards credited at draw time are counted up separately (unchanged).
 */
export function decraftRecap(ops: DrawnCopy[], t: TFunction, decraft: boolean): string | null {
  const dups = ops.filter(paidOnDecraft);
  if (!decraft || dups.length === 0) return null;
  const n = dups.reduce((a, o) => a + duplicateValue(o), 0);
  return dups.length === 1
    ? t("1 duplicate · turn it into shards (+{n} ✦)", { n })
    : t("{count} duplicates · turn them into shards (+{n} ✦)", { count: dups.length, n });
}

/**
 * What the first-duplicate tip says about an opening (null without a duplicate): the shards its duplicates are worth
 * once decrafted when some are paid on decraft (only those: a copy credited at draw time is not « worth » more), or
 * else the shards its duplicates gave at draw time.
 */
export function duplicateTip(ops: DrawnCopy[]): { shards: number; onDecraft: boolean } | null {
  const dups = ops.filter((o) => !o.isNew);
  if (dups.length === 0) return null;
  const onDecraft = dups.filter(paidOnDecraft);
  return onDecraft.length > 0
    ? { shards: onDecraft.reduce((a, o) => a + duplicateValue(o), 0), onDecraft: true }
    : { shards: dups.reduce((a, o) => a + o.shardsGained, 0), onDecraft: false };
}

/** Line of the first-duplicate tip: what the duplicates of that opening gave, or are worth once decrafted. */
export function duplicateTipLine(shards: number, onDecraft: boolean, t: TFunction): string {
  if (onDecraft) {
    return shards === 1
      ? t("Your duplicate is worth {n} shard ✦ once you turn it into shards, right after the opening or from Collection.", { n: shards })
      : t("Your duplicates are worth {n} shards ✦ once you turn them into shards, right after the opening or from Collection.", { n: shards });
  }
  return shards === 1 ? t("Your duplicate gave you {n} shard ✦.", { n: shards }) : t("Your duplicates gave you {n} shards ✦.", { n: shards });
}
