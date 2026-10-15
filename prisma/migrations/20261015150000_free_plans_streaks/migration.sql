-- AlterTable
ALTER TABLE "Purchase" ADD COLUMN     "streakRewardId" TEXT;

-- CreateTable
CREATE TABLE "StreakGoal" (
    "id" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "days" INTEGER NOT NULL,
    "rewardCases" INTEGER NOT NULL,
    "repeat" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StreakGoal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreatorStreak" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "current" INTEGER NOT NULL DEFAULT 0,
    "best" INTEGER NOT NULL DEFAULT 0,
    "lastDay" INTEGER NOT NULL,
    "runStartDay" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreatorStreak_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StreakReward" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "goalId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "runStartDay" INTEGER NOT NULL,
    "milestone" INTEGER NOT NULL,
    "cases" INTEGER NOT NULL,
    "credits" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StreakReward_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StreakGoal_creatorId_idx" ON "StreakGoal"("creatorId");

-- CreateIndex
CREATE INDEX "CreatorStreak_creatorId_lastDay_idx" ON "CreatorStreak"("creatorId", "lastDay");

-- CreateIndex
CREATE UNIQUE INDEX "CreatorStreak_userId_creatorId_key" ON "CreatorStreak"("userId", "creatorId");

-- CreateIndex
CREATE INDEX "StreakReward_userId_caseId_idx" ON "StreakReward"("userId", "caseId");

-- CreateIndex
CREATE UNIQUE INDEX "StreakReward_userId_goalId_runStartDay_milestone_key" ON "StreakReward"("userId", "goalId", "runStartDay", "milestone");

-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_streakRewardId_fkey" FOREIGN KEY ("streakRewardId") REFERENCES "StreakReward"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StreakGoal" ADD CONSTRAINT "StreakGoal_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StreakGoal" ADD CONSTRAINT "StreakGoal_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "Case"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorStreak" ADD CONSTRAINT "CreatorStreak_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreatorStreak" ADD CONSTRAINT "CreatorStreak_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "Creator"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StreakReward" ADD CONSTRAINT "StreakReward_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StreakReward" ADD CONSTRAINT "StreakReward_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "StreakGoal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StreakReward" ADD CONSTRAINT "StreakReward_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "Case"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Free plans: a subscription period of 0 € (provider "free"). Streak rewards: openings redeemed for free (provider "streak").
ALTER TABLE "Purchase" DROP CONSTRAINT "Purchase_amount_check";
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_amount_check" CHECK (
  "amountCents" > 0
  OR ("provider" IN ('shards', 'subscription', 'streak') AND "kind" = 'CASES' AND "amountCents" = 0)
  OR ("provider" = 'free' AND "kind" = 'SUBSCRIPTION' AND "amountCents" = 0)
);
ALTER TABLE "Purchase" DROP CONSTRAINT "Purchase_quantity_check";
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_quantity_check" CHECK (
  ("kind" = 'CASES' AND ("quantity" IN (1, 10) OR ("provider" IN ('subscription', 'streak') AND "quantity" BETWEEN 1 AND 10)))
  OR ("kind" = 'SUBSCRIPTION' AND "quantity" BETWEEN 1 AND 30)
);
-- An opening redeemed from a streak reward always points to it.
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_streak_check" CHECK ("provider" <> 'streak' OR "streakRewardId" IS NOT NULL);

ALTER TABLE "StreakGoal" ADD CONSTRAINT "StreakGoal_terms_check" CHECK ("days" BETWEEN 2 AND 365 AND "rewardCases" BETWEEN 1 AND 10);
ALTER TABLE "CreatorStreak" ADD CONSTRAINT "CreatorStreak_counts_check" CHECK ("current" >= 0 AND "best" >= "current");
ALTER TABLE "StreakReward" ADD CONSTRAINT "StreakReward_credits_check" CHECK ("credits" >= 0 AND "credits" <= "cases");
