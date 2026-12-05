import fs from "node:fs";
import path from "node:path";

import {
  salesAssignmentSchema,
  salesQualificationSchema,
} from "@elevator/contracts";
import { describe, expect, it } from "vitest";

import {
  buildSalesAssignmentPayload,
  buildSalesQualificationPayload,
  mapSalesAssignmentRow,
  mapSalesQualificationRow,
  signSalesActorClaim,
} from "../src/modules/mvp/sales-command-claim";
import {
  derivePendingAssignmentState,
  isSalesAssignmentActionable,
} from "../src/modules/mvp/sales-assignment";

const repositoryRoot = path.resolve(process.cwd(), "../..");
const candidateSqlPath = path.join(
  repositoryRoot,
  "docs/operations/sales-handoff-persistent-binding-r1",
  "12-sales-assignment-command-candidate.sql",
);
const routePath = path.join(
  repositoryRoot,
  "apps/web/src/app/api/admin/sales/assignments/route.ts",
);
const qualificationRoutePath = path.join(
  repositoryRoot,
  "apps/web/src/app/api/admin/sales/qualifications/route.ts",
);
const customerPagePath = path.join(
  repositoryRoot,
  "apps/web/src/app/projects/[projectId]/page.tsx",
);

describe("sales assignment contract", () => {
  it("accepts only the exact project, handoff and sales account tuple", () => {
    const input = {
      projectId: "project-1",
      handoffId: "handoff-1",
      salesUserId: "sales-1",
    };
    expect(salesAssignmentSchema.safeParse(input).success).toBe(true);
    expect(
      salesAssignmentSchema.safeParse({
        ...input,
        projectId: "",
      }).success,
    ).toBe(false);
    expect(
      salesAssignmentSchema.safeParse({
        ...input,
        salesUserId: "",
      }).success,
    ).toBe(false);
    expect(
      salesQualificationSchema.safeParse({
        salesUserId: "sales-1",
      }).success,
    ).toBe(true);
  });

  it("signs the stable assignment operation and payload", () => {
    const input = {
      projectId: "project-1",
      handoffId: "handoff-1",
      salesUserId: "sales-1",
    };
    const payloadCanonical = buildSalesAssignmentPayload(input);
    const signed = signSalesActorClaim({
      operation: "SALES_ASSIGN",
      projectId: input.projectId,
      objectId: input.handoffId,
      identity: {
        actorUserId: "admin-1",
        authSessionId: "admin-session-1",
        requestId: "sales-assignment-request-0001",
      },
      payloadCanonical,
      config: {
        keyId: "test-key",
        secret: Buffer.alloc(32, 7),
        now: () => new Date("2026-12-01T00:00:00.000Z"),
        createNonce: () => "assignment-nonce-0000001",
      },
    });

    expect(signed.claim.operation).toBe("SALES_ASSIGN");
    expect(signed.claim.projectId).toBe("project-1");
    expect(signed.claim.objectId).toBe("handoff-1");
    expect(signed.signature).toHaveLength(32);
    expect(signed.payloadCanonical).toContain("sales-1");
  });

  it("signs qualification separately from any project permission", () => {
    const payloadCanonical = buildSalesQualificationPayload({
      salesUserId: "sales-1",
    });
    const signed = signSalesActorClaim({
      operation: "SALES_QUALIFY",
      projectId: null,
      objectId: "SALES_QUALIFY",
      identity: {
        actorUserId: "admin-1",
        authSessionId: "admin-session-1",
        requestId: "sales-qualification-request-0001",
      },
      payloadCanonical,
      config: {
        keyId: "test-key",
        secret: Buffer.alloc(32, 7),
        now: () => new Date("2026-12-01T00:00:00.000Z"),
        createNonce: () => "qualification-nonce-0001",
      },
    });
    expect(signed.claim.operation).toBe("SALES_QUALIFY");
    expect(signed.claim.projectId).toBeNull();
    expect(signed.claim.objectId).toBe("SALES_QUALIFY");
    expect(
      mapSalesQualificationRow({
        outcome: "OK",
        salesUserId: "sales-1",
        replayed: true,
      }),
    ).toEqual({
      outcome: "OK",
      salesUserId: "sales-1",
      replayed: true,
    });
  });

  it("preserves assignment receipts and maps conflicts to controlled errors", () => {
    expect(
      mapSalesAssignmentRow({
        outcome: "OK",
        handoffId: "handoff-1",
        assignedUserId: "sales-1",
        replayed: true,
      }),
    ).toEqual({
      outcome: "OK",
      handoffId: "handoff-1",
      assignedUserId: "sales-1",
      replayed: true,
    });

    expect(() =>
      mapSalesAssignmentRow({
        outcome: "ASSIGNMENT_CONFLICT",
        handoffId: "handoff-1",
        assignedUserId: "sales-2",
        replayed: false,
      }),
    ).toThrow("已被其他销售账号分配");
  });

  it("requires a global administrator and a configured command route", () => {
    const route = fs.readFileSync(routePath, "utf8");
    expect(route).toContain(
      "requireGlobalPermission(actor, PERMISSIONS.PROJECT_MANAGE)",
    );
    expect(route).toContain("SALES_ASSIGNMENT_COMMAND_UNAVAILABLE");
    expect(route).toContain("assignSalesHandoff");
    expect(route).toContain("loadSalesAssignmentInbox");
    const qualificationRoute = fs.readFileSync(
      qualificationRoutePath,
      "utf8",
    );
    expect(qualificationRoute).toContain(
      "requireGlobalPermission(actor, PERMISSIONS.PROJECT_MANAGE)",
    );
    expect(qualificationRoute).toContain(
      "SALES_QUALIFICATION_COMMAND_UNAVAILABLE",
    );
  });

  it("keeps assignment writes in a locked definer command", () => {
    const sql = fs.readFileSync(candidateSqlPath, "utf8");
    expect(sql).toContain("'SALES_ASSIGN'");
    expect(sql).toContain("'CUSTOMER_HANDOFF_PROGRESS'");
    expect(sql).toContain(
      "sales_security.actor_has_permission_v2",
    );
    expect(sql).toContain("'project.manage'");
    expect(sql).toContain('FROM public."project" AS p');
    expect(sql).toContain("FOR UPDATE");
    expect(sql).toContain(
      'v_handoff."boundRequirementId"',
    );
    expect(sql).toContain(
      'v_handoff."boundSelectionRunId"',
    );
    expect(sql).toContain('INSERT INTO public."user_role"');
    expect(sql).toContain('"assignedToId"');
    expect(sql).toContain("append_r2_audit_event_v3");
    expect(sql).toContain("ASSIGNMENT_CONFLICT");
    expect(sql).toContain("INVALID_SALES_USER");
    expect(sql).toContain(
      'WHEN v_handoff."createdById" = v_actor',
    );
    expect(sql).toContain(
      'OLD."assignedToId" IS NULL',
    );
    expect(sql).toContain(
      'NEW."assignedToId" IS NOT NULL',
    );
    expect(sql).toContain(
      "immutable after first assignment",
    );
    expect(sql).toContain(
      "TO \"elevator_web_runtime_v2\"",
    );
    expect(sql).toContain("app_grant_sales_qualification_v1");
    expect(sql).toContain("SALES_QUALIFIED must not have role permissions");
    expect(sql).toContain("scope = 'GLOBAL'");
    expect(sql).toContain("qualification_role.code = 'SALES_QUALIFIED'");
    expect(sql).toContain("h.\"assignedToId\"=v_actor");
    expect(sql).toContain("v_historical_count=1");
    expect(sql).not.toMatch(
      /GRANT\s+(?:INSERT|UPDATE|DELETE)[^;]*public\."user_role"/s,
    );
  });

  it("checks V6 Contract and ACL prerequisites before the first mutation", () => {
    const sql = fs.readFileSync(candidateSqlPath, "utf8");
    const gate = sql.indexOf("DO $v6_contract_acl_preflight$");
    const firstMutation = sql.indexOf(
      "ALTER TABLE sales_security.actor_claim_consumption",
    );
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(firstMutation).toBeGreaterThan(gate);
    const gateSql = sql.slice(gate, firstMutation);
    expect(gateSql).toContain("sales_handoff_project_context_key");
    expect(gateSql).toContain("sales_handoff_projectId_key");
    const sourceV6Commands = [
      "sales_command.app_sales_create_handoff_v2(jsonb,bytea,text,text,text)",
      'sales_command.app_append_sales_followup_v2(jsonb,bytea,text,text,public."SalesHandoffStatus",varchar,text)',
      "sales_command.app_list_sales_handoffs_v2(jsonb,bytea,text,integer,integer)",
      "sales_command.app_get_sales_handoff_context_v2(jsonb,bytea,text,text)",
      "sales_command.app_create_requirement_version_v3(jsonb,bytea,text,text,integer,text,text,jsonb,jsonb,text,text)",
      "sales_command.app_confirm_requirement_v3(jsonb,bytea,text,text,text,integer,text)",
      "sales_command.app_start_advisor_conversation_v3(jsonb,bytea,text,text,text,jsonb,jsonb,text,text)",
      "sales_command.app_finish_advisor_turn_v3(jsonb,bytea,text,text,text,integer,integer,text,text,jsonb,jsonb,jsonb,text)",
      "sales_command.app_create_selection_run_v3(jsonb,bytea,text,text,text,integer,jsonb,jsonb,text)",
      "sales_command.app_create_customer_project_v1(jsonb,bytea,text,text,text,text)",
    ];
    expect(sourceV6Commands).toHaveLength(10);
    for (const signature of sourceV6Commands) {
      expect(gateSql).toContain(signature);
    }
    expect(gateSql).toContain("i.indisunique");
    expect(gateSql).toContain("i.indisvalid");
    expect(gateSql).toContain("i.indisready");
    expect(gateSql).toContain("i.indislive");
    expect(gateSql).toContain("i.indnkeyatts = 3");
    expect(gateSql).toContain("'projectId'");
    expect(gateSql).toContain("'boundRequirementId'");
    expect(gateSql).toContain("'boundSelectionRunId'");
    expect(gateSql).toContain(
      "Web retains a direct sales-table privilege",
    );
    expect(gateSql).toContain(
      "non-Web runtime can execute",
    );

    const postcheck = sql.slice(
      sql.indexOf("DO $v6_candidate_postcheck$"),
      sql.indexOf("COMMIT;", sql.indexOf("DO $v6_candidate_postcheck$")),
    );
    expect(postcheck).toContain("v_count <> 13");
    expect(postcheck).toContain("unexpected Web EXECUTE grant");
    expect(postcheck).toContain(
      "sales_command.app_grant_sales_qualification_v1(jsonb,bytea,text,text)",
    );
    expect(postcheck).toContain(
      "sales_command.app_assign_sales_handoff_v1(jsonb,bytea,text,text,text,text)",
    );
    expect(postcheck).toContain(
      "sales_command.app_get_customer_sales_handoff_progress_v1(jsonb,bytea,text,text)",
    );
  });

  it("auto-reuses only an unambiguous valid sales membership", () => {
    const sql = fs.readFileSync(candidateSqlPath, "utf8");
    expect(sql).toContain("v_valid_project_member_count bigint;");
    expect(sql).toContain("v_project_member_count=1");
    expect(sql).toContain("v_valid_project_member_count=1");
    expect(sql).toContain("count(*) FILTER");
    expect(sql).toContain("min(ur.\"userId\") FILTER");
  });

  it("classifies ambiguous and invalid sales ownership for administrators", () => {
    expect(
      derivePendingAssignmentState({
        assignedToId: null,
        memberships: [
          { userId: "sales-1", valid: true },
          { userId: "sales-2", valid: false },
        ],
        historicalOwners: new Set(),
      }),
    ).toBe("MULTIPLE_SALES_MEMBERS");
    expect(
      derivePendingAssignmentState({
        assignedToId: null,
        memberships: [],
        historicalOwners: new Set(),
      }),
    ).toBe("NO_SALES_OWNER");
    expect(
      derivePendingAssignmentState({
        assignedToId: null,
        memberships: [
          { userId: "sales-1", valid: true },
          { userId: "sales-2", valid: true },
        ],
        historicalOwners: new Set(),
      }),
    ).toBe("MULTIPLE_SALES_MEMBERS");
    expect(
      derivePendingAssignmentState({
        assignedToId: null,
        memberships: [{ userId: "sales-1", valid: true }],
        historicalOwners: new Set(["sales-1", "sales-2"]),
      }),
    ).toBe("MULTIPLE_HISTORICAL_OWNERS");
    expect(
      derivePendingAssignmentState({
        assignedToId: "inactive-sales",
        memberships: [{ userId: "sales-1", valid: true }],
        historicalOwners: new Set(["sales-1"]),
      }),
    ).toBe("INVALID_ASSIGNED_OWNER");
    expect(
      derivePendingAssignmentState({
        assignedToId: "sales-1",
        memberships: [{ userId: "sales-1", valid: true }],
        historicalOwners: new Set(["sales-1"]),
      }),
    ).toBeNull();
  });

  it("offers first assignment for an unassigned handoff but not for a later-invalid assignee", () => {
    expect(isSalesAssignmentActionable("INVALID_SALES_OWNER")).toBe(true);
    expect(isSalesAssignmentActionable("MULTIPLE_SALES_MEMBERS")).toBe(true);
    expect(isSalesAssignmentActionable("INVALID_ASSIGNED_OWNER")).toBe(
      false,
    );

    const page = fs.readFileSync(
      path.join(repositoryRoot, "apps/web/src/app/admin/sales/page.tsx"),
      "utf8",
    );
    expect(page).toContain("pending.assignmentActionable ?");
    expect(page).toContain(
      "已停止首次分配操作。当前负责人、交接绑定和备注保持不变。",
    );
    const form = fs.readFileSync(
      path.join(
        repositoryRoot,
        "apps/web/src/app/admin/sales/sales-assignment-form.tsx",
      ),
      "utf8",
    );
    expect(form).toContain("if (!pending.assignmentActionable)");
  });

  it("uses the customer-safe progress command on the customer page", () => {
    const page = fs.readFileSync(customerPagePath, "utf8");
    expect(page).toContain("loadCustomerSalesHandoffProgress");
    expect(page).toContain("customerSalesProgress");
    expect(page).toContain("此处不展示销售内部备注");
    expect(page).not.toContain("请到销售工作台继续跟进");
  });
});
