import fs from "node:fs";
import path from "node:path";

import { projectReviewerAssignmentSchema } from "@elevator/contracts";
import { describe, expect, it } from "vitest";

import {
  mapProjectReviewerAssignmentRow,
  mapProjectReviewerRevocationRow,
} from "../src/modules/mvp/sales-command-claim";

const documentRoot = path.resolve(
  process.cwd(),
  "../../docs/operations/sales-handoff-persistent-binding-r1",
);
const sql = fs.readFileSync(
  path.join(documentRoot, "32-project-reviewer-assignment-candidate.sql"),
  "utf8",
);
const verification = fs.readFileSync(
  path.join(documentRoot, "33-project-reviewer-assignment-verification.sql"),
  "utf8",
);

describe("project reviewer assignment", () => {
  it("accepts only the two supported project reviewer roles", () => {
    expect(
      projectReviewerAssignmentSchema.safeParse({
        reviewerRole: "QUOTE_REVIEWER",
        userId: "reviewer-1",
      }).success,
    ).toBe(true);
    expect(
      projectReviewerAssignmentSchema.safeParse({
        reviewerRole: "SURVEY_REVIEWER",
        userId: "reviewer-2",
      }).success,
    ).toBe(true);
    expect(
      projectReviewerAssignmentSchema.safeParse({
        reviewerRole: "SYSTEM_ADMIN",
        userId: "reviewer-1",
      }).success,
    ).toBe(false);
  });

  it("defines project-scoped controlled assignment and revocation", () => {
    expect(sql).toContain(
      "sales_command.app_assign_project_reviewer_v1",
    );
    expect(sql).toContain(
      "sales_command.app_revoke_project_reviewer_v1",
    );
    expect(sql).toContain("'PROJECT_REVIEWER_ASSIGN'");
    expect(sql).toContain("'PROJECT_REVIEWER_REVOKE'");
    expect(sql).toContain("'QUOTE_REVIEWER'");
    expect(sql).toContain("'SURVEY_REVIEWER'");
    expect(sql).toContain("append_r2_audit_event_v3");
    expect(sql).toContain("DELETE FROM public.\"user_role\"");
    expect(sql).toContain(
      "FROM PUBLIC, \"elevator_worker_runtime_v2\", \"elevator_maintenance_runtime_v2\"",
    );
    expect(sql).toContain(
      "TO \"elevator_web_runtime_v2\";",
    );
  });

  it("requires project.manage and preserves the shared claim lock order", () => {
    expect(sql).toContain("sales_security.actor_has_permission_v2(");
    expect(sql).toContain("'project.manage',p_project_id");
    expect(sql).toContain(
      "v_claim.receipt_type IS DISTINCT FROM 'PROJECT_REVIEWER_ASSIGN'",
    );
    expect(sql).toContain(
      "v_claim.receipt_type IS DISTINCT FROM 'PROJECT_REVIEWER_REVOKE'",
    );
    expect(sql).toContain("v_replayed_outcome");
    expect(sql).toContain("v_replayed_revoked");
    const assignmentDefinition = sql.slice(
      sql.indexOf(
        "CREATE OR REPLACE FUNCTION sales_command.app_assign_project_reviewer_v1",
      ),
      sql.indexOf(
        "CREATE OR REPLACE FUNCTION sales_command.app_revoke_project_reviewer_v1",
      ),
    );
    expect(
      assignmentDefinition.indexOf(
        "sales_security.actor_has_permission_v2(",
      ),
    ).toBeLessThan(
      assignmentDefinition.indexOf("v_claim.receipt_type"),
    );
    const revocationDefinition = sql.slice(
      sql.indexOf(
        "CREATE OR REPLACE FUNCTION sales_command.app_revoke_project_reviewer_v1",
      ),
      sql.indexOf(
        "ALTER FUNCTION sales_command.app_assign_project_reviewer_v1",
      ),
    );
    expect(
      revocationDefinition.indexOf(
        "sales_security.actor_has_permission_v2(",
      ),
    ).toBeLessThan(
      revocationDefinition.indexOf("v_claim.receipt_type"),
    );
    expect(sql).toContain(
      "shared claim consumer lock order is not installed",
    );
    expect(verification).toContain(
      "PROJECT_REVIEWER_ASSIGNMENT_VERIFICATION_PASS",
    );
    expect(verification).toContain(
      "Web has direct user_role write privilege",
    );
    expect(verification).toContain(
      "reviewer roles have unexpected permission scope",
    );
  });

  it("maps idempotent assignment and revocation receipts", () => {
    expect(
      mapProjectReviewerAssignmentRow({
        outcome: "OK",
        assignmentId: "assignment-1",
        projectId: "project-1",
        reviewerRole: "QUOTE_REVIEWER",
        userId: "reviewer-1",
        replayed: true,
      }),
    ).toEqual({
      outcome: "OK",
      assignmentId: "assignment-1",
      projectId: "project-1",
      reviewerRole: "QUOTE_REVIEWER",
      userId: "reviewer-1",
      replayed: true,
    });
    expect(
      mapProjectReviewerRevocationRow({
        outcome: "OK",
        assignmentId: null,
        projectId: "project-1",
        reviewerRole: "SURVEY_REVIEWER",
        userId: "reviewer-2",
        revoked: false,
        replayed: true,
      }),
    ).toEqual({
      outcome: "OK",
      assignmentId: null,
      projectId: "project-1",
      reviewerRole: "SURVEY_REVIEWER",
      userId: "reviewer-2",
      revoked: false,
      replayed: true,
    });
  });
});
