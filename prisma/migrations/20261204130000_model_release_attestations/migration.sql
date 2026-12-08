-- Model releases: append-only history of every attestation of a person depicted (docs/MODEL_RELEASES.md).
-- CreateTable
CREATE TABLE "DepictedAttestation" (
    "id" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "isCreator" BOOLEAN NOT NULL,
    "adultAttested" BOOLEAN NOT NULL,
    "consentAttested" BOOLEAN NOT NULL,
    "attestationVersion" TEXT NOT NULL,
    "attestedAt" TIMESTAMP(3) NOT NULL,
    "attestedById" TEXT NOT NULL,

    CONSTRAINT "DepictedAttestation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DepictedAttestation_personId_attestedAt_idx" ON "DepictedAttestation"("personId", "attestedAt");

-- CreateIndex
CREATE INDEX "DepictedAttestation_seriesId_attestedAt_idx" ON "DepictedAttestation"("seriesId", "attestedAt");

-- AddForeignKey
ALTER TABLE "DepictedAttestation" ADD CONSTRAINT "DepictedAttestation_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "Series"("id") ON DELETE CASCADE ON UPDATE CASCADE;

