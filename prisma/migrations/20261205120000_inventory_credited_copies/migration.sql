-- Spare copies whose shards were already credited at draw time (flag shardsOnDecraftOnly, src/server/decraft.ts).
-- Existing rows start at 0: every copy held today stays paid on decraft exactly as before.
ALTER TABLE "InventoryItem" ADD COLUMN "creditedCopies" INTEGER NOT NULL DEFAULT 0;
