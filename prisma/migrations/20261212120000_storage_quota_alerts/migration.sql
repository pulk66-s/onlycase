-- Storage quota alerts (flag storageQuota, src/server/storage-quota.ts). Additive: one new table, nothing else changes, so
-- the previous release runs unchanged on this schema (blue/green).
CREATE TABLE "StorageQuotaAlert" (
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StorageQuotaAlert_pkey" PRIMARY KEY ("userId","kind")
);

-- AddForeignKey
ALTER TABLE "StorageQuotaAlert" ADD CONSTRAINT "StorageQuotaAlert_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
