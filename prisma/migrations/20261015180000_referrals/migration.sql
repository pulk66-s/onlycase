-- AlterTable
ALTER TABLE "AccessRequest" ADD COLUMN     "referrerId" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "referralCode" TEXT,
ADD COLUMN     "referralCredits" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "referredById" TEXT;

-- CreateTable
CREATE TABLE "Referral" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "refereeId" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Referral_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Referral_refereeId_key" ON "Referral"("refereeId");

-- CreateIndex
CREATE INDEX "Referral_referrerId_createdAt_idx" ON "Referral"("referrerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "User_referralCode_key" ON "User"("referralCode");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_referredById_fkey" FOREIGN KEY ("referredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccessRequest" ADD CONSTRAINT "AccessRequest_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Referral" ADD CONSTRAINT "Referral_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Referral" ADD CONSTRAINT "Referral_refereeId_fkey" FOREIGN KEY ("refereeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Referral credits: openings redeemed for free with them (provider "referral"), any case, 1 to 10 at a time.
ALTER TABLE "Purchase" DROP CONSTRAINT "Purchase_amount_check";
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_amount_check" CHECK (
  "amountCents" > 0
  OR ("provider" IN ('shards', 'subscription', 'streak', 'referral') AND "kind" = 'CASES' AND "amountCents" = 0)
  OR ("provider" = 'free' AND "kind" = 'SUBSCRIPTION' AND "amountCents" = 0)
);
ALTER TABLE "Purchase" DROP CONSTRAINT "Purchase_quantity_check";
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_quantity_check" CHECK (
  ("kind" = 'CASES' AND ("quantity" IN (1, 10) OR ("provider" IN ('subscription', 'streak', 'referral') AND "quantity" BETWEEN 1 AND 10)))
  OR ("kind" = 'SUBSCRIPTION' AND "quantity" BETWEEN 1 AND 30)
);

ALTER TABLE "User" ADD CONSTRAINT "User_referral_check" CHECK ("referralCredits" >= 0 AND ("referredById" IS NULL OR "referredById" <> "id"));
ALTER TABLE "Referral" ADD CONSTRAINT "Referral_check" CHECK ("credits" > 0 AND "referrerId" <> "refereeId");
