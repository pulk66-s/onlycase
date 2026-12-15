-- Country of the member's sign-ins, for the rules by country (additive: the previous release keeps running on this schema
-- during a blue/green switch).
ALTER TABLE "User" ADD COLUMN "firstCountry" TEXT;
ALTER TABLE "User" ADD COLUMN "lastCountry" TEXT;
