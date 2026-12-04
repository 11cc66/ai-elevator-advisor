import { readFileSync } from "node:fs";
import path from "node:path";

import {
  surveyDocumentReviewInputSchema,
  surveyDocumentReviewSubmitSchema,
} from "@elevator/contracts";
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/server/prisma", () => ({
  prisma: { $queryRaw: mocks.queryRaw },
}));

import {
  buildSurveyDocumentReviewDecisionPayload,
  buildSurveyDocumentReviewSubmitPayload,
  canonicalFieldV2,
  executeCustomerSurveyDocumentReviewReadCommand,
  executeSurveyDocumentReviewDecisionCommand,
  executeSurveyDocumentReviewListCommand,
  executeSurveyDocumentReviewReadCommand,
  executeSurveyDocumentReviewSubmitCommand,
  isSurveyDocumentReviewCommandUnavailable,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";
import {
  getCustomerSurveyDocumentReviewPresentation,
  getSurveyDocumentReviewStatusPresentation,
} from "../src/modules/mvp/survey-document-review-presentation";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-review-user",
  authSessionId: "DEMO-session",
  requestId: "DEMO-document-review-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-key",
  secret: new Uint8Array(32).fill(11),
  now: () => new Date("2026-12-02T03:00:00.000Z"),
  createNonce: () => "DEMO-document-review-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";
const attendanceId = "DEMO-attendance";
const submissionId = "DEMO-submission";
const submittedAt = new Date("2026-12-02T03:10:00.000Z");
const reviewedAt = new Date("2026-12-02T03:20:00.000Z");
const createdAt = new Date("2026-12-02T02:00:00.000Z");
const receivedAt = new Date("2026-12-02T02:30:00.000Z");
const snapshot = [
  {
    itemId: "DEMO-item",
    label: "DEMO_MOCK 电源资料",
    status: "RECEIVED",
    createdAt: createdAt.toISOString(),
    receivedAt: receivedAt.toISOString(),
  },
];

describe("survey document review contracts and commands", () => {
  beforeEach(() => mocks.queryRaw.mockReset());

  it("validates submit and review inputs", () => {
    expect(
      surveyDocumentReviewSubmitSchema.parse({
        projectId,
        handoffId,
        attendanceId,
      }),
    ).toEqual({ projectId, handoffId, attendanceId });
    expect(
      surveyDocumentReviewInputSchema.parse({
        projectId,
        submissionId,
        decision: "RETURNED",
        publicRequirement: " 请补充电源容量资料 ",
      }).publicRequirement,
    ).toBe("请补充电源容量资料");
    expect(() =>
      surveyDocumentReviewInputSchema.parse({
        projectId,
        submissionId,
        decision: "RETURNED",
      }),
    ).toThrow();
  });

  it("uses canonical submit and decision payloads", () => {
    expect(
      buildSurveyDocumentReviewSubmitPayload({
        projectId,
        handoffId,
        attendanceId,
      }),
    ).toBe(
      [
        canonicalFieldV2("SURVEY_DOCUMENT_REVIEW_SUBMIT"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(attendanceId),
      ].join("|"),
    );
    expect(
      buildSurveyDocumentReviewDecisionPayload({
        projectId,
        submissionId,
        decision: "RETURNED",
        publicRequirement: "请补充电源容量资料",
      }),
    ).toBe(
      [
        canonicalFieldV2("SURVEY_DOCUMENT_REVIEW_DECIDE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(submissionId),
        canonicalFieldV2("RETURNED"),
        canonicalFieldV2("请补充电源容量资料"),
      ].join("|"),
    );
  });

  it("maps successful submit and review replay receipts", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        submissionId,
        version: 1,
        status: "PENDING_REVIEW",
        submittedAt,
        replayed: true,
      },
    ]);
    await expect(
      executeSurveyDocumentReviewSubmitCommand({
        identity,
        data: { projectId, handoffId, attendanceId },
        config,
      }),
    ).resolves.toEqual({
      outcome: "OK",
      submissionId,
      version: 1,
      status: "PENDING_REVIEW",
      submittedAt,
      replayed: true,
    });

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        submissionId,
        status: "RETURNED",
        decision: "RETURNED",
        publicRequirement: "请补充电源容量资料",
        reviewedAt,
        replayed: true,
      },
    ]);
    await expect(
      executeSurveyDocumentReviewDecisionCommand({
        identity,
        data: {
          projectId,
          submissionId,
          decision: "RETURNED",
          publicRequirement: "请补充电源容量资料",
        },
        config,
      }),
    ).resolves.toMatchObject({
      submissionId,
      status: "RETURNED",
      decision: "RETURNED",
      publicRequirement: "请补充电源容量资料",
      reviewedAt,
      replayed: true,
    });
  });

  it("maps incomplete and self-review business rejections", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "CHECKLIST_INCOMPLETE",
        submissionId: null,
        version: null,
        status: null,
        submittedAt: null,
        replayed: true,
      },
    ]);
    await expect(
      executeSurveyDocumentReviewSubmitCommand({
        identity,
        data: { projectId, handoffId, attendanceId },
        config,
      }),
    ).rejects.toMatchObject({
      code: "SURVEY_DOCUMENT_CHECKLIST_INCOMPLETE",
      status: 409,
    });

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "SURVEY_DOCUMENT_SELF_REVIEW_FORBIDDEN",
        submissionId,
        status: "PENDING_REVIEW",
        decision: null,
        publicRequirement: null,
        reviewedAt: null,
        replayed: true,
      },
    ]);
    await expect(
      executeSurveyDocumentReviewDecisionCommand({
        identity,
        data: {
          projectId,
          submissionId,
          decision: "CONFIRMED",
          publicRequirement: undefined,
        },
        config,
      }),
    ).rejects.toMatchObject({
      code: "SURVEY_DOCUMENT_SELF_REVIEW_FORBIDDEN",
      status: 403,
    });
  });

  it("maps sales, customer and reviewer read payloads", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: {
          attendanceId,
          submissions: [
            {
              submissionId,
              version: 2,
              status: "RETURNED",
              checklistSnapshot: snapshot,
              snapshotDigest: "a".repeat(64),
              submittedAt: submittedAt.toISOString(),
              review: {
                decision: "RETURNED",
                publicRequirement: "请补充电源容量资料",
                reviewedAt: reviewedAt.toISOString(),
              },
            },
          ],
        },
      },
    ]);
    await expect(
      executeSurveyDocumentReviewReadCommand({
        identity,
        projectId,
        handoffId,
        attendanceId,
        config,
      }),
    ).resolves.toMatchObject([
      {
        submissionId,
        version: 2,
        status: "RETURNED",
        checklistSnapshot: [{ status: "RECEIVED" }],
        review: { decision: "RETURNED" },
      },
    ]);

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: {
          status: "SUPPLEMENT_REQUIRED",
          version: 2,
          submittedAt: submittedAt.toISOString(),
          reviewedAt: reviewedAt.toISOString(),
          publicRequirement: "请补充电源容量资料",
          checklistItemCount: 1,
        },
      },
    ]);
    await expect(
      executeCustomerSurveyDocumentReviewReadCommand({
        identity,
        projectId,
        handoffId,
        attendanceId,
        config,
      }),
    ).resolves.toMatchObject({
      status: "SUPPLEMENT_REQUIRED",
      publicRequirement: "请补充电源容量资料",
      checklistItemCount: 1,
    });

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: {
          pending: [
            {
              submissionId,
              projectId,
              projectName: "DEMO_MOCK 项目",
              handoffId,
              attendanceId,
              version: 2,
              status: "PENDING_REVIEW",
              requirementVersion: 3,
              selectionRunId: "DEMO-selection",
              salesName: "DEMO 销售",
              arrivedAt: createdAt.toISOString(),
              pendingMaterials: "DEMO_MOCK 待补说明",
              nextStep: "DEMO_MOCK 下一步",
              checklistSnapshot: snapshot,
              snapshotDigest: "b".repeat(64),
              submittedAt: submittedAt.toISOString(),
            },
          ],
        },
      },
    ]);
    await expect(
      executeSurveyDocumentReviewListCommand({ identity, config }),
    ).resolves.toMatchObject([
      {
        submissionId,
        version: 2,
        status: "PENDING_REVIEW",
      },
    ]);
  });

  it("isolates exact missing document review commands", () => {
    const missing = new Prisma.PrismaClientKnownRequestError(
      "database request failed",
      {
        code: "P2010",
        clientVersion: "6.19.0",
        meta: {
          code: "42883",
          message:
            "function sales_command.app_get_survey_document_review_v1(jsonb,bytea,text,text,text,text) does not exist",
        },
      },
    );
    const unrelated = new Prisma.PrismaClientKnownRequestError(
      "database request failed",
      {
        code: "P2010",
        clientVersion: "6.19.0",
        meta: {
          code: "42883",
          message:
            "function sales_command.app_get_survey_attendance_v1(jsonb,bytea,text,text,text) does not exist",
        },
      },
    );
    expect(isSurveyDocumentReviewCommandUnavailable(missing)).toBe(true);
    expect(isSurveyDocumentReviewCommandUnavailable(unrelated)).toBe(false);
  });

  it("presents pending, supplement and complete states", () => {
    expect(getSurveyDocumentReviewStatusPresentation("PENDING_REVIEW").label)
      .toBe("待审核");
    expect(
      getCustomerSurveyDocumentReviewPresentation("SUPPLEMENT_REQUIRED")
        .label,
    ).toBe("待补充");
    expect(getCustomerSurveyDocumentReviewPresentation("COMPLETE").label)
      .toBe("资料齐全");
  });
});

describe("survey document review database candidate", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const sql = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/30-survey-document-review-candidate.sql",
    ),
    "utf8",
  );
  const verification = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/31-survey-document-review-verification.sql",
    ),
    "utf8",
  );
  const migration = readFileSync(
    path.join(
      root,
      "prisma/migrations/20261202190000_survey_document_review/migration.sql",
    ),
    "utf8",
  );

  it("binds submission, review and customer output to exact context", () => {
    expect(sql).toContain("CHECKLIST_INCOMPLETE");
    expect(sql).toContain("SELF_REVIEW_FORBIDDEN");
    expect(sql).toContain("'survey.review'");
    expect(sql).toContain("'survey.appointment.respond'");
    expect(sql).toContain("app_resolve_current_completed_selection_v2");
    expect(sql).toContain("FOR UPDATE");
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).toContain("'sales-handoff-project:' || v_project");
    expect(verification).toContain(
      "customer document review response has invalid authority or fields",
    );
  });

  it("preserves immutable submission history and checklist freeze", () => {
    expect(migration).toContain("survey_document_submission_guard");
    expect(migration).toContain("survey_document_review_guard");
    expect(migration).toContain(
      "survey checklist is frozen by the current document review",
    );
    expect(migration).toContain("OLD.\"status\" <> 'PENDING_REVIEW'");
    expect(migration).toContain(
      "NEW.\"status\" NOT IN ('RETURNED', 'COMPLETE')",
    );
  });
});
