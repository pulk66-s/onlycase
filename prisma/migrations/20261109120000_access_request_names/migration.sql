-- Access requests ask for first name, last name and wished username instead of a single "name or nickname".
ALTER TABLE "AccessRequest" ADD COLUMN "firstName" TEXT, ADD COLUMN "lastName" TEXT NOT NULL DEFAULT '', ADD COLUMN "username" TEXT;
UPDATE "AccessRequest" SET "firstName" = "name";
ALTER TABLE "AccessRequest" ALTER COLUMN "firstName" SET NOT NULL, ALTER COLUMN "lastName" DROP DEFAULT, DROP COLUMN "name";
