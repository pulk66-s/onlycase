-- AlterEnum
ALTER TYPE "ModerationActionType" ADD VALUE 'RETENTION_PURGE';

-- CreateTable
CREATE TABLE "ConnectionLog" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT,
    "ip" TEXT NOT NULL,
    "userAgent" TEXT,
    "method" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "reason" TEXT,

    CONSTRAINT "ConnectionLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ConnectionLog_createdAt_idx" ON "ConnectionLog"("createdAt");

-- CreateIndex
CREATE INDEX "ConnectionLog_userId_createdAt_idx" ON "ConnectionLog"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ConnectionLog_ip_createdAt_idx" ON "ConnectionLog"("ip", "createdAt");

-- CreateIndex
CREATE INDEX "ApiToken_expiresAt_idx" ON "ApiToken"("expiresAt");

-- CreateIndex
CREATE INDEX "Conversation_lastMessageAt_idx" ON "Conversation"("lastMessageAt");

-- CreateIndex
CREATE INDEX "EmailToken_expiresAt_idx" ON "EmailToken"("expiresAt");

-- CreateIndex
CREATE INDEX "EmailToken_usedAt_idx" ON "EmailToken"("usedAt");

-- CreateIndex
CREATE INDEX "KycSession_status_updatedAt_idx" ON "KycSession"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "RateLimitHit_at_idx" ON "RateLimitHit"("at");

-- CreateIndex
CREATE INDEX "ServerSeed_revealedAt_idx" ON "ServerSeed"("revealedAt");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE INDEX "SpendAlert_createdAt_idx" ON "SpendAlert"("createdAt");

-- AddForeignKey
ALTER TABLE "ConnectionLog" ADD CONSTRAINT "ConnectionLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

