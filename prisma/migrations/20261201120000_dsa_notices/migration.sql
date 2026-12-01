-- CreateEnum
CREATE TYPE "NoticeTarget" AS ENUM ('PHOTO', 'SERIES', 'CREATOR', 'MESSAGE');

-- CreateEnum
CREATE TYPE "NoticeReason" AS ENUM ('CHILD_SEXUAL_ABUSE', 'NON_CONSENSUAL_INTIMATE', 'HATE_OR_VIOLENCE', 'TERRORISM', 'INTELLECTUAL_PROPERTY', 'PRIVACY', 'SCAM_OR_FRAUD', 'OTHER_ILLEGAL');

-- CreateEnum
CREATE TYPE "NoticeStatus" AS ENUM ('OPEN', 'DECIDED');

-- CreateEnum
CREATE TYPE "DsaDecision" AS ENUM ('NO_ACTION', 'REMOVED', 'RESTRICTED', 'ACCOUNT_SUSPENDED');

-- CreateEnum
CREATE TYPE "DecisionGround" AS ENUM ('ILLEGAL', 'TERMS');

-- CreateEnum
CREATE TYPE "ComplaintStatus" AS ENUM ('OPEN', 'UPHELD', 'REVERSED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ModerationActionType" ADD VALUE 'RECEIVE_NOTICE';
ALTER TYPE "ModerationActionType" ADD VALUE 'DECIDE_NOTICE';
ALTER TYPE "ModerationActionType" ADD VALUE 'SEND_STATEMENT';
ALTER TYPE "ModerationActionType" ADD VALUE 'RECEIVE_COMPLAINT';
ALTER TYPE "ModerationActionType" ADD VALUE 'DECIDE_COMPLAINT';

-- CreateTable
CREATE TABLE "Notice" (
    "id" TEXT NOT NULL,
    "targetType" "NoticeTarget" NOT NULL,
    "targetId" TEXT NOT NULL,
    "targetLabel" TEXT NOT NULL,
    "excerpt" TEXT,
    "location" TEXT NOT NULL,
    "reason" "NoticeReason" NOT NULL,
    "explanation" TEXT NOT NULL,
    "notifierName" TEXT,
    "notifierEmail" TEXT,
    "notifierId" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "status" "NoticeStatus" NOT NULL DEFAULT 'OPEN',
    "decision" "DsaDecision",
    "decisionNote" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "appealTokenHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Statement" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "noticeId" TEXT,
    "decision" "DsaDecision" NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "targetLabel" TEXT NOT NULL,
    "ground" "DecisionGround" NOT NULL,
    "clause" TEXT NOT NULL,
    "facts" TEXT NOT NULL,
    "appealTokenHash" TEXT NOT NULL,
    "effects" JSONB NOT NULL DEFAULT '{}',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Statement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Complaint" (
    "id" TEXT NOT NULL,
    "statementId" TEXT,
    "noticeId" TEXT,
    "body" TEXT NOT NULL,
    "status" "ComplaintStatus" NOT NULL DEFAULT 'OPEN',
    "outcomeNote" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Complaint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Notice_appealTokenHash_key" ON "Notice"("appealTokenHash");

-- CreateIndex
CREATE INDEX "Notice_status_createdAt_idx" ON "Notice"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Statement_appealTokenHash_key" ON "Statement"("appealTokenHash");

-- CreateIndex
CREATE INDEX "Statement_userId_idx" ON "Statement"("userId");

-- CreateIndex
CREATE INDEX "Statement_createdAt_idx" ON "Statement"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Complaint_statementId_key" ON "Complaint"("statementId");

-- CreateIndex
CREATE UNIQUE INDEX "Complaint_noticeId_key" ON "Complaint"("noticeId");

-- CreateIndex
CREATE INDEX "Complaint_status_createdAt_idx" ON "Complaint"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "Notice" ADD CONSTRAINT "Notice_notifierId_fkey" FOREIGN KEY ("notifierId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Statement" ADD CONSTRAINT "Statement_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Statement" ADD CONSTRAINT "Statement_noticeId_fkey" FOREIGN KEY ("noticeId") REFERENCES "Notice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Complaint" ADD CONSTRAINT "Complaint_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "Statement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Complaint" ADD CONSTRAINT "Complaint_noticeId_fkey" FOREIGN KEY ("noticeId") REFERENCES "Notice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

