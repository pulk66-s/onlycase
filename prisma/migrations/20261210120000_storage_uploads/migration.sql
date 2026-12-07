-- Storage quota (flag storageQuota, src/server/storage-quota.ts). Additive: one new table, nothing else changes, so the
-- previous release runs unchanged on this schema (blue/green). No backfill: the table only counts the uploads made while
-- the flag is on; stored sizes are read from the disk and from existing columns.
CREATE TABLE "StorageUpload" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StorageUpload_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StorageUpload_userId_createdAt_idx" ON "StorageUpload"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "StorageUpload" ADD CONSTRAINT "StorageUpload_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
