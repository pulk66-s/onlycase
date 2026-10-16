-- CreateEnum
CREATE TYPE "BetaPointReason" AS ENUM ('FEEDBACK', 'FEATURE_ACCEPTED', 'FEATURE_SHIPPED');

-- CreateTable
CREATE TABLE "BetaPoint" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reason" "BetaPointReason" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BetaPoint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BetaPoint_userId_idx" ON "BetaPoint"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BetaPoint_reason_sourceId_key" ON "BetaPoint"("reason", "sourceId");

-- AddForeignKey
ALTER TABLE "BetaPoint" ADD CONSTRAINT "BetaPoint_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
