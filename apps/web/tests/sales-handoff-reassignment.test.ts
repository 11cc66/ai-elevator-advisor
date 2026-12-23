import fs from "node:fs";
import path from "node:path";

import { Prisma } from "@prisma/client";
import {
  SALES_HANDOFF_REASSIGN_REASON_MAX_LENGTH,
  salesHandoffReassignSchema,
} from "@elevator/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
}));

vi.mock("@/server/prisma", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
  },
}));

import { AppError } from "../src/server/http/errors";
import {
  buildSalesHandoffReassignPayload,
  executeSalesListCommand,
  executeSalesHandoffReassignCommand,
  isSalesHandoffReassignCommandUnavailable,
  mapSalesHandoffReassignRow,
  signSalesActorClaim,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";

const repositoryRoot = path.resolve(process.cwd(), "../..");
const opsRoot = path.join(
  repositoryRoot,
  "docs/operations/sales-handoff-persistent-binding-r1",
);
const candidateSqlPath = path.join(
  opsRoot,
  "57-sales-handoff-reassignment-candidate.sql",
);
const verificationSqlPath = path.join(
  opsRoot,
  "58-sales-handoff-reassignment-verification.sql",
);
const attendanceReadCandidateSqlPath = path.join(
  opsRoot,
  "61-survey-attendance-current-assignee-read-candidate.sql",
);
const attendanceReadVerificationSqlPath = path.join(
  opsRoot,
  "62-survey-attendance-current-assignee-read-verification.sql",
);
const routePath = path.join(
  repositoryRoot,
  "apps/web/src/app/api/admin/sales/[handoffId]/reassignments/route.ts",
);
const formPath = path.join(
  repositoryRoot,
  "apps/web/src/app/admin/sales/sales-reassignment-form.tsx",
);
const adminPagePath = path.join(
  repositoryRoot,
  "apps/web/src/app/admin/sales/page.tsx",
);
const customerPagePath = path.join(
  repositoryRoot,
  "apps/web/src/app/projects/[projectId]/page.tsx",
);
const previewScriptPath = path.join(
  repositoryRoot,
  "docs/operations/old-building-mvp-preview-r1/start-preview.ps1",
);

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-admin-user",
  authSessionId: "DEMO-admin-session",
  requestId: "DEMO-reassign-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-reassign-key",
  secret: new Uint8Array(32).fill(9),
  now: () => new Date("2026-12-24T03:00:00.000Z"),
  createNonce: () => "DEMO-reassign-nonce-0001",
};
const validInput = {
  projectId: "DEMO-project",
  handoffId: "DEMO-handoff",
  expectedAssigneeId: "DEMO-sales-a",
  expectedAssignmentVersion: "DEMO-assignment-v1",
  salesUserId: "DEMO-sales-b",
  reason: "  原负责人调整，由新负责人接手后续销售与报价跟进。  ",
};
const normalizedInput = {
  ...validInput,
  reason: "原负责人调整，由新负责人接手后续销售与报价跟进。",
};

beforeEach(() => {
  mocks.queryRaw.mockReset();
});

function missingCommandError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(
    "Raw query failed. Code: `42883`.",
    {
      code: "P2010",
      clientVersion: "6.19.0",
      meta: {
        code: "42883",
        message:
          "ERROR: function sales_command.app_sales_reassign_handoff_v1(jsonb, bytea, text, text, text, text, text, text, text) does not exist\n" +
          "HINT: No function matches the given name and argument types.",
      },
    },
  );
}

describe("sales handoff reassignment contract", () => {
  it("requires the page-observed owner, assignment version, target sales user, and bounded reason", () => {
    const parsed = salesHandoffReassignSchema.parse(validInput);
    expect(parsed).toEqual(normalizedInput);
    expect(
      salesHandoffReassignSchema.safeParse({
        ...validInput,
        expectedAssignmentVersion: undefined,
      }).success,
    ).toBe(false);
    expect(
      salesHandoffReassignSchema.safeParse({
        ...validInput,
        expectedAssignmentVersion: null,
      }).success,
    ).toBe(true);
    expect(
      salesHandoffReassignSchema.safeParse({
        ...validInput,
        expectedAssignmentVersion: "bad version!",
      }).success,
    ).toBe(false);
    expect(
      salesHandoffReassignSchema.safeParse({
        ...validInput,
        reason: "   ",
      }).success,
    ).toBe(false);
    expect(
      salesHandoffReassignSchema.safeParse({
        ...validInput,
        reason: "a".repeat(SALES_HANDOFF_REASSIGN_REASON_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      salesHandoffReassignSchema.safeParse({
        ...validInput,
        assignedToId: "DEMO-other",
      }).success,
    ).toBe(false);
  });

  it("binds expected owner, assignment version, target, and reason into the signed payload", () => {
    const first = buildSalesHandoffReassignPayload(normalizedInput);
    const second = buildSalesHandoffReassignPayload({
      ...normalizedInput,
      expectedAssigneeId: "DEMO-sales-stale",
    });
    const third = buildSalesHandoffReassignPayload({
      ...normalizedInput,
      expectedAssignmentVersion: "DEMO-assignment-stale",
    });
    expect(first).not.toBe(second);
    expect(first).not.toBe(third);
    expect(first).toContain("SALES_HANDOFF_REASSIGN");
    expect(first).toContain("expectedAssigneeId");
    expect(first).toContain("DEMO-sales-a");
    expect(first).toContain("expectedAssignmentVersion");
    expect(first).toContain("DEMO-assignment-v1");
    expect(first).toContain("newAssigneeId");
    expect(first).toContain("DEMO-sales-b");
    expect(first).toContain("reason");
    expect(first).toContain(normalizedInput.reason);

    const signed = signSalesActorClaim({
      operation: "SALES_HANDOFF_REASSIGN",
      projectId: normalizedInput.projectId,
      objectId: normalizedInput.handoffId,
      identity,
      payloadCanonical: first,
      config,
    });
    expect(signed.claim.operation).toBe("SALES_HANDOFF_REASSIGN");
    expect(signed.claim.projectId).toBe(normalizedInput.projectId);
    expect(signed.claim.objectId).toBe(normalizedInput.handoffId);
    expect(signed.signature).toHaveLength(32);
  });

  it("maps successful and replayed receipts and controlled rejections", () => {
    const createdAt = new Date("2026-12-24T03:01:00.000Z");
    expect(
      mapSalesHandoffReassignRow({
        outcome: "OK",
        projectId: normalizedInput.projectId,
        handoffId: normalizedInput.handoffId,
        previousAssigneeId: normalizedInput.expectedAssigneeId,
        assignedUserId: normalizedInput.salesUserId,
        assignmentVersion: "DEMO-reassign-audit-v1",
        reason: normalizedInput.reason,
        createdAt,
        replayed: true,
      }),
    ).toEqual({
      outcome: "OK",
      projectId: normalizedInput.projectId,
      handoffId: normalizedInput.handoffId,
      previousAssigneeId: normalizedInput.expectedAssigneeId,
      assignedUserId: normalizedInput.salesUserId,
      assignmentVersion: "DEMO-reassign-audit-v1",
      reason: normalizedInput.reason,
      createdAt,
      replayed: true,
    });

    const expectError = (
      outcome: string,
      code: string,
      status: number,
    ) => {
      try {
        mapSalesHandoffReassignRow({
          outcome,
          projectId: normalizedInput.projectId,
          handoffId: normalizedInput.handoffId,
          previousAssigneeId: normalizedInput.expectedAssigneeId,
          assignedUserId: null,
          assignmentVersion: null,
          reason: null,
          createdAt: null,
          replayed: false,
        });
        throw new Error("expected mapper to throw");
      } catch (error) {
        expect(error).toBeInstanceOf(AppError);
        expect((error as AppError).code).toBe(code);
        expect((error as AppError).status).toBe(status);
      }
    };
    expectError(
      "SALES_HANDOFF_REASSIGN_CONFLICT",
      "SALES_HANDOFF_REASSIGN_CONFLICT",
      409,
    );
    expectError(
      "SALES_HANDOFF_REASSIGN_VERSION_STALE",
      "SALES_HANDOFF_REASSIGN_VERSION_STALE",
      409,
    );
    expectError("CLOSED", "SALES_HANDOFF_CLOSED", 409);
    expectError(
      "INVALID_SALES_USER",
      "SALES_ASSIGNMENT_TARGET_INVALID",
      409,
    );
    expectError(
      "SALES_HANDOFF_NOT_ASSIGNED",
      "SALES_HANDOFF_NOT_ASSIGNED",
      409,
    );
  });

  it("executes the locked definer command and reports missing SQL as unavailable", async () => {
    const createdAt = new Date("2026-12-24T03:01:00.000Z");
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        projectId: normalizedInput.projectId,
        handoffId: normalizedInput.handoffId,
        previousAssigneeId: normalizedInput.expectedAssigneeId,
        assignedUserId: normalizedInput.salesUserId,
        assignmentVersion: "DEMO-reassign-audit-v1",
        reason: normalizedInput.reason,
        createdAt,
        replayed: false,
      },
    ]);
    const result = await executeSalesHandoffReassignCommand({
      identity,
      data: normalizedInput,
      config,
    });
    expect(result).toEqual({
      outcome: "OK",
      projectId: normalizedInput.projectId,
      handoffId: normalizedInput.handoffId,
      previousAssigneeId: normalizedInput.expectedAssigneeId,
      assignedUserId: normalizedInput.salesUserId,
      assignmentVersion: "DEMO-reassign-audit-v1",
      reason: normalizedInput.reason,
      createdAt,
      replayed: false,
    });
    const args = mocks.queryRaw.mock.calls[0];
    expect(args).toContain(normalizedInput.projectId);
    expect(args).toContain(normalizedInput.handoffId);
    expect(args).toContain(normalizedInput.expectedAssigneeId);
    expect(args).toContain(normalizedInput.expectedAssignmentVersion);
    expect(args).toContain(normalizedInput.salesUserId);
    expect(args).toContain(normalizedInput.reason);

    mocks.queryRaw.mockRejectedValueOnce(missingCommandError());
    await expect(
      executeSalesHandoffReassignCommand({
        identity,
        data: normalizedInput,
        config,
      }),
    ).rejects.toMatchObject({
      code: "SALES_HANDOFF_REASSIGN_COMMAND_UNAVAILABLE",
      status: 503,
    });
    expect(
      isSalesHandoffReassignCommandUnavailable(missingCommandError()),
    ).toBe(true);
  });

  it("reads the latest assignment version from the controlled sales list", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: {
          total: 1,
          handoffs: [
            {
              id: normalizedInput.handoffId,
              projectId: normalizedInput.projectId,
              projectName: "DEMO_MOCK 分配版本项目",
              boundRequirementId: "DEMO-requirement",
              boundSelectionRunId: "DEMO-selection",
              assignedToId: normalizedInput.expectedAssigneeId,
              assignmentVersion: normalizedInput.expectedAssignmentVersion,
              status: "PENDING_FOLLOW_UP",
              summary: null,
              budgetConcern: null,
              createdAt: "2026-12-24T03:00:00.000Z",
              updatedAt: "2026-12-24T03:00:00.000Z",
              currentSelectionStatus: "COMPLETED",
              notes: [],
              contextState: "ACTIONABLE",
              currentRequirementId: "DEMO-requirement",
              currentSelectionRunId: "DEMO-selection",
            },
          ],
        },
      },
    ]);
    const result = await executeSalesListCommand({
      identity,
      search: "",
      offset: 0,
      pageSize: 100,
      config,
    });
    expect(result.handoffs[0]?.assignmentVersion).toBe(
      normalizedInput.expectedAssignmentVersion,
    );
  });
});

describe("sales handoff reassignment boundaries", () => {
  it("keeps the route administrator-only and uses the controlled command", () => {
    const route = fs.readFileSync(routePath, "utf8");
    expect(route).toContain(
      "requireGlobalPermission(actor, PERMISSIONS.PROJECT_MANAGE)",
    );
    expect(route).toContain("salesHandoffReassignSchema");
    expect(route).toContain("reassignSalesHandoff");
    expect(route).toContain("customerVisible: false");
    expect(route).toContain("assertSameOrigin(request)");
    expect(route).not.toContain('from "@/modules/mvp/store"');
  });

  it("shows reassignment only in the administrator workbench and sends the observed owner", () => {
    const page = fs.readFileSync(adminPagePath, "utf8");
    expect(page).toContain("loadSalesReassignmentInbox");
    expect(page).toContain("canAssignSales && commandConfig");
    expect(page).toContain("data-sales-reassignment-section");
    expect(page).toContain(
      "data-sales-reassignment-current-owner={",
    );
    expect(page).toContain(
      "data-sales-reassignment-assignment-version={",
    );
    const form = fs.readFileSync(formPath, "utf8");
    expect(form).toContain(
      "expectedAssigneeId: handoff.assignedToId",
    );
    expect(form).toContain(
      "expectedAssignmentVersion: handoff.assignmentVersion",
    );
    expect(form).toContain("SALES_HANDOFF_REASSIGN_CONFLICT");
    expect(form).toContain(
      "SALES_HANDOFF_REASSIGN_VERSION_STALE",
    );
    expect(form).toContain("刷新页面");
    const customerPage = fs.readFileSync(customerPagePath, "utf8");
    expect(customerPage).not.toContain("SALES_HANDOFF_REASSIGN");
    expect(customerPage).not.toContain("改派原因");
  });

  it("defines a locked, audited reassignment command with a claim-scoped trigger exception", () => {
    const sql = fs.readFileSync(candidateSqlPath, "utf8");
    expect(sql).toContain("'SALES_HANDOFF_REASSIGN'");
    expect(sql).toContain("'project.manage'");
    expect(sql).toContain('FROM public."project" AS p');
    expect(sql).toContain('FROM public."sales_handoff" AS h');
    expect(sql).toContain("FOR UPDATE");
    expect(sql).toContain(
      'v_handoff."assignedToId"',
    );
    expect(sql).toContain(
      "IS DISTINCT FROM p_expected_assignee_id",
    );
    expect(sql).toContain("p_expected_assignment_version");
    expect(sql).toContain("v_current_assignment_version");
    expect(sql).toContain("sales_security.r2_audit_event");
    expect(sql).toContain("'SALES_ASSIGN','SALES_HANDOFF_REASSIGN'");
    expect(sql).toContain("SALES_HANDOFF_REASSIGN_CONFLICT");
    expect(sql).toContain("SALES_HANDOFF_REASSIGN_VERSION_STALE");
    expect(sql).toContain("SALES_HANDOFF_REASSIGN_UNCHANGED");
    expect(sql).toContain("SALES_HANDOFF_NOT_ASSIGNED");
    expect(sql).toContain("INVALID_SALES_USER");
    expect(sql).toContain("qualification_role.code = 'SALES_QUALIFIED'");
    expect(sql).toContain('UPDATE public."sales_handoff"');
    expect(sql).toContain('INSERT INTO public."user_role"');
    expect(sql).toContain("append_r2_audit_event_v3");
    expect(sql).toContain("v_audit_id");
    expect(sql).toContain("app_list_sales_handoffs_v2");
    expect(sql).toContain("assignmentVersion");
    expect(sql).toContain("'SALES_HANDOFF_REASSIGN'");
    expect(sql).toContain("actor_claim_consumption");
    expect(sql).toContain("state = 'PENDING'");
    expect(sql).toContain("transaction_id = pg_current_xact_id()");
    expect(sql).toContain("operation = 'SALES_HANDOFF_REASSIGN'");
    expect(sql).toContain('c.project_id = NEW."projectId"');
    expect(sql).toContain("c.object_id = NEW.id");
    expect(sql).toContain(
      "sales handoff assignee is immutable after first assignment",
    );
    expect(sql).toContain(
      "sales handoff identity and binding are immutable",
    );
    expect(sql).toContain("TO \"elevator_web_runtime_v2\"");
    expect(sql).not.toMatch(
      /GRANT\s+(?:INSERT|UPDATE|DELETE|ALL)\s+ON\s+(?:TABLE\s+)?public\."(?:sales_handoff|user_role)"/i,
    );
    expect(sql).not.toContain("DISABLE TRIGGER");
  });

  it("verifies ACLs, enabled triggers, and preview SQL order", () => {
    const verification = fs.readFileSync(verificationSqlPath, "utf8");
    expect(verification).toContain("sales_handoff_context_guard");
    expect(verification).toContain("tgenabled <> 'D'");
    expect(verification).toContain(
      "elevator_worker_runtime_v2",
    );
    expect(verification).toContain(
      "elevator_maintenance_runtime_v2",
    );
    expect(verification).toContain("SALES_HANDOFF_REASSIGN_CONFLICT");
    expect(verification).toContain(
      "SALES_HANDOFF_REASSIGN_VERSION_STALE",
    );
    expect(verification).toContain("p_expected_assignment_version");
    expect(verification).toContain("assignmentVersion");
    expect(verification).toContain("append_r2_audit_event_v3");
    expect(verification).toContain("has_table_privilege");

    const preview = fs.readFileSync(previewScriptPath, "utf8");
    const index56 = preview.indexOf(
      "56-contract-preparation-internal-review-verification.sql",
    );
    const index57 = preview.indexOf(
      "57-sales-handoff-reassignment-candidate.sql",
    );
    const index58 = preview.indexOf(
      "58-sales-handoff-reassignment-verification.sql",
    );
    expect(index56).toBeGreaterThanOrEqual(0);
    expect(index57).toBeGreaterThan(index56);
    expect(index58).toBeGreaterThan(index57);
  });

  it("lets the current handoff owner read attendance after reassignment without widening ACLs", () => {
    const candidate = fs.readFileSync(
      attendanceReadCandidateSqlPath,
      "utf8",
    );
    expect(candidate).toContain("v_authorized boolean;");
    expect(candidate).toContain("v_authorized := FALSE;");
    expect(candidate).toContain("v_authorized IS NOT TRUE");
    expect(candidate).not.toContain("IF NOT FOUND OR NOT (");
    expect(candidate).toContain(
      'v_handoff."assignedToId"=v_actor',
    );
    expect(candidate).not.toContain(
      'v_appointment."salesUserId"',
    );
    expect(candidate).toContain("'sales.manage'");
    expect(candidate).toContain("'project.read'");
    expect(candidate).toContain("'survey.appointment.respond'");
    expect(candidate).toContain("'project.manage'");
    expect(candidate).toContain("REVOKE ALL ON FUNCTION");
    expect(candidate).toContain("GRANT EXECUTE ON FUNCTION");
    expect(candidate).not.toMatch(
      /GRANT\s+(?:INSERT|UPDATE|DELETE|ALL)\s+ON\s+(?:TABLE\s+)?/i,
    );

    const verification = fs.readFileSync(
      attendanceReadVerificationSqlPath,
      "utf8",
    );
    expect(verification).toContain("elevator_sales_definer");
    expect(verification).toContain("elevator_web_runtime_v2");
    expect(verification).toContain("elevator_worker_runtime_v2");
    expect(verification).toContain("elevator_maintenance_runtime_v2");
    expect(verification).toContain(
      "position('v_authorized boolean;' IN v_normalized) = 0",
    );
    expect(verification).toContain(
      "position('v_authorized IS NOT TRUE' IN v_normalized) = 0",
    );
    expect(verification).toContain(
      'position(\'v_appointment."salesUserId"\' IN v_normalized) > 0',
    );

    const preview = fs.readFileSync(previewScriptPath, "utf8");
    const index60 = preview.indexOf(
      "60-contract-preparation-review-sheet-read-verification.sql",
    );
    const index61 = preview.indexOf(
      "61-survey-attendance-current-assignee-read-candidate.sql",
    );
    const index62 = preview.indexOf(
      "62-survey-attendance-current-assignee-read-verification.sql",
    );
    expect(index60).toBeGreaterThanOrEqual(0);
    expect(index61).toBeGreaterThan(index60);
    expect(index62).toBeGreaterThan(index61);
  });
});
