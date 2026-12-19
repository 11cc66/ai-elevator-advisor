-- Forward-only expansion for the synthetic old-building screening/comparison R1:
-- - maxStops separates actual stops from floor count.
-- - wheelchair-access support and source stay nullable so historic rows remain unknown.
-- - explicit price components/scope/conflict preserve total-budget uncertainty.
-- No backfill is performed: existing rows remain unknown/unsourced until reviewed.
ALTER TABLE "product_specification"
  ADD COLUMN "maxStops" INTEGER,
  ADD COLUMN "supportsWheelchairAccess" BOOLEAN,
  ADD COLUMN "wheelchairAccessSourceReference" VARCHAR(500);

ALTER TABLE "product_price"
  ADD COLUMN "equipmentPriceAmount" INTEGER,
  ADD COLUMN "installationFeeAmount" INTEGER,
  ADD COLUMN "wholeItemPriceAmount" INTEGER,
  ADD COLUMN "conflictingWholeItemPriceAmount" INTEGER,
  ADD COLUMN "priceScope" VARCHAR(50),
  ADD COLUMN "priceEvidenceConflict" BOOLEAN NOT NULL DEFAULT false;
