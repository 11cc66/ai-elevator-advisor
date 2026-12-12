import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SelectionResult } from "../../../packages/selection-engine/src/index";
import type {
  RequirementRecord,
  SalesHandoffRecord,
} from "../src/modules/mvp/types";

const mocks = vi.hoisted(() => ({
  prisma: {
    project: { findUnique: vi.fn() },
    fileVersion: { findMany: vi.fn() },
    fileExtraction: { findMany: vi.fn() },
    extractionField: { findMany: vi.fn() },
  },
  getLatestRequirement: vi.fn(),
  getRequirementById: vi.fn(),
  listSelectionRuns: vi.fn(),
}));

vi.mock("@/server/prisma", () => ({
  prisma: mocks.prisma,
}));

vi.mock("@/modules/mvp/store", () => ({
  getLatestRequirement: mocks.getLatestRequirement,
  getRequirementById: mocks.getRequirementById,
  listSelectionRuns: mocks.listSelectionRuns,
}));

import {
  loadCustomerDocumentReviewReport,
  loadSalesHandoffDocumentReviewReport,
} from "../src/modules/reports/document-review-report";

const project = {
  id: "DEMO-project-1",
  projectCode: "DEMO-001",
  name: "DEMO_MOCK 广州旧楼加装项目",
};

const selectionResult: SelectionResult = {
  status: "COMPLETED",
  rulesVersion: "DEMO_MOCK",
  recommendations: [
    {
      product: {
        productId: "DEMO-product-1",
        manufacturer: "虚构厂家乙",
        brand: "乙品牌",
        modelCode: "B300",
        name: "DEMO 改善型 1150kg",
        applicableScenarios: ["OLD_BUILDING_ADDITION"],
        verificationStatus: "DEMO_MOCK",
        specification: {
          capacityKg: 1150,
          speedMps: 1.75,
          maxFloors: 18,
          maxTravelM: 51,
        },
        price: {
          minimumAmount: 330000,
          maximumAmount: 370000,
          currency: "CNY",
          validityStatus: "DEMO_MOCK",
        },
        sourceReferences: ["Blueprint DEMO_MOCK catalog"],
        specificationVersion: 1,
      },
      budgetAssessment: "WITHIN_BUDGET",
      recommendationType: "PRIMARY",
      score: 100,
      matchingReasons: ["满足初步条件"],
      unmatchedConstraints: [],
      warnings: ["DEMO_MOCK"],
      sourceReferences: ["Blueprint DEMO_MOCK catalog"],
      dataClassification: "DEMO_MOCK",
    },
  ],
  alternatives: [],
  improvementCandidates: [],
  missingInformation: [],
  riskWarnings: ["需专业核实"],
  professionalReviewRequired: true,
  derivedTargets: {},
};

function requirement(version: number, budgetMax: number): RequirementRecord {
  return {
    id: `DEMO-requirement-v${version}`,
    projectId: project.id,
    conversationId: null,
    installationScenario: "OLD_BUILDING_ADDITION",
    status: "CUSTOMER_CONFIRMED",
    version,
    fields: {
      installationScenario: "OLD_BUILDING_ADDITION",
      buildingUse: "住宅",
      floorCount: 8,
      budgetMax,
      fieldSources: {
        budgetMax: `fileVersion:DEMO-file-v${version}`,
        floorCount: "fileVersion:DEMO-file-v1 · page:1",
        _documentFileId: "DEMO-file-1",
        _documentFileVersionId: "DEMO-file-v1",
        _documentExtractionId: "DEMO-extraction-1",
      },
      fieldProvenance: {
        budgetMax:
          version === 2
            ? {
                kind: "DOCUMENT_CONFIRMED",
                fileId: "DEMO-file-1",
                fileVersionId: "DEMO-file-v1",
                extractionId: "DEMO-extraction-1",
                extractionFieldId: "DEMO-field-budget",
                pageNumber: 1,
                sourceText: "Budget: 400000-500000 CNY",
                sourceRef: "pdf:page:1:item:4",
                positionData: { x: 72, y: 576 },
                originalValue: 500000,
                confirmedValue: 520000,
                review: {
                  id: "DEMO-review-budget",
                  reviewSequence: 1,
                  action: "CORRECT",
                  correctedValue: 520000,
                  note: null,
                  actorUserId: "DEMO-customer",
                  reviewedAt: "2026-12-04T00:00:00.000Z",
                },
              }
            : {
                kind: "ADVISOR_MESSAGE",
                value: 530000,
                messageId: "DEMO-message-1",
                conversationId: "DEMO-conversation-1",
                provider: "MOCK",
                updatedById: "DEMO-customer",
                updatedAt: "2026-12-04T01:00:00.000Z",
              },
        floorCount: {
          kind: "DOCUMENT_CONFIRMED",
          fileId: "DEMO-file-1",
          fileVersionId: "DEMO-file-v1",
          extractionId: "DEMO-extraction-1",
          extractionFieldId: "DEMO-field-floor",
          pageNumber: 1,
          sourceText: "Floors: 8",
          sourceRef: "pdf:page:1:item:2",
          positionData: { x: 72, y: 648 },
          originalValue: 8,
          confirmedValue: 8,
          review: {
            id: "DEMO-review-floor",
            reviewSequence: 1,
            action: "CONFIRM",
            correctedValue: null,
            note: null,
            actorUserId: "DEMO-customer",
            reviewedAt: "2026-12-04T00:00:00.000Z",
          },
        },
      },
      missingFields: [],
      professionalReviewRequired: true,
    },
    missingFields: [],
    professionalReviewRequired: true,
    updatedAt: new Date("2026-12-04T01:00:00.000Z"),
  };
}

function selectionRun(requirementRecord: RequirementRecord) {
  return {
    id: `DEMO-selection-${requirementRecord.version}`,
    projectId: project.id,
    requirementId: requirementRecord.id,
    status: "COMPLETED" as const,
    rulesVersion: "DEMO_MOCK",
    result: selectionResult,
    createdAt: new Date("2026-12-04T02:00:00.000Z"),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.project.findUnique.mockResolvedValue(project);
  mocks.prisma.fileVersion.findMany.mockResolvedValue([
    {
      id: "DEMO-file-v1",
      fileId: "DEMO-file-1",
      file: { projectId: project.id },
    },
  ]);
  mocks.prisma.fileExtraction.findMany.mockResolvedValue([
    {
      id: "DEMO-extraction-1",
      fileVersionId: "DEMO-file-v1",
    },
  ]);
  mocks.prisma.extractionField.findMany.mockImplementation(
    async (input: { where?: { id?: unknown } }) =>
      input.where?.id
        ? [
            {
              id: "DEMO-field-budget",
              extractionId: "DEMO-extraction-1",
              fieldKey: "budgetMax",
            },
            {
              id: "DEMO-field-floor",
              extractionId: "DEMO-extraction-1",
              fieldKey: "floorCount",
            },
          ]
        : [
            {
              fieldKey: "shaftWidthMm",
              fieldLabel: "井道宽度",
              pageNumber: 1,
              sourceText: "Shaft width: 2200 mm",
              sourceRefs: [{ sourceRef: "pdf:page:1:item:9" }],
            },
          ],
  );
});

describe("document review report", () => {
  it("builds a customer-safe report without handoff or quote material", async () => {
    const current = requirement(5, 530000);
    mocks.getLatestRequirement.mockResolvedValue(current);
    mocks.listSelectionRuns.mockResolvedValue([selectionRun(current)]);

    const result = await loadCustomerDocumentReviewReport(
      project.id,
      true,
    );
    expect(result.available).toBe(true);
    if (!result.available) {
      throw new Error("REPORT_UNAVAILABLE");
    }
    expect(result.report).toMatchObject({
      audience: "CUSTOMER",
      requirement: { id: current.id, version: 5 },
      selection: {
        primaryRecommendation: { modelCode: "B300", dataClassification: "DEMO_MOCK" },
      },
    });
    expect(result.report).not.toHaveProperty("handoff");
    expect(result.report).not.toHaveProperty("notes");
    expect(result.report).not.toHaveProperty("quoteDrafts");
    expect(result.report).not.toHaveProperty("reviewOpinions");
    expect(
      result.report.fields.find((field) => field.fieldKey === "budgetMax"),
    ).toMatchObject({
      currentValue: 530000,
      source: {
        kind: "ADVISOR_MESSAGE",
        messageId: "DEMO-message-1",
      },
    });
    expect(result.report.professionalReviewItems).toEqual([
      {
        fieldKey: "shaftWidthMm",
        label: "井道宽度",
        pageNumber: 1,
        sourceRef: "pdf:page:1:item:9",
        sourceText: "Shaft width: 2200 mm",
      },
    ]);
  });

  it("keeps project data but hides PDF excerpts without project file.read", async () => {
    const current = requirement(5, 530000);
    mocks.getLatestRequirement.mockResolvedValue(current);
    mocks.listSelectionRuns.mockResolvedValue([selectionRun(current)]);

    const result = await loadCustomerDocumentReviewReport(
      project.id,
      false,
    );
    expect(result.available).toBe(true);
    if (!result.available) {
      throw new Error("REPORT_UNAVAILABLE");
    }
    expect(
      result.report.fields.find((field) => field.fieldKey === "floorCount"),
    ).toMatchObject({
      currentValue: 8,
      source: {
        kind: "DOCUMENT_CONFIRMED",
        state: "REDACTED_PERMISSION",
      },
    });
    expect(
      result.report.fields.find((field) => field.fieldKey === "budgetMax"),
    ).toMatchObject({
      currentValue: 530000,
      source: { kind: "ADVISOR_MESSAGE" },
    });
    expect(result.report.professionalReviewItems).toEqual([]);
    expect(result.report.professionalReviewNotice).toContain("file.read");
    const serialized = JSON.stringify(result.report);
    expect(serialized).not.toContain("pdf:page:1:item:2");
    expect(serialized).not.toContain("Shaft width: 2200 mm");
    expect(serialized).not.toContain("DEMO-file-v1");
  });

  it("keeps the current value but hides excerpts when provenance is missing", async () => {
    const current = requirement(5, 530000);
    delete current.fields.fieldProvenance?.floorCount;
    mocks.getLatestRequirement.mockResolvedValue(current);
    mocks.listSelectionRuns.mockResolvedValue([selectionRun(current)]);

    const result = await loadCustomerDocumentReviewReport(
      project.id,
      true,
    );
    expect(result.available).toBe(true);
    if (!result.available) {
      throw new Error("REPORT_UNAVAILABLE");
    }
    expect(
      result.report.fields.find((field) => field.fieldKey === "floorCount"),
    ).toMatchObject({
      currentValue: 8,
      source: null,
    });
    const serialized = JSON.stringify(result.report);
    expect(serialized).not.toContain("pdf:page:1:item:2");
    expect(serialized).not.toContain("Floors: 8");
    expect(serialized).not.toContain("DEMO-file-v1");
  });

  it("uses the exact bound requirement and selection for a sales report", async () => {
    const bound = requirement(2, 520000);
    const run = selectionRun(bound);
    const handoff: SalesHandoffRecord = {
      id: "DEMO-handoff-old",
      projectId: project.id,
      projectName: project.name,
      status: "IN_FOLLOW_UP",
      summary: "DEMO_MOCK old internal summary",
      budgetConcern: "DEMO_MOCK budget concern",
      createdAt: new Date("2026-12-04T01:30:00.000Z"),
      updatedAt: new Date("2026-12-04T03:00:00.000Z"),
      boundRequirementId: bound.id,
      boundSelectionRunId: run.id,
      assignedToId: "DEMO-sales",
      requirement: bound,
      selectionState: "CURRENT_COMPLETED",
      selectionActionable: true,
      currentSelectionStatus: "COMPLETED",
      handoffRequiresReview: false,
      selectionRuns: [run],
      selectionRun: run,
      notes: [],
      followUpNotes: [],
    };

    const result = await loadSalesHandoffDocumentReviewReport({
      projectId: project.id,
      handoffId: "DEMO-handoff-old",
      handoff,
    });
    expect(result.available).toBe(true);
    if (!result.available) {
      throw new Error("REPORT_UNAVAILABLE");
    }
    expect(result.report.requirement).toMatchObject({
      id: bound.id,
      version: 2,
    });
    expect(
      result.report.fields.find((field) => field.fieldKey === "budgetMax"),
    ).toMatchObject({
      currentValue: 520000,
      source: {
        kind: "DOCUMENT_CONFIRMED",
        state: "AVAILABLE",
        originalValue: 500000,
        confirmedValue: 520000,
      },
    });
    expect(result.report.handoff).toMatchObject({
      id: "DEMO-handoff-old",
      summary: "DEMO_MOCK old internal summary",
    });
  });

  it("hides excerpts when a historical source does not belong to the current project", async () => {
    const bound = requirement(2, 520000);
    const run = selectionRun(bound);
    const handoff: SalesHandoffRecord = {
      id: "DEMO-handoff-cross-project-source",
      projectId: project.id,
      projectName: project.name,
      status: "IN_FOLLOW_UP",
      summary: null,
      budgetConcern: null,
      createdAt: new Date("2026-12-04T01:30:00.000Z"),
      updatedAt: new Date("2026-12-04T03:00:00.000Z"),
      boundRequirementId: bound.id,
      boundSelectionRunId: run.id,
      assignedToId: null,
      requirement: bound,
      selectionState: "CURRENT_COMPLETED",
      selectionActionable: true,
      currentSelectionStatus: "COMPLETED",
      handoffRequiresReview: false,
      selectionRuns: [run],
      selectionRun: run,
      notes: [],
      followUpNotes: [],
    };
    mocks.prisma.fileVersion.findMany.mockResolvedValue([
      {
        id: "DEMO-file-v1",
        fileId: "DEMO-file-1",
        file: { projectId: "DEMO-other-project" },
      },
    ]);

    const result = await loadSalesHandoffDocumentReviewReport({
      projectId: project.id,
      handoffId: handoff.id,
      handoff,
    });
    expect(result.available).toBe(true);
    if (!result.available) {
      throw new Error("REPORT_UNAVAILABLE");
    }
    expect(
      result.report.fields.find((field) => field.fieldKey === "budgetMax"),
    ).toMatchObject({
      currentValue: 520000,
      source: {
        kind: "DOCUMENT_CONFIRMED",
        state: "UNAVAILABLE",
      },
    });
    expect(result.report.professionalReviewItems).toEqual([]);
    expect(result.report.professionalReviewNotice).toContain(
      "不属于当前项目",
    );
    const serialized = JSON.stringify(result.report);
    expect(serialized).not.toContain("Budget: 400000-500000 CNY");
    expect(serialized).not.toContain("pdf:page:1:item:4");
    expect(serialized).not.toContain("DEMO-file-v1");
  });

  it("reports a clear unavailable state for missing or inconsistent bindings", async () => {
    const handoff: SalesHandoffRecord = {
      id: "DEMO-handoff-incomplete",
      projectId: project.id,
      projectName: project.name,
      status: "IN_FOLLOW_UP",
      summary: null,
      budgetConcern: null,
      createdAt: new Date("2026-12-04T01:30:00.000Z"),
      updatedAt: new Date("2026-12-04T03:00:00.000Z"),
      boundRequirementId: "DEMO-requirement-v2",
      boundSelectionRunId: null,
      assignedToId: null,
      requirement: requirement(2, 520000),
      selectionState: "STALE",
      selectionActionable: false,
      currentSelectionStatus: null,
      handoffRequiresReview: true,
      selectionRuns: [],
      selectionRun: null,
      notes: [],
      followUpNotes: [],
    };

    const result = await loadSalesHandoffDocumentReviewReport({
      projectId: project.id,
      handoffId: "DEMO-handoff-incomplete",
      handoff,
    });
    expect(result).toEqual({
      available: false,
      title: "报告不可用",
      message:
        "该销售交接缺少绑定需求或绑定选型，无法生成资料核对报告。",
    });
  });

  it("does not disclose a handoff from another project", async () => {
    const handoff: SalesHandoffRecord = {
      id: "DEMO-handoff-old",
      projectId: project.id,
      projectName: project.name,
      status: "IN_FOLLOW_UP",
      summary: null,
      budgetConcern: null,
      createdAt: new Date("2026-12-04T01:30:00.000Z"),
      updatedAt: new Date("2026-12-04T03:00:00.000Z"),
      boundRequirementId: "DEMO-requirement-v2",
      boundSelectionRunId: "DEMO-selection-2",
      assignedToId: null,
      requirement: requirement(2, 520000),
      selectionState: "CURRENT_COMPLETED",
      selectionActionable: true,
      currentSelectionStatus: "COMPLETED",
      handoffRequiresReview: false,
      selectionRuns: [selectionRun(requirement(2, 520000))],
      selectionRun: selectionRun(requirement(2, 520000)),
      notes: [],
      followUpNotes: [],
    };

    await expect(
      loadSalesHandoffDocumentReviewReport({
        projectId: "DEMO-other-project",
        handoffId: "DEMO-handoff-old",
        handoff,
      }),
    ).rejects.toMatchObject({
      code: "REPORT_NOT_FOUND",
      status: 404,
    });
  });
});
