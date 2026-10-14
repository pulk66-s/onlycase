-- CreateEnum
CREATE TYPE "PurchaseKind" AS ENUM ('CASES', 'SUBSCRIPTION');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('INCOMPLETE', 'ACTIVE', 'ENDED');

-- AlterTable
ALTER TABLE "Purchase" ADD COLUMN     "kind" "PurchaseKind" NOT NULL DEFAULT 'CASES',
ADD COLUMN     "subscriptionId" TEXT;

-- CreateTable
CREATE TABLE "SubscriptionPlan" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "priceCents" INTEGER NOT NULL,
    "intervalDays" INTEGER NOT NULL,
    "casesPerInterval" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubscriptionPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'INCOMPLETE',
    "priceCents" INTEGER NOT NULL,
    "intervalDays" INTEGER NOT NULL,
    "casesPerInterval" INTEGER NOT NULL,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "currentPeriodStart" TIMESTAMP(3),
    "currentPeriodEnd" TIMESTAMP(3),
    "credits" INTEGER NOT NULL DEFAULT 0,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SubscriptionPlan_creatorId_idx" ON "SubscriptionPlan"("creatorId");

-- CreateIndex
CREATE INDEX "Subscription_status_currentPeriodEnd_idx" ON "Subscription"("status", "currentPeriodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_userId_planId_key" ON "Subscription"("userId", "planId");

-- CreateIndex
CREATE INDEX "Purchase_subscriptionId_idx" ON "Purchase"("subscriptionId");

-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionPlan" ADD CONSTRAINT "SubscriptionPlan_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionPlan" ADD CONSTRAINT "SubscriptionPlan_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "Case"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "SubscriptionPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Added by hand: a subscription can never spend more openings than it was credited.
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_credits_check" CHECK ("credits" >= 0);

-- Openings redeemed from a subscription are free (amount 0) and open 1 to 10 cases at once; a billing period credits 1 to 30 cases.
ALTER TABLE "Purchase" DROP CONSTRAINT "Purchase_quantity_check";
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_quantity_check" CHECK (
  ("kind" = 'CASES' AND ("quantity" IN (1, 10) OR ("provider" = 'subscription' AND "quantity" BETWEEN 1 AND 10)))
  OR ("kind" = 'SUBSCRIPTION' AND "quantity" BETWEEN 1 AND 30)
);
ALTER TABLE "Purchase" DROP CONSTRAINT "Purchase_amount_check";
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_amount_check" CHECK (
  "amountCents" > 0 OR ("provider" IN ('shards', 'subscription') AND "kind" = 'CASES' AND "amountCents" = 0)
);
-- A billing period and a redeemed opening always point to their subscription.
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_subscription_check" CHECK (
  ("kind" <> 'SUBSCRIPTION' AND "provider" <> 'subscription') OR "subscriptionId" IS NOT NULL
);
