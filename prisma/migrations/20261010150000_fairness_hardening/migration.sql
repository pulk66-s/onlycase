-- AlterTable
ALTER TABLE "ServerSeed" ADD COLUMN     "clientSeed" TEXT,
ADD COLUMN     "salt" TEXT;

-- Les graines existantes gardent la graine client que l'utilisateur avait choisie.
UPDATE "ServerSeed" s SET "clientSeed" = u."clientSeed" FROM "User" u WHERE u."id" = s."userId";

-- AlterTable
ALTER TABLE "User" DROP COLUMN "clientSeed";
