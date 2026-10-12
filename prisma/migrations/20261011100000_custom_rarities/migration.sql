-- Les raretés deviennent propres à chaque collection (nom, couleur, éclats), plus de liste fixe.
ALTER TABLE "Series" ADD COLUMN "rarities" JSONB;
UPDATE "Series" SET "rarities" = '[
  {"key":"COMMON","label":"Commune","color":"#9aa5b1","shards":1},
  {"key":"UNCOMMON","label":"Peu commune","color":"#22c55e","shards":3},
  {"key":"RARE","label":"Rare","color":"#3b82f6","shards":10},
  {"key":"EPIC","label":"Épique","color":"#a855f7","shards":30},
  {"key":"LEGENDARY","label":"Légendaire","color":"#f5b301","shards":100}
]'::jsonb;
ALTER TABLE "Series" ALTER COLUMN "rarities" SET NOT NULL;

ALTER TABLE "Photo" ALTER COLUMN "rarity" TYPE TEXT USING "rarity"::text;
ALTER TABLE "Opening" ALTER COLUMN "rarity" TYPE TEXT USING "rarity"::text;
DROP TYPE "Rarity";
