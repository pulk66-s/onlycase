-- Browser errors (flag clientErrors, src/server/client-errors.ts). Additive: one new table, nothing else changes, so the
-- previous release runs unchanged on this schema (blue/green).
CREATE TABLE "ClientError" (
    "id" SERIAL NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "frames" TEXT[],
    "path" TEXT NOT NULL,
    "browser" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "signedInCount" INTEGER NOT NULL DEFAULT 0,
    "firstSeen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientError_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientError_fingerprint_day_key" ON "ClientError"("fingerprint", "day");

-- CreateIndex
CREATE INDEX "ClientError_lastSeen_idx" ON "ClientError"("lastSeen");
