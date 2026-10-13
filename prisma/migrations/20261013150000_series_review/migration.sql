-- AlterEnum
ALTER TYPE "SeriesStatus" ADD VALUE 'IN_REVIEW';
ALTER TYPE "ModerationActionType" ADD VALUE 'APPROVE_SERIES';
ALTER TYPE "ModerationActionType" ADD VALUE 'REJECT_SERIES';

-- AlterTable
ALTER TABLE "Series" ADD COLUMN "reviewNote" TEXT;
