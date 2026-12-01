-- Card combat v1 (src/lib/combat/engine.ts): creator consent per collection, games against trainers, progress (badges, levels).
-- CreateEnum
CREATE TYPE "CombatStatus" AS ENUM ('ACTIVE', 'WON', 'LOST', 'DRAW', 'FORFEIT');

-- AlterTable
ALTER TABLE "Series" ADD COLUMN     "combatAllowedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CombatGame" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "trainerLevel" INTEGER NOT NULL,
    "rulesVersion" TEXT NOT NULL,
    "seedHash" TEXT NOT NULL,
    "decks" JSONB NOT NULL,
    "moves" JSONB NOT NULL DEFAULT '[]',
    "status" "CombatStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "CombatGame_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CombatProgress" (
    "userId" TEXT NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 1,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "played" INTEGER NOT NULL DEFAULT 0,
    "badges" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CombatProgress_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "CombatGame_userId_status_idx" ON "CombatGame"("userId", "status");

-- CreateIndex
CREATE INDEX "CombatGame_finishedAt_idx" ON "CombatGame"("finishedAt");

-- AddForeignKey
ALTER TABLE "CombatGame" ADD CONSTRAINT "CombatGame_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CombatProgress" ADD CONSTRAINT "CombatProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- CreateTable
CREATE TABLE "CombatConsent" (
    "id" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "allowed" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CombatConsent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CombatConsent_seriesId_createdAt_idx" ON "CombatConsent"("seriesId", "createdAt");

-- AddForeignKey
ALTER TABLE "CombatConsent" ADD CONSTRAINT "CombatConsent_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "Series"("id") ON DELETE CASCADE ON UPDATE CASCADE;

