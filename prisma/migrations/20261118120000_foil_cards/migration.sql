-- DropIndex
DROP INDEX "TradeItem_tradeId_photoId_key";

-- AlterTable
ALTER TABLE "InventoryItem" ADD COLUMN     "foils" INTEGER NOT NULL DEFAULT 0;

-- Foil copies are a subset of the copies.
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_foils_check" CHECK ("foils" >= 0 AND "foils" <= "quantity");

-- AlterTable
ALTER TABLE "Opening" ADD COLUMN     "foil" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "foilChance" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "TradeItem" ADD COLUMN     "foil" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "TradeItem_tradeId_photoId_foil_key" ON "TradeItem"("tradeId", "photoId", "foil");
