-- Weekly newsletter (additive: the previous release keeps running on this schema during a blue/green switch).
CREATE TYPE "NewsletterStatus" AS ENUM ('DRAFT', 'SENT', 'SKIPPED');

ALTER TABLE "User" ADD COLUMN "newsletterOptOutAt" TIMESTAMP(3);
ALTER TABLE "Broadcast" ADD COLUMN "newsletter" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "Newsletter" (
    "id" TEXT NOT NULL,
    "week" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" "NewsletterStatus" NOT NULL DEFAULT 'DRAFT',
    "subject" TEXT NOT NULL,
    "intro" TEXT NOT NULL,
    "outro" TEXT NOT NULL,
    "items" JSONB NOT NULL DEFAULT '[]',
    "notifiedAt" TIMESTAMP(3),
    "broadcastId" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Newsletter_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Newsletter_week_key" ON "Newsletter"("week");
