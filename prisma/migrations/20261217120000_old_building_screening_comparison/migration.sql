-- Forward-only expansion for the synthetic old-building screening/comparison R1:
-- - maxStops separates actual stops from floor count.
-- - explicit price components/scope/conflict preserve total-budget uncertainty.
-- No backfill is performed: existing rows remain unknown/unsourced until reviewed.
ALTER TABLE "product_specification"
  ADD COLUMN "maxStops" INTEGER;

ALTER TABLE "product_price"
  ADD COLUMN "equipmentPriceAmount" INTEGER,
  ADD COLUMN "installationFeeAmount" INTEGER,
  ADD COLUMN "wholeItemPriceAmount" INTEGER,
  ADD COLUMN "priceScope" VARCHAR(50),
  ADD COLUMN "priceEvidenceConflict" BOOLEAN NOT NULL DEFAULT false;
