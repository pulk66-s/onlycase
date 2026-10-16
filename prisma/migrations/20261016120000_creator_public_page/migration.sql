-- Public web page of a creator (/creators/<handle>), on by default, can be switched off from the studio.
ALTER TABLE "Creator" ADD COLUMN "publicPage" BOOLEAN NOT NULL DEFAULT true;
