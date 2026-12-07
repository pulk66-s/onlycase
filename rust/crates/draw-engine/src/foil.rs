//! Foil cards: any draw can give the shiny version of its photo. The roll is the third number of the fair draw
//! (HMAC bytes 8-11), independent of the rarity and the photo, so a foil is as verifiable as the rest of the draw.
//! Port of `src/lib/draw/foil.ts`.

/// One draw in 20 is foil, whatever the rarity.
pub const FOIL_CHANCE: f64 = 0.05;

pub fn is_foil(u3: f64, chance: f64) -> bool {
    u3 < chance
}

/// Copies a member can give away or decraft without losing the photo: they keep at least one copy, and every foil.
pub fn spare_regular(quantity: i32, foils: i32) -> i32 {
    (quantity - foils.max(1)).max(0)
}

/// Foil copies a member can give away: they still keep one copy of the photo.
pub fn spare_foils(quantity: i32, foils: i32) -> i32 {
    if quantity >= 2 { foils.min(quantity - 1) } else { 0 }
}

/// Copies already paid at draw time (`InventoryItem.creditedCopies`, flag `shardsOnDecraftOnly`): what is left of them
/// once a holding is down to `quantity_left` copies (`creditedLeft`). A regular copy leaving (decraft, trade) takes the
/// unpaid copies first, a traded foil takes a paid one first (the copies credited at draw time are foils); never more
/// than the spare copies left. See `src/lib/draw/foil.ts` for the whole accounting.
pub fn credited_left(credited: i32, quantity_left: i32, foil_moved: bool) -> i32 {
    let kept = if foil_moved { (credited - 1).max(0) } else { credited };
    kept.min((quantity_left - 1).max(0))
}

/// Spare copies of a holding whose decraft gives nothing (already paid at draw time; the unpaid ones go first).
pub fn paid_spares(quantity: i32, foils: i32, credited: i32) -> i32 {
    (spare_regular(quantity, foils) - (quantity - 1 - credited).max(0)).max(0)
}
