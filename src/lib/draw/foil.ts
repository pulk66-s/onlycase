/**
 * Foil cards: any draw can give the shiny version of its photo. The roll is the third number of the fair draw
 * (HMAC bytes 8-11), independent of the rarity and the photo, so a foil is as verifiable as the rest of the draw.
 */

/** One draw in 20 is foil, whatever the rarity. */
export const FOIL_CHANCE = 0.05;

export const isFoil = (u3: number, chance: number) => u3 < chance;

/** Copies a member can give away or decraft without losing the photo: they keep at least one copy, and every foil. */
export const spareRegular = (quantity: number, foils: number) => Math.max(0, quantity - Math.max(1, foils));
/** Foil copies a member can give away: they still keep one copy of the photo. */
export const spareFoils = (quantity: number, foils: number) => (quantity >= 2 ? Math.min(foils, quantity - 1) : 0);

/**
 * Copies already paid at draw time (`InventoryItem.creditedCopies`, flag `shardsOnDecraftOnly`). With the flag on, a
 * duplicate that decraft can take credits nothing when drawn and is paid when decrafted; one it can never take (a foil
 * drawn while a foil is held) credits at once and is counted in `creditedCopies`. A trade can make such a foil
 * decraftable for its new owner (holding no foil, they keep the foil and a regular copy turns spare), so the count
 * travels with it:
 * - a holding has `quantity - 1` spare copies, `creditedCopies` of them already paid;
 * - copies leave paid ones last when the copy is regular (decraft, a traded regular copy: never credited at draw time)
 *   and paid ones first when it is a foil (the copies credited at draw time are foils): `creditedLeft`;
 * - the receiver adds what the copy carried, unless it is their first copy (kept for good, so never paid again);
 * - decrafting `n` copies pays only for those not already paid: `n - (credited before - credited after)`.
 * No trade ever adds to the unpaid spares of the two members together, so a copy is never paid twice, however it
 * travels. While the flag is off the count is still kept up to date (it only moves once the flag was on), and every
 * decrafted copy pays, as before.
 */
export function creditedLeft(credited: number, quantityLeft: number, foilMoved = false): number {
  return Math.min(foilMoved ? Math.max(0, credited - 1) : credited, Math.max(0, quantityLeft - 1));
}

/** Spare copies of a holding whose decraft gives nothing (already paid at draw time; the unpaid ones go first). */
export const paidSpares = (quantity: number, foils: number, credited: number) =>
  Math.max(0, spareRegular(quantity, foils) - Math.max(0, quantity - 1 - credited));

