import type { TFunction } from "@/i18n/translate";

/**
 * How the opening screen talks about a duplicate. While `shardsOnDecraftOnly` is off, a duplicate credits its shards
 * at draw time (`shardsGained`) and the screen says « Doublon · +n ✦ ». While it is on, the draw credits nothing and the
 * answer carries `decraftValue` instead: the screen says the duplicate can be turned into shards, for that value. The
 * server reads the flag once per opening, so every draw of a ×10 follows the same rule.
 */
export type DrawnCopy = { isNew: boolean; foil?: boolean; shardsGained: number; decraftValue?: number };

/** Shards a duplicate is worth: credited by the draw (flag off), or given when it is decrafted (flag on). */
export const duplicateValue = (o: DrawnCopy): number => o.decraftValue ?? o.shardsGained;

/** The duplicate earned nothing at draw time: its shards come only when it is decrafted. */
export const paidOnDecraft = (o: DrawnCopy): boolean => !o.isNew && o.decraftValue !== undefined;

/**
 * Badge of a single duplicate. `shown` is the count-up value while the shards credited by the draw roll in (flag off).
 * `decraft`: the decraft feature is on (otherwise the screen does not offer to turn anything into shards).
 */
export function duplicateBadge(o: DrawnCopy, t: TFunction, decraft: boolean, shown = o.shardsGained): string {
  if (!paidOnDecraft(o)) return t("Duplicate · +{n} ✦", { n: shown });
  // A foil copy is never decrafted.
  if (!decraft || o.foil) return t("Duplicate photo");
  return t("Duplicate · turn it into shards (+{n} ✦)", { n: duplicateValue(o) });
}

/** Tag of a duplicate on its mini card of a ×10. */
export function duplicateTag(o: DrawnCopy, t: TFunction): string {
  return paidOnDecraft(o) ? t("DUPLICATE") : `+${o.shardsGained}✦`;
}

/**
 * Recap badge of the duplicates of a ×10 whose shards come only from decrafting (null when there are none, or when
 * decrafting is off). While the flag is off, the recap counts up the shards credited instead (unchanged).
 */
export function decraftRecap(ops: DrawnCopy[], t: TFunction, decraft: boolean): string | null {
  const dups = ops.filter((o) => paidOnDecraft(o) && !o.foil);
  if (!decraft || dups.length === 0) return null;
  const n = dups.reduce((a, o) => a + duplicateValue(o), 0);
  return dups.length === 1
    ? t("1 duplicate · turn it into shards (+{n} ✦)", { n })
    : t("{count} duplicates · turn them into shards (+{n} ✦)", { count: dups.length, n });
}

/** Line of the first-duplicate tip: what the duplicates of that opening gave (flag off), or are worth once decrafted (flag on). */
export function duplicateTipLine(shards: number, onDecraft: boolean, t: TFunction): string {
  if (onDecraft) {
    return shards === 1
      ? t("Your duplicate is worth {n} shard ✦ once you turn it into shards, right after the opening or from Collection.", { n: shards })
      : t("Your duplicates are worth {n} shards ✦ once you turn them into shards, right after the opening or from Collection.", { n: shards });
  }
  return shards === 1 ? t("Your duplicate gave you {n} shard ✦.", { n: shards }) : t("Your duplicates gave you {n} shards ✦.", { n: shards });
}
