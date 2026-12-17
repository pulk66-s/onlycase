-- Age verification of members at a provider (AGE_VERIFICATION=didit), and the monthly budget of paid verification providers.
-- Additive: the previous release keeps running on this schema during a blue/green switch.

-- CreateTable
CREATE TABLE "AgeCheckSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "status" "KycStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgeCheckSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderUsage" (
    "provider" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "spentCents" INTEGER NOT NULL DEFAULT 0,
    "sessions" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderUsage_pkey" PRIMARY KEY ("provider","month")
);

-- CreateIndex
CREATE INDEX "AgeCheckSession_userId_createdAt_idx" ON "AgeCheckSession"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AgeCheckSession_provider_externalId_key" ON "AgeCheckSession"("provider", "externalId");

-- AddForeignKey
ALTER TABLE "AgeCheckSession" ADD CONSTRAINT "AgeCheckSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
