-- A drop's own image (flag caseCovers). Additive: the previous release keeps running on this schema during a blue/green switch.
ALTER TABLE "Case" ADD COLUMN "coverKey" TEXT;
