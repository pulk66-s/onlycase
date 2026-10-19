-- AlterEnum
ALTER TYPE "ModerationActionType" ADD VALUE 'APPROVE_PHOTO';
ALTER TYPE "ModerationActionType" ADD VALUE 'REJECT_PHOTO';

-- AlterTable
ALTER TABLE "Photo" ADD COLUMN "pendingAt" TIMESTAMP(3),
ADD COLUMN "releasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Existing photos entered the draw when they were created.
UPDATE "Photo" SET "releasedAt" = "createdAt";
