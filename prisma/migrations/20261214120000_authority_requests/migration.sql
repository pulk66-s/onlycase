-- CreateEnum
CREATE TYPE "RequisitionStatus" AS ENUM ('RECEIVED', 'IN_PROGRESS', 'ANSWERED', 'CLOSED');

-- CreateEnum
CREATE TYPE "HoldEntity" AS ENUM ('USER', 'PHOTO', 'SERIES', 'MESSAGE', 'CONVERSATION', 'CONNECTION_LOGS', 'EMAIL');

-- CreateEnum
CREATE TYPE "TakedownTarget" AS ENUM ('PHOTO', 'SERIES', 'USER');

-- CreateEnum
CREATE TYPE "TakedownGround" AS ENUM ('CSAM', 'AUTHORITY_ORDER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ModerationActionType" ADD VALUE 'EMERGENCY_TAKEDOWN';
ALTER TYPE "ModerationActionType" ADD VALUE 'LIFT_TAKEDOWN';
ALTER TYPE "ModerationActionType" ADD VALUE 'PLACE_HOLD';
ALTER TYPE "ModerationActionType" ADD VALUE 'LIFT_HOLD';
ALTER TYPE "ModerationActionType" ADD VALUE 'RECORD_REQUISITION';
ALTER TYPE "ModerationActionType" ADD VALUE 'UPDATE_REQUISITION';
ALTER TYPE "ModerationActionType" ADD VALUE 'VIEW_REQUISITION';
ALTER TYPE "ModerationActionType" ADD VALUE 'EXPORT_REQUISITION';
ALTER TYPE "ModerationActionType" ADD VALUE 'VIEW_REQUISITION_FILE';
ALTER TYPE "ModerationActionType" ADD VALUE 'DEFER_ERASURE';
ALTER TYPE "ModerationActionType" ADD VALUE 'COMPLETE_ERASURE';

-- AlterTable
ALTER TABLE "Series" ADD COLUMN     "takenDownAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "erasureDeferredAt" TIMESTAMP(3),
ADD COLUMN     "takenDownAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Requisition" (
    "id" TEXT NOT NULL,
    "authority" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "subject" TEXT NOT NULL,
    "dataConcerned" TEXT NOT NULL,
    "requested" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "userIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "conversationIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "deadline" TIMESTAMP(3),
    "confidential" BOOLEAN NOT NULL DEFAULT false,
    "responseText" TEXT,
    "respondedAt" TIMESTAMP(3),
    "status" "RequisitionStatus" NOT NULL DEFAULT 'RECEIVED',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Requisition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RequisitionAttachment" (
    "id" TEXT NOT NULL,
    "requisitionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RequisitionAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RequisitionExport" (
    "id" TEXT NOT NULL,
    "requisitionId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RequisitionExport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LegalHold" (
    "id" TEXT NOT NULL,
    "entityType" "HoldEntity" NOT NULL,
    "entityId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "requisitionId" TEXT,
    "takedownId" TEXT,
    "createdById" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endedById" TEXT,
    "endNote" TEXT,

    CONSTRAINT "LegalHold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Takedown" (
    "id" TEXT NOT NULL,
    "targetType" "TakedownTarget" NOT NULL,
    "targetId" TEXT NOT NULL,
    "targetLabel" TEXT NOT NULL,
    "ground" "TakedownGround" NOT NULL,
    "requisitionId" TEXT,
    "facts" TEXT NOT NULL,
    "effects" JSONB NOT NULL DEFAULT '{}',
    "userId" TEXT,
    "statementId" TEXT,
    "confidential" BOOLEAN NOT NULL DEFAULT false,
    "confidentialReason" TEXT,
    "notifyAfter" TIMESTAMP(3),
    "notifyCondition" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liftedAt" TIMESTAMP(3),
    "liftedById" TEXT,
    "liftNote" TEXT,

    CONSTRAINT "Takedown_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Requisition_status_receivedAt_idx" ON "Requisition"("status", "receivedAt");

-- CreateIndex
CREATE INDEX "RequisitionAttachment_requisitionId_idx" ON "RequisitionAttachment"("requisitionId");

-- CreateIndex
CREATE INDEX "RequisitionExport_requisitionId_createdAt_idx" ON "RequisitionExport"("requisitionId", "createdAt");

-- CreateIndex
CREATE INDEX "LegalHold_entityType_entityId_endedAt_idx" ON "LegalHold"("entityType", "entityId", "endedAt");

-- CreateIndex
CREATE INDEX "LegalHold_endedAt_idx" ON "LegalHold"("endedAt");

-- CreateIndex
CREATE INDEX "Takedown_targetType_targetId_liftedAt_idx" ON "Takedown"("targetType", "targetId", "liftedAt");

-- CreateIndex
CREATE INDEX "Takedown_createdAt_idx" ON "Takedown"("createdAt");

-- AddForeignKey
ALTER TABLE "RequisitionAttachment" ADD CONSTRAINT "RequisitionAttachment_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "Requisition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequisitionExport" ADD CONSTRAINT "RequisitionExport_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "Requisition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LegalHold" ADD CONSTRAINT "LegalHold_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "Requisition"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LegalHold" ADD CONSTRAINT "LegalHold_takedownId_fkey" FOREIGN KEY ("takedownId") REFERENCES "Takedown"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Takedown" ADD CONSTRAINT "Takedown_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "Requisition"("id") ON DELETE SET NULL ON UPDATE CASCADE;

