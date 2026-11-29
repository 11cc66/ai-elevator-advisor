import fs from "node:fs";
import path from "node:path";

import { mvpProjectCreateSchema } from "@elevator/contracts";
import { describe, expect, it } from "vitest";

import {
  buildProjectCreatePayload,
  mapProjectCreateRow,
  signSalesActorClaim,
} from "../src/modules/mvp/sales-command-claim";

const repositoryRoot = path.resolve(process.cwd(), "../..");
const operationsDirectory = path.join(
  repositoryRoot,
  "docs/operations/sales-handoff-persistent-binding-r1",
);

describe("controlled project creation", () => {
  it("rejects attempted role assignment in the public project schema", () => {
    const base = {
      name: "DEMO controlled project",
      address: "DEMO address",
      installationScenario: "OLD_BUILDING_ADDITION",
    };

    expect(mvpProjectCreateSchema.safeParse(base).success).toBe(true);
    expect(
      mvpProjectCreateSchema.safeParse({
        ...base,
        roleCode: "SYSTEM_ADMIN",
      }).success,
    ).toBe(false);
    expect(
      mvpProjectCreateSchema.safeParse({
        ...base,
        roleId: "system-admin-role",
      }).success,
    ).toBe(false);
  });

  it("signs a project-scope-free Claim with a stable object sentinel", () => {
    const payloadCanonical = buildProjectCreatePayload({
      name: "DEMO controlled project",
      address: "DEMO address",
      installationScenario: "OLD_BUILDING_ADDITION",
    });
    const signed = signSalesActorClaim({
      operation: "PROJECT_CREATE",
      projectId: null,
      objectId: "PROJECT_CREATE",
      identity: {
        actorUserId: "demo-user",
        authSessionId: "demo-session",
        requestId: "project-request-0001",
      },
      payloadCanonical,
      config: {
        keyId: "test-key",
        secret: Buffer.alloc(32, 7),
        now: () => new Date("2026-11-30T00:00:00.000Z"),
        createNonce: () => "project-nonce-0000000001",
      },
    });

    expect(signed.claim.projectId).toBeNull();
    expect(signed.claim.objectId).toBe("PROJECT_CREATE");
    expect(signed.signature).toHaveLength(32);
    expect(signed.payloadCanonical).toBe(payloadCanonical);
  });

  it("maps receipt fields and preserves replay status", () => {
    const result = mapProjectCreateRow({
      outcome: "OK",
      projectId: "project-1",
      projectCode: "DEMO-MVP-12345678",
      customerId: "customer-1",
      replayed: true,
    });
    expect(result).toEqual({
      outcome: "OK",
      projectId: "project-1",
      projectCode: "DEMO-MVP-12345678",
      customerId: "customer-1",
      replayed: true,
    });
    expect(() =>
      mapProjectCreateRow({
        outcome: "FORBIDDEN",
        projectId: null,
        projectCode: null,
        customerId: null,
        replayed: false,
      }),
    ).toThrow("当前账号无权创建客户项目");
  });

  it("performs customer, project, membership and audit writes in one function", () => {
    const commandSql = fs.readFileSync(
      path.join(operationsDirectory, "04-command-functions.sql"),
      "utf8",
    );
    const functionStart = commandSql.indexOf(
      "sales_command.app_create_customer_project_v1(",
    );
    const functionEnd = commandSql.indexOf(
      "-- sales_command.app_update_selection_run_status_v3",
      functionStart,
    );
    const functionSql = commandSql.slice(functionStart, functionEnd);

    expect(functionSql).toContain('INSERT INTO public."customer"');
    expect(functionSql).toContain('INSERT INTO public."project"');
    expect(functionSql).toContain('INSERT INTO public."user_role"');
    expect(functionSql).toContain('INSERT INTO public."audit_log"');
    expect(functionSql).toContain("'CUSTOMER'");
    expect(functionSql).not.toMatch(/\bp_role(_id|_code)?\b/);
    expect(functionSql).not.toMatch(
      /FROM public\."customer"[\s\S]*?FOR (?:KEY )?SHARE|FROM public\."customer"[\s\S]*?FOR UPDATE/,
    );
    expect(functionSql).not.toMatch(
      /FROM public\."role"[\s\S]*?FOR (?:KEY )?SHARE|FROM public\."role"[\s\S]*?FOR UPDATE/,
    );
    expect(functionSql).not.toMatch(
      /FROM public\."user_role"[\s\S]*?JOIN public\."project"/,
    );
    expect(functionSql).not.toMatch(/UPDATE public\."customer"/);
    expect(functionSql).toMatch(
      /FROM public\."customer" AS c\s+WHERE c\."userId" = v_actor/,
    );
  });

  it("grants no customer UPDATE privilege to Definer or Web runtime", () => {
    const aclSql = fs.readFileSync(
      path.join(operationsDirectory, "06-acl-signature-closure.sql"),
      "utf8",
    );
    const preContractAclSql = fs.readFileSync(
      path.join(operationsDirectory, "09-formal-runtime-acl.sql"),
      "utf8",
    );
    const contractSql = fs.readFileSync(
      path.join(operationsDirectory, "07-contract.sql"),
      "utf8",
    );

    expect(aclSql).not.toMatch(
      /GRANT\s+UPDATE(?:\s*\([^)]*\))?\s+ON\s+public\."customer"/,
    );
    expect(preContractAclSql).not.toMatch(
      /GRANT\s+(?:[^;]*,\s*)?UPDATE(?:\s*\([^)]*\))?\s+ON\s+public\."customer"/,
    );
    expect(contractSql).toContain(
      'REVOKE UPDATE ON TABLE public."customer"',
    );
  });

  it("keeps the compatibility path on exact userId ownership", () => {
    const store = fs.readFileSync(
      path.join(repositoryRoot, "apps/web/src/modules/mvp/store.ts"),
      "utf8",
    );
    const functionStart = store.indexOf(
      "export async function createCustomerProject",
    );
    const functionEnd = store.indexOf(
      "export async function createSalesHandoff",
      functionStart,
    );
    const compatibilitySql = store.slice(functionStart, functionEnd);

    expect(compatibilitySql).toContain(
      'WHERE "userId" = ${input.userId}',
    );
    expect(compatibilitySql).not.toContain('FROM "user_role"');
    expect(compatibilitySql).not.toContain('UPDATE "customer"');
    expect(compatibilitySql).not.toContain("FOR UPDATE");
  });

  it("prepares the three isolated customer-ownership scenarios", () => {
    const harness = fs.readFileSync(
      path.join(
        repositoryRoot,
        "apps/web/scripts/r5v6-project-ownership-acceptance.ts",
      ),
      "utf8",
    );
    const acceptance = fs.readFileSync(
      path.join(
        operationsDirectory,
        "PROJECT_OWNERSHIP_ACCEPTANCE.md",
      ),
      "utf8",
    );

    expect(harness).toContain("OWN-01-NO-BINDING");
    expect(harness).toContain("OWN-02-OWN-CUSTOMER");
    expect(harness).toContain("OWN-03-COLLABORATOR");
    expect(harness).toContain("R5V6_OLD_CUSTOMER_OWNER_CHANGED");
    expect(acceptance).toContain(
      "the old customer's `userId` remains `NULL`",
    );
  });

  it("keeps demo catalog initialization outside the runtime identity", () => {
    const route = fs.readFileSync(
      path.join(
        repositoryRoot,
        "apps/web/src/app/api/admin/catalog/seed-demo/route.ts",
      ),
      "utf8",
    );
    const script = fs.readFileSync(
      path.join(
        repositoryRoot,
        "apps/web/scripts/seed-demo-catalog.ts",
      ),
      "utf8",
    );

    expect(route).toContain('process.env.NODE_ENV !== "test"');
    expect(route).toContain("DEMO_CATALOG_INITIALIZATION_ONLY");
    expect(script).toContain(
      'context[0]?.currentUser !== "elevator_owner"',
    );
    expect(script).toContain("DEMO_CATALOG_INIT_CONFIRM");
  });
});
