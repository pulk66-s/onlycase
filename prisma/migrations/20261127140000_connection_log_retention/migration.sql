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

-- AddForeignKey
ALTER TABLE "ConnectionLog" ADD CONSTRAINT "ConnectionLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

