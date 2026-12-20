-- Forward-only expansion for same-brand/same-model multiple configurations.
-- Existing product IDs, specification versions, price versions, audit logs and
-- selection snapshots are preserved. Legacy rows receive only the explicit
-- identity marker LEGACY-DEFAULT; no engineering parameters are inferred.
BEGIN;

ALTER TABLE "product_model"
  ADD COLUMN "configurationCode" VARCHAR(120);

UPDATE "product_model"
SET "configurationCode" = 'LEGACY-DEFAULT'
WHERE "configurationCode" IS NULL;

ALTER TABLE "product_model"
  ALTER COLUMN "configurationCode" SET NOT NULL;

ALTER TABLE "product_model"
  ADD CONSTRAINT "product_model_configurationCode_nonempty_check"
  CHECK (char_length(btrim("configurationCode")) > 0);

CREATE UNIQUE INDEX "product_model_brandId_modelCode_configurationCode_key"
  ON "product_model"("brandId", "modelCode", "configurationCode");

DROP INDEX "product_model_brandId_modelCode_key";

COMMIT;
