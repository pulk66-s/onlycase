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
