-- Model releases (flag modelReleases, docs/MODEL_RELEASES.md): people depicted per collection, versioned attestation texts,
-- encrypted release files (data keys wrapped by MODEL_RELEASE_KEY) and the moderators' access log.
-- AlterEnum
ALTER TYPE "ModerationActionType" ADD VALUE 'VIEW_MODEL_RELEASE';

-- CreateTable
CREATE TABLE "DepictedPerson" (
    "id" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "isCreator" BOOLEAN NOT NULL DEFAULT false,
    "adultAttested" BOOLEAN NOT NULL,
    "consentAttested" BOOLEAN NOT NULL,
    "attestedAt" TIMESTAMP(3) NOT NULL,
    "attestationVersion" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DepictedPerson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReleaseAttestationText" (
    "version" TEXT NOT NULL,
    "textEn" TEXT NOT NULL,
    "textFr" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReleaseAttestationText_pkey" PRIMARY KEY ("version")
);

-- CreateTable
CREATE TABLE "ModelRelease" (
    "id" TEXT NOT NULL,
    "depictedPersonId" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "keyId" TEXT NOT NULL,
    "wrappedKey" BYTEA NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelRelease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReleaseAccessLog" (
    "id" TEXT NOT NULL,
    "releaseId" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReleaseAccessLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DepictedPerson_seriesId_idx" ON "DepictedPerson"("seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "ModelRelease_storageKey_key" ON "ModelRelease"("storageKey");

-- CreateIndex
CREATE INDEX "ModelRelease_depictedPersonId_idx" ON "ModelRelease"("depictedPersonId");

-- CreateIndex
CREATE INDEX "ModelRelease_keyId_idx" ON "ModelRelease"("keyId");

-- CreateIndex
CREATE INDEX "ReleaseAccessLog_releaseId_createdAt_idx" ON "ReleaseAccessLog"("releaseId", "createdAt");

-- AddForeignKey
ALTER TABLE "DepictedPerson" ADD CONSTRAINT "DepictedPerson_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "Series"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelRelease" ADD CONSTRAINT "ModelRelease_depictedPersonId_fkey" FOREIGN KEY ("depictedPersonId") REFERENCES "DepictedPerson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

