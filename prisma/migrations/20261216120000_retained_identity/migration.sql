-- Identity of closed accounts kept encrypted (flag retainDeletedIdentity, src/server/identity-retention.ts). Additive: one
-- new table and one new value of the journal's action enum, nothing else changes, so the previous release runs unchanged on
-- this schema (blue/green).
-- AlterEnum
ALTER TYPE "ModerationActionType" ADD VALUE 'IDENTITY_REVEAL';

-- CreateTable
CREATE TABLE "RetainedIdentity" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL,
    "keyId" TEXT NOT NULL,
    "ciphertext" BYTEA NOT NULL,

    CONSTRAINT "RetainedIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RetainedIdentity_userId_key" ON "RetainedIdentity"("userId");

-- CreateIndex
CREATE INDEX "RetainedIdentity_deletedAt_idx" ON "RetainedIdentity"("deletedAt");
