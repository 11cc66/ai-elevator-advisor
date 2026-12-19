import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(process.cwd(), "../..");
const operationsDirectory = path.join(
  repositoryRoot,
  "docs/operations/sales-handoff-persistent-binding-r1",
);

function readRepositoryFile(relativePath: string): string {
  return fs.readFileSync(
    path.join(repositoryRoot, relativePath),
    "utf8",
  );
}

describe("formal Web runtime permissions", () => {
  it("keeps pg-boss DDL under the external non-runtime bootstrap", () => {
    const source = readRepositoryFile(
      "apps/web/src/server/jobs/file-recognition-queue.ts",
    );

    expect(source).toContain(
      'migrate: env.PGBOSS_MANAGED_EXTERNALLY !== "true"',
    );
    expect(source).toContain(
      'createSchema: env.PGBOSS_MANAGED_EXTERNALLY !== "true"',
    );
    expect(source).toContain(
      'supervise: env.PGBOSS_MANAGED_EXTERNALLY !== "true"',
    );
  });

  it("binds the Web LOGIN to the Web runtime group", () => {
    const bindings = fs.readFileSync(
      path.join(operationsDirectory, "03-login-role-bindings.sql"),
      "utf8",
    );

    expect(bindings).toContain(
      'GRANT "elevator_web_runtime_v2" TO "elevator_web_login_v2"',
    );
    expect(bindings).toMatch(
      /ALTER ROLE "elevator_web_login_v2"\s+SET role = 'elevator_web_runtime_v2'/,
    );
  });

  it("keeps direct sales table writes outside the Web runtime grants", () => {
    const acl = fs.readFileSync(
      path.join(operationsDirectory, "09-formal-runtime-acl.sql"),
      "utf8",
    );

    expect(acl).toContain(
      `REVOKE ALL ON public."sales_handoff", public."sales_follow_up_note"`,
    );
    const salesGrants = acl
      .split(";")
      .filter((statement) => /^\s*GRANT\b/i.test(statement))
      .filter((statement) =>
        /sales_handoff|sales_follow_up_note/.test(statement),
      );
    expect(salesGrants).toEqual([]);
  });

  it("grants exactly the ten final command functions to Web", () => {
    const contract = fs.readFileSync(
      path.join(operationsDirectory, "07-contract.sql"),
      "utf8",
    );
    const grantBlock = contract.match(
      /GRANT EXECUTE ON FUNCTION([\s\S]*?)TO "elevator_web_runtime_v2"/,
    )?.[1];

    expect(grantBlock).toBeDefined();
    expect(
      grantBlock?.match(/sales_command\.app_/g)?.length,
    ).toBe(10);
    expect(grantBlock).not.toContain(
      "app_update_selection_run_status_v3",
    );
  });

  it("separates the pg-boss installer from runtime roles", () => {
    const bindings = fs.readFileSync(
      path.join(operationsDirectory, "03-login-role-bindings.sql"),
      "utf8",
    );
    const acl = fs.readFileSync(
      path.join(operationsDirectory, "09-formal-runtime-acl.sql"),
      "utf8",
    );

    expect(bindings).toContain(
      'GRANT "elevator_pgboss_owner" TO "elevator_pgboss_installer_login_v2"',
    );
    expect(bindings).toContain(
      "ALTER ROLE \"elevator_pgboss_installer_login_v2\" NOLOGIN",
    );
    expect(acl).toContain(
      'AUTHORIZATION "elevator_pgboss_owner"',
    );
    expect(acl).toContain(
      'ALTER SCHEMA pgboss OWNER TO "elevator_pgboss_owner"',
    );
    expect(acl).not.toContain(
      'ALTER SCHEMA pgboss OWNER TO "elevator_maintenance_runtime_v2"',
    );
  });

  it("verifies empty and populated pg-boss states", () => {
    const verification = fs.readFileSync(
      path.join(operationsDirectory, "11-pgboss-installation-verification.sql"),
      "utf8",
    );
    const acl = fs.readFileSync(
      path.join(operationsDirectory, "09-formal-runtime-acl.sql"),
      "utf8",
    );

    expect(verification).toContain("WHEN to_regclass('pgboss.version') IS NULL");
    expect(verification).toContain("THEN 'EMPTY'");
    expect(verification).toContain("ELSE 'POPULATED'");
    expect(verification).toContain("pgboss default ACL is incomplete");
    expect(verification).toContain("pgboss default ACL exposes PUBLIC");
    expect(verification).toContain(
      "file-maintenance schedule is missing",
    );
    expect(acl).toMatch(
      /REVOKE EXECUTE ON FUNCTIONS\s+FROM PUBLIC/,
    );
    expect(acl).toMatch(
      /FOR ROLE "elevator_maintenance_runtime_v2" IN SCHEMA pgboss\s+REVOKE EXECUTE ON FUNCTIONS\s+FROM PUBLIC/,
    );
    expect(acl).toMatch(
      /FOR ROLE "elevator_pgboss_owner"\s+REVOKE EXECUTE ON FUNCTIONS\s+FROM PUBLIC/,
    );
    expect(acl).toContain(
      "Maintenance default ACL extends beyond pgboss",
    );
    expect(verification).toContain(
      "pgboss owner global function default ACL exposes PUBLIC",
    );
    expect(verification).toContain(
      "Maintenance default ACL remains outside pgboss",
    );
  });

  it("provides a transactional global default ACL function probe", () => {
    const probe = fs.readFileSync(
      path.join(
        operationsDirectory,
        "13-global-default-acl-probe.sql",
      ),
      "utf8",
    );

    expect(probe).toContain("BEGIN;");
    expect(probe).toContain(
      'SET LOCAL ROLE "elevator_pgboss_owner";',
    );
    expect(probe).toContain(
      "pgboss_global_acl_probe.no_public_execute_probe()",
    );
    expect(probe).toContain("pgboss.no_public_execute_probe()");
    expect(probe).toContain("GLOBAL_AND_SCHEMA_DEFAULT_ACL_PROBE_PASS");
    expect(probe).toContain("ROLLBACK;");
  });

  it("checks Web FileVersion updates as the four required column privileges", () => {
    const identity = fs.readFileSync(
      path.join(
        operationsDirectory,
        "10-runtime-identity-verification.sql",
      ),
      "utf8",
    );

    for (const column of [
      "integrityStatus",
      "lastIntegrityVerifiedAt",
      "recognitionStatus",
      "updatedAt",
    ]) {
      expect(identity).toMatch(
        new RegExp(
          `has_column_privilege\\(\\s+current_user,\\s+'public\\."file_version"',\\s+'${column}',\\s+'UPDATE'\\s+\\)`,
        ),
      );
    }
    expect(identity).toMatch(
      /has_table_privilege\(\s+current_user, 'public\."file_version"', 'UPDATE'\s+\)/,
    );
    expect(identity).toContain(
      "'Web FileVersion UPDATE column set mismatch: %'",
    );
  });

  it("grants only the File columns needed by the upload pointer CAS", () => {
    const acl = fs.readFileSync(
      path.join(operationsDirectory, "09-formal-runtime-acl.sql"),
      "utf8",
    );
    expect(acl).toMatch(
      /GRANT UPDATE \("currentVersionId", "updatedAt"\) ON public\."file"\s+TO "elevator_web_runtime_v2";/,
    );
    expect(acl).not.toMatch(
      /GRANT UPDATE ON public\."file"\s+TO "elevator_web_runtime_v2"/,
    );
  });

  it("verifies the File pointer grant as column privileges and rejects table-wide UPDATE", () => {
    const identity = fs.readFileSync(
      path.join(
        operationsDirectory,
        "10-runtime-identity-verification.sql",
      ),
      "utf8",
    );

    expect(identity).toMatch(
      /has_column_privilege\(\s+current_user,\s+'public\."file"',\s+'currentVersionId',\s+'UPDATE'\s+\)/,
    );
    expect(identity).toMatch(
      /has_column_privilege\(\s+current_user,\s+'public\."file"',\s+'updatedAt',\s+'UPDATE'\s+\)/,
    );
    expect(identity).toMatch(
      /has_table_privilege\(\s+current_user,\s+'public\."file"',\s+'UPDATE'\s+\)/,
    );
    expect(identity).toContain(
      "'Web File UPDATE column set mismatch: %'",
    );
  });

  it("lets Worker read lifecycle invariants without lifecycle write access", () => {
    const acl = fs.readFileSync(
      path.join(operationsDirectory, "09-formal-runtime-acl.sql"),
      "utf8",
    );
    const identity = fs.readFileSync(
      path.join(
        operationsDirectory,
        "10-runtime-identity-verification.sql",
      ),
      "utf8",
    );

    expect(acl).toMatch(
      /GRANT SELECT ON\s+public\."user",\s+public\."file",\s+public\."file_upload_intent",\s+public\."file_upload_attempt",\s+public\."storage_object_binding",\s+public\."storage_object_lifecycle",\s+public\."storage_object_operation"\s+TO "elevator_worker_runtime_v2";/,
    );
    for (const table of [
      "file_upload_intent",
      "file_upload_attempt",
      "storage_object_lifecycle",
      "storage_object_operation",
    ]) {
      expect(identity).toMatch(
        new RegExp(
          `NOT has_table_privilege\\(\\s+current_user,\\s+'public\\."${table}"',\\s+'SELECT'\\s+\\)`,
        ),
      );
    }
    expect(identity).toContain("has_any_column_privilege(");
    expect(identity).toMatch(
      /has_any_column_privilege\([\s\S]*?'INSERT'[\s\S]*?'UPDATE'/,
    );
    expect(identity).toMatch(
      /has_table_privilege\([\s\S]*?'DELETE'[\s\S]*?'TRUNCATE'/,
    );
    expect(identity).toContain(
      "'Worker retains write privileges on P1-3 tables: %'",
    );
  });

  it("allows Worker to append derived extraction fields only", () => {
    const acl = fs.readFileSync(
      path.join(operationsDirectory, "09-formal-runtime-acl.sql"),
      "utf8",
    );
    const upgrade = fs.readFileSync(
      path.join(
        operationsDirectory,
        "09d-worker-extraction-field-acl-upgrade.sql",
      ),
      "utf8",
    );

    expect(acl).toMatch(
      /GRANT INSERT ON\s+public\."extraction_text_block",\s+public\."extraction_field",\s+public\."file_security_event"\s+TO "elevator_worker_runtime_v2";/,
    );
    expect(upgrade).toContain("BEGIN;");
    expect(upgrade).toContain(
      'GRANT INSERT ON public."extraction_field"',
    );
    expect(upgrade).toContain("'INSERT'");
    expect(upgrade).toContain("'UPDATE'");
    expect(upgrade).toContain("'DELETE'");
    expect(upgrade).toContain("'TRUNCATE'");
    expect(upgrade).toContain("COMMIT;");
  });

  it("grants Web only the parent-field lock column for append-only reviews", () => {
    const acl = fs.readFileSync(
      path.join(operationsDirectory, "09-formal-runtime-acl.sql"),
      "utf8",
    );
    const upgrade = fs.readFileSync(
      path.join(
        operationsDirectory,
        "09e-field-review-lock-acl-upgrade.sql",
      ),
      "utf8",
    );

    expect(acl).toMatch(
      /GRANT UPDATE \("id"\) ON public\."extraction_field"\s+TO "elevator_web_runtime_v2";/,
    );
    expect(acl).not.toMatch(
      /GRANT UPDATE ON public\."extraction_field"\s+TO "elevator_web_runtime_v2"/,
    );
    expect(upgrade).toContain('GRANT UPDATE ("id")');
    expect(upgrade).toContain("has_column_privilege");
    expect(upgrade).toContain(
      "array_agg(a.attname::text ORDER BY a.attname)",
    );
    expect(upgrade).toContain(
      "v_web_update_columns IS DISTINCT FROM ARRAY['id']::text[]",
    );
    expect(upgrade).toContain(
      "v_worker_update_columns IS DISTINCT FROM ARRAY[]::text[]",
    );
    expect(upgrade).toContain(
      "'Web extraction_field UPDATE columns mismatch: %'",
    );
    expect(upgrade).toContain(
      "'Worker extraction_field UPDATE columns mismatch: %'",
    );
    expect(upgrade).toContain("'UPDATE'");
    expect(upgrade).toContain("'DELETE'");
    expect(upgrade).toContain("'TRUNCATE'");
    expect(upgrade).toContain("COMMIT;");
  });

  it("lets Maintenance read lifecycle invariants without changing them", () => {
    const acl = fs.readFileSync(
      path.join(operationsDirectory, "09-formal-runtime-acl.sql"),
      "utf8",
    );
    const identity = fs.readFileSync(
      path.join(
        operationsDirectory,
        "10-runtime-identity-verification.sql",
      ),
      "utf8",
    );

    expect(acl).toMatch(
      /GRANT SELECT ON\s+public\."file_upload_intent",\s+public\."file_upload_attempt",\s+public\."storage_object_binding",\s+public\."storage_object_lifecycle",\s+public\."storage_object_operation"\s+TO "elevator_maintenance_runtime_v2";/,
    );
    for (const table of [
      "file_upload_intent",
      "file_upload_attempt",
      "storage_object_binding",
      "storage_object_lifecycle",
      "storage_object_operation",
    ]) {
      expect(identity).toMatch(
        new RegExp(
          `NOT has_table_privilege\\(\\s+current_user,\\s+'public\\."${table}"',\\s+'SELECT'\\s+\\)`,
        ),
      );
    }
    expect(identity).toContain("has_any_column_privilege(");
    expect(identity).toMatch(
      /has_any_column_privilege\([\s\S]*?'INSERT'[\s\S]*?'UPDATE'/,
    );
    expect(identity).toMatch(
      /has_table_privilege\([\s\S]*?'DELETE'[\s\S]*?'TRUNCATE'/,
    );
    expect(identity).toContain(
      "'Maintenance retains write privileges on P1-3 tables: %'",
    );
  });

  it("provides a narrow idempotent ACL upgrade for existing formal roles", () => {
    const upgrade = readRepositoryFile(
      "docs/operations/sales-handoff-persistent-binding-r1/09b-formal-runtime-acl-upgrade.sql",
    );

    expect(upgrade).toContain("BEGIN;");
    expect(upgrade).toContain(
      'GRANT UPDATE ("currentVersionId", "updatedAt")',
    );
    expect(upgrade).toContain("ON public.\"file_version\"");
    expect(upgrade).toContain("REVOKE INSERT, UPDATE, DELETE, TRUNCATE");
    expect(upgrade).toContain(
      "'upgraded Web File UPDATE set is incorrect: %'",
    );
    expect(upgrade).toContain(
      "'lifecycle ACL upgrade mismatch for %: %'",
    );
    expect(upgrade).not.toMatch(
      /REVOKE ALL ON ALL TABLES IN SCHEMA public/,
    );
    expect(upgrade).not.toMatch(/GRANT EXECUTE ON FUNCTION/);
    expect(upgrade).toContain("COMMIT;");
  });

  it("provides a normalized effective-permission snapshot for upgrade comparison", () => {
    const snapshot = readRepositoryFile(
      "docs/operations/sales-handoff-persistent-binding-r1/09c-effective-runtime-acl-snapshot.sql",
    );

    for (const role of [
      "elevator_web_runtime_v2",
      "elevator_worker_runtime_v2",
      "elevator_maintenance_runtime_v2",
    ]) {
      expect(snapshot).toContain(role);
    }
    expect(snapshot).toContain("'SCHEMA' AS object_kind");
    expect(snapshot).toContain("'TABLE' AS object_kind");
    expect(snapshot).toContain("'SEQUENCE' AS object_kind");
    expect(snapshot).toContain("'COLUMN' AS object_kind");
    expect(snapshot).toContain("'FUNCTION' AS object_kind");
    expect(snapshot).toContain("'sales_command'");
  });

  it("keeps the Web pg-boss producer unregistered and delete-free", () => {
    const source = readRepositoryFile(
      "apps/web/src/server/jobs/file-recognition-queue.ts",
    );
    const acl = fs.readFileSync(
      path.join(operationsDirectory, "09-formal-runtime-acl.sql"),
      "utf8",
    );
    const verification = fs.readFileSync(
      path.join(
        operationsDirectory,
        "11-pgboss-installation-verification.sql",
      ),
      "utf8",
    );

    expect(source).toContain("registerInstance: false");
    expect(source).toContain("schedule: false");
    expect(source).toContain(
      '"elevator-web-file-queue"',
    );
    expect(acl).not.toMatch(
      /GRANT (?:ALL|DELETE|TRUNCATE).*pgboss[\s\S]{0,100}elevator_web_runtime_v2/i,
    );
    expect(verification).toMatch(
      /has_table_privilege\(\s+'elevator_web_runtime_v2',[\s\S]*?'DELETE'/,
    );
  });
});
