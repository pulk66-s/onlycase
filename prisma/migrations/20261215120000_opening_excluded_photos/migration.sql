-- Photos of the drawn rarity left out of a draw because moderation had hidden them (flag excludeHiddenFromDraws).
-- Additive: existing openings get an empty list (nothing was left out).
ALTER TABLE "Opening" ADD COLUMN "excludedPhotoIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
