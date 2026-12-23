import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../..");
const migration = readFileSync(
  path.join(
    root,
    "prisma/migrations/20261221120000_product_model_configuration/migration.sql",
  ),
  "utf8",
);
const schema = readFileSync(
  path.join(root, "prisma/schema.prisma"),
  "utf8",
);

describe("same-model multi-configuration migration", () => {
  it("expands product_model with an explicit immutable configuration identity", () => {
    expect(schema).toContain(
      'configurationCode   String                    @db.VarChar(120)',
    );
    expect(schema).toContain(
      "@@unique([brandId, modelCode, configurationCode])",
    );
    expect(migration).toContain(
      'ADD COLUMN "configurationCode" VARCHAR(120)',
    );
    expect(migration).toContain(
      'ADD CONSTRAINT "product_model_configurationCode_nonempty_check"',
    );
    expect(migration).toContain(
      'CHECK (char_length(btrim("configurationCode")) > 0)',
    );
  });

  it("keeps legacy rows readable with an explicit non-speculative marker", () => {
    expect(migration).toContain('UPDATE "product_model"');
    expect(migration).toContain(
      `SET "configurationCode" = 'LEGACY-DEFAULT'`,
    );
    expect(migration).toContain(
      'ALTER COLUMN "configurationCode" SET NOT NULL',
    );
    expect(migration).not.toMatch(
      /"capacityKg"|"speedMps"|"maxFloors"|"maxStops"|"maxTravelM"|"shaftWidthMm"|"shaftDepthMm"|"pitDepthMm"|"overheadMm"/,
    );
    expect(migration).not.toMatch(
      /UPDATE\s+"(?:product_specification|product_price|selection_run|selection_recommendation|audit_log)"/i,
    );
  });

  it("replaces the old brand/model uniqueness with brand/model/configuration uniqueness", () => {
    expect(migration).toContain(
      'DROP INDEX "product_model_brandId_modelCode_key"',
    );
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "product_model_brandId_modelCode_configurationCode_key"',
    );
    expect(migration).toContain(
      'ON "product_model"("brandId", "modelCode", "configurationCode")',
    );
  });

  it("runs the index swap in one explicit transaction and creates the new index before dropping the old one", () => {
    const beginIndex = migration.indexOf("\nBEGIN;\n");
    const addColumnIndex = migration.indexOf('ADD COLUMN "configurationCode"');
    const createNewIndex = migration.indexOf(
      'CREATE UNIQUE INDEX "product_model_brandId_modelCode_configurationCode_key"',
    );
    const dropOldIndex = migration.indexOf(
      'DROP INDEX "product_model_brandId_modelCode_key"',
    );
    const commitIndex = migration.indexOf("\nCOMMIT;\n");

    expect(migration.match(/\bBEGIN;/g)).toHaveLength(1);
    expect(migration.match(/\bCOMMIT;/g)).toHaveLength(1);
    expect(beginIndex).toBeGreaterThan(-1);
    expect(addColumnIndex).toBeGreaterThan(beginIndex);
    expect(createNewIndex).toBeGreaterThan(addColumnIndex);
    expect(dropOldIndex).toBeGreaterThan(createNewIndex);
    expect(commitIndex).toBeGreaterThan(dropOldIndex);
  });
});
