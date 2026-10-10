-- AlterTable
ALTER TABLE "Creator" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "bio" TEXT;

-- AlterTable
ALTER TABLE "Series" ADD COLUMN     "coverKey" TEXT,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "rightsAttestedAt" TIMESTAMP(3);

