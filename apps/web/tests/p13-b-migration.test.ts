import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const bMigrationPath = fileURLToPath(
  new URL(
    "../../../prisma/migrations/20261117140000_phase37_p13_lifecycle_initial_state_guard/migration.sql",
    import.meta.url,
  ),
);
const originalMigrationPath = fileURLToPath(
  new URL(
    "../../../prisma/migrations/20261117120000_phase37_p13_storage_lifecycle_schema/migration.sql",
    import.meta.url,
  ),
);

function normalizeSql(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function extractLifecycleGuard(sql: string): string {
  const match = sql.match(
    /CREATE OR REPLACE FUNCTION "p13_protect_storage_lifecycle"\(\)[\s\S]*?\$\$;/,
  );

  if (!match) {
    throw new Error("P13_LIFECYCLE_GUARD_FUNCTION_NOT_FOUND");
  }

  return match[0];
}

describe("P1-3 lifecycle initial-state guard migration", () => {
  it("preserves the original function except for the B initial-state guard", () => {
    const bFunction = extractLifecycleGuard(readFileSync(bMigrationPath, "utf8"));
    const originalFunction = extractLifecycleGuard(
      readFileSync(originalMigrationPath, "utf8"),
    );
    const bSql = normalizeSql(bFunction);
    const originalSql = normalizeSql(originalFunction);
    const preservedGuards = [
      "storage_object_lifecycle cannot be deleted",
      "storage lifecycle identity is immutable",
      "close attestation and lifecycle snapshot are immutable",
      "invalid storage lifecycle state transition",
      "ACTIVE lifecycle with FileVersion cannot leave ACTIVE",
      'PERFORM "p13_assert_staging_cleanup_attestation"(NEW)',
      'FROM "file_version" WHERE "storageKey" = OLD."storageKey"',
      "(OLD.state = 'STAGING_RESERVED' AND NEW.state = 'STAGING')",
      "(OLD.state = 'STAGING' AND NEW.state IN ('STAGING_READY', 'STAGING_ABANDONED'))",
      "(OLD.state = 'STAGING_READY' AND NEW.state IN ('DELETED', 'QUARANTINING', 'STAGING_ABANDONED'))",
      "(OLD.state = 'STAGING_ABANDONED' AND NEW.state IN ('QUARANTINING', 'DELETED'))",
      "(OLD.state = 'FINALIZING' AND NEW.state IN ('ACTIVE', 'QUARANTINING', 'FAILED_RETAINED'))",
      "(OLD.state = 'QUARANTINING' AND NEW.state IN ('QUARANTINED', 'FAILED_RETAINED'))",
      "(OLD.state = 'QUARANTINED' AND NEW.state IN ('PURGE_PENDING', 'RESTORING', 'FAILED_RETAINED'))",
      "(OLD.state = 'RESTORING' AND NEW.state IN ('ACTIVE', 'FAILED_RETAINED'))",
      "(OLD.state = 'PURGE_PENDING' AND NEW.state IN ('DELETED', 'FAILED_RETAINED'))",
    ];

    for (const guard of preservedGuards) {
      expect(originalSql).toContain(guard);
      expect(bSql).toContain(guard);
    }

    const insertStart = bSql.indexOf("IF TG_OP = 'INSERT' THEN");
    const insertReturn = bSql.indexOf("RETURN NEW;", insertStart);
    const identityGuard = bSql.indexOf(
      "IF NEW.id IS DISTINCT FROM OLD.id",
    );
    expect(insertStart).toBeGreaterThanOrEqual(0);
    expect(insertReturn).toBeGreaterThan(insertStart);
    expect(identityGuard).toBeGreaterThan(insertReturn);
  });

  it("runs A attestation before the B initial-state whitelist", () => {
    const sql = readFileSync(bMigrationPath, "utf8");
    const attestationIndex = sql.indexOf(
      'PERFORM "p13_assert_staging_cleanup_attestation"(NEW)',
    );
    const whitelistIndex = sql.indexOf('NEW."objectKind" IS NULL');

    expect(attestationIndex).toBeGreaterThan(-1);
    expect(whitelistIndex).toBeGreaterThan(attestationIndex);
  });

  it("fails closed for only the two approved ordinary initial states", () => {
    const sql = normalizeSql(readFileSync(bMigrationPath, "utf8"));

    expect(sql).toContain(
      `(NEW."objectKind" = 'STAGING' AND NEW.state = 'STAGING_RESERVED')`,
    );
    expect(sql).toContain(
      `(NEW."objectKind" = 'CANONICAL' AND NEW.state = 'FINALIZING')`,
    );
    expect(sql).toContain(`RAISE EXCEPTION 'invalid storage lifecycle initial state' USING ERRCODE = '23514'`);
  });

  it("does not contain unrelated or destructive DDL", () => {
    const sql = readFileSync(bMigrationPath, "utf8").replace(/--.*$/gm, "");
    const ddlStatements = sql.match(/\bCREATE\s+OR\s+REPLACE\s+FUNCTION\b/gi);

    expect(ddlStatements).toHaveLength(1);
    expect(sql).not.toMatch(
      /\b(?:DROP|TRUNCATE|GRANT|REVOKE|ALTER\s+TABLE|CREATE\s+TRIGGER|CREATE\s+CONSTRAINT\s+TRIGGER)\b/i,
    );
  });
});
