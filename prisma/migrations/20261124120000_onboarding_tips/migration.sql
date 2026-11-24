-- Onboarding tips (src/lib/tips.ts): which tips each member has seen, and whether they turned them off.
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "tipsOff" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "tipsSeen" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Members who signed up before the tips existed have already found their way: they start with every tip seen, welcome
-- included, so switching the `onboardingTips` flag on does not flood them. « Revoir toutes les astuces » replays them.
UPDATE "User" SET "tipsSeen" = ARRAY['welcome', 'explore', 'case', 'collection', 'duplicate', 'profile']::TEXT[];
