-- AlterTable
ALTER TABLE "User" ADD COLUMN "termsVersion" TEXT;

-- Existing accounts accepted the texts as they stood on 2026-10-10.
UPDATE "User" SET "termsVersion" = '2026-10-10' WHERE "termsAcceptedAt" IS NOT NULL;
