-- Shards now craft cases (a free opening) instead of single photos.
-- A crafted case is recorded as a Purchase with provider 'shards' and amount 0; every other purchase must still be paid.
ALTER TABLE "Purchase" DROP CONSTRAINT "Purchase_amount_check";
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_amount_check"
  CHECK ("amountCents" > 0 OR ("provider" = 'shards' AND "amountCents" = 0));
