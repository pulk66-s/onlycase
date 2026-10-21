-- CreateTable
CREATE TABLE "SeriesReport" (
    "id" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "reason" "ReportReason" NOT NULL,
    "details" TEXT,
    "status" "ReportStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeriesReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SeriesReport_status_createdAt_idx" ON "SeriesReport"("status", "createdAt");

-- CreateIndex
CREATE INDEX "SeriesReport_seriesId_idx" ON "SeriesReport"("seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "SeriesReport_reporterId_seriesId_key" ON "SeriesReport"("reporterId", "seriesId");

-- AddForeignKey
ALTER TABLE "SeriesReport" ADD CONSTRAINT "SeriesReport_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeriesReport" ADD CONSTRAINT "SeriesReport_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "Series"("id") ON DELETE CASCADE ON UPDATE CASCADE;
