import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(process.cwd(), "../..");
const operationsDirectory = path.join(
  repositoryRoot,
  "docs/operations/sales-handoff-persistent-binding-r1",
);

function readOperation(name: string): string {
  return fs.readFileSync(path.join(operationsDirectory, name), "utf8");
}

describe("Phase 3.5 legacy upgrade preflight", () => {
  it("rejects non-empty legacy file history before migration 11", () => {
    const source = readOperation("00a-legacy-data-preflight.sql");

    expect(source).toContain("public.file_version");
    expect(source).toContain("public.file_upload_intent");
    expect(source).toContain(
      "legacy file history requires an approved Intent/FileVersion backfill",
    );
    expect(source).toContain("USING ERRCODE = '23514'");
  });

  it("splits pre-migration and post-migration ownership", () => {
    const pre = readOperation("02-database-ownership.sql");
    const post = readOperation(
      "02b-database-ownership-post-migration.sql",
    );

    expect(pre).toContain("expected_legacy_owner");
    expect(pre).toContain("transfer_existing_objects");
    expect(pre).toContain(
      'ALTER SCHEMA public OWNER TO "elevator_owner"',
    );
    expect(post).toContain("expected_migration_count");
    expect(post).toContain(
      'sales_handoff_project_context_key',
    );
    expect(post).toContain("requirementProjectId");
  });

  it("formalizes legacy pg-boss owner transfer without data cleanup", () => {
    const source = readOperation("09a-legacy-pgboss-ownership.sql");

    expect(source).toContain("expected_pgboss_schema");
    expect(source).toContain("expected_legacy_owner");
    expect(source).toContain(
      'ALTER SCHEMA %I OWNER TO "elevator_pgboss_owner"',
    );
    expect(source).not.toMatch(/\bDELETE\b|\bTRUNCATE\b|\bDROP\b/);
  });

  it("separates pre-bootstrap and post-bootstrap verification", () => {
    const shared = readOperation(
      "11-pgboss-installation-verification.sql",
    );
    const pre = readOperation(
      "11a-pgboss-pre-bootstrap-verification.sql",
    );
    const post = readOperation(
      "11b-pgboss-post-bootstrap-verification.sql",
    );

    expect(shared).toContain(
      "sales_upgrade.pgboss_verification_phase",
    );
    expect(shared).toContain(
      "v_phase = 'post' AND to_regclass('pgboss.version') IS NOT NULL",
    );
    expect(pre).toContain("pgboss_verification_phase pre");
    expect(post).toContain("pgboss_verification_phase post");
  });

  it("checks cluster-wide dependencies before disabling the legacy role", () => {
    const source = readOperation("00b-cluster-old-role-preflight.sql");
    const runbook = readOperation("FORMAL_SWITCH_RUNBOOK.md");

    expect(source).toContain("expected_cluster_id");
    expect(source).toContain("expected_database_oid");
    expect(source).toContain("pg_shdepend");
    expect(source).toContain("pg_auth_members");
    expect(source).toContain("pg_stat_activity");
    expect(source).toContain("prepared transactions exist anywhere in the cluster");
    expect(runbook).toContain("cluster-wide");
    expect(runbook).toContain("pg_dumpall --globals-only");
    expect(runbook).toContain("second database");
  });

  it("requires the acceptance seed marker to pre-exist", () => {
    const source = fs.readFileSync(
      path.join(
        repositoryRoot,
        "apps/web/scripts/test-db/seed.ts",
      ),
      "utf8",
    );

    expect(source).toContain("requireExistingMarker");
    expect(source).toContain(
      "TEST_DATABASE_MARKER_MISSING_OR_INVALID",
    );
    expect(source).toContain("LIMIT 2");
  });

  it("keeps the isolated HTTP fixture outside the application patch", () => {
    expect(
      fs.existsSync(
        path.join(
          repositoryRoot,
          "apps/web/scripts/r5v6r1-http-fixture.ts",
        ),
      ),
    ).toBe(false);
  });
});
