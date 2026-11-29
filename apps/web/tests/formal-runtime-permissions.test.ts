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

  it("checks Web column-level FileVersion updates as column privileges", () => {
    const identity = fs.readFileSync(
      path.join(
        operationsDirectory,
        "10-runtime-identity-verification.sql",
      ),
      "utf8",
    );

    expect(identity).toMatch(
      /has_any_column_privilege\(\s+current_user, 'public\."file_version"', 'UPDATE'\s+\)/,
    );
  });
});
