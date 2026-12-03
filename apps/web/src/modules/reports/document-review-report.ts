import type {
  InstallationScenario,
  RequirementDraft,
  RequirementFieldProvenance,
} from "@elevator/contracts";

import type { SelectionResult } from "../../../../../packages/selection-engine/src/index";
import { AppError } from "@/server/http/errors";
import { prisma } from "@/server/prisma";
import {
  getLatestRequirement,
  listSelectionRuns,
} from "@/modules/mvp/store";
import type {
  RequirementRecord,
  SalesHandoffRecord,
} from "@/modules/mvp/types";
import { resolveCurrentSelectionRun } from "@/modules/workbench/selection-consistency";
import {
  getMissingFieldLabels,
  getRequirementFieldLabel,
} from "@/modules/workbench/presentation";

const REPORTABLE_FIELD_KEYS = [
  "buildingUse",
  "buildingType",
  "floorCount",
  "floorHeight",
  "buildingHeight",
  "budgetMin",
  "budgetMax",
  "externalInstallationAllowed",
  "buildingDescription",
  "siteConditions",
  "drawingStatus",
  "existingElevatorDescription",
  "renovationGoal",
] as const;

export interface DocumentReviewReportField {
  fieldKey: string;
  label: string;
  currentValue: unknown;
  fieldSource: string | null;
  provenance: RequirementFieldProvenance | null;
}

export interface ProfessionalReviewReportItem {
  fieldKey: string;
  label: string;
  pageNumber: number | null;
  sourceRef: string | null;
  sourceText: string | null;
}

export interface PrimarySelectionReport {
  manufacturer: string;
  brand: string;
  modelCode: string;
  name: string;
  price: {
    currency: string;
    minimumAmount: number | null;
    maximumAmount: number | null;
    validityStatus: string;
  } | null;
  dataClassification: "DEMO_MOCK" | "OPERATIONAL";
}

export interface DocumentReviewReport {
  audience: "CUSTOMER" | "SALES";
  generatedAt: Date;
  project: {
    id: string;
    projectCode: string;
    name: string;
  };
  requirement: {
    id: string;
    version: number;
    status: "CUSTOMER_CONFIRMED";
    installationScenario: InstallationScenario;
    missingFields: string[];
  };
  fields: DocumentReviewReportField[];
  professionalReviewItems: ProfessionalReviewReportItem[];
  selection: {
    id: string;
    status: "COMPLETED";
    rulesVersion: string;
    createdAt: Date;
    primaryRecommendation: PrimarySelectionReport | null;
  };
  handoff?: {
    id: string;
    status: string;
    summary: string | null;
    budgetConcern: string | null;
    updatedAt: Date;
  };
}

export type DocumentReviewReportResult =
  | {
      available: true;
      report: DocumentReviewReport;
    }
  | {
      available: false;
      title: string;
      message: string;
    };

interface ProjectRow {
  id: string;
  projectCode: string;
  name: string;
}

interface ProfessionalFieldRow {
  fieldKey: string;
  fieldLabel: string;
  pageNumber: number | null;
  sourceText: string | null;
  sourceRefs: unknown;
}

function unavailable(
  title: string,
  message: string,
): DocumentReviewReportResult {
  return { available: false, title, message };
}

function firstSourceRef(sourceRefs: unknown): {
  sourceRef: string | null;
} {
  if (!Array.isArray(sourceRefs)) {
    return { sourceRef: null };
  }
  const first = sourceRefs[0];
  if (!first || typeof first !== "object") {
    return { sourceRef: null };
  }
  return {
    sourceRef:
      "sourceRef" in first && typeof first.sourceRef === "string"
        ? first.sourceRef
        : null,
  };
}

function reportFields(
  requirement: RequirementRecord,
): DocumentReviewReportField[] {
  const current = requirement.fields as unknown as Record<
    string,
    unknown
  >;
  return REPORTABLE_FIELD_KEYS.flatMap((fieldKey) => {
    const value = current[fieldKey];
    if (value === undefined) {
      return [];
    }
    return [
      {
        fieldKey,
        label: getRequirementFieldLabel(fieldKey),
        currentValue: value,
        fieldSource: requirement.fields.fieldSources?.[fieldKey] ?? null,
        provenance:
          requirement.fields.fieldProvenance?.[fieldKey] ?? null,
      },
    ];
  });
}

function primarySelection(
  result: SelectionResult,
): PrimarySelectionReport | null {
  const recommendation = result.recommendations[0];
  if (!recommendation) {
    return null;
  }
  return {
    manufacturer: recommendation.product.manufacturer,
    brand: recommendation.product.brand,
    modelCode: recommendation.product.modelCode,
    name: recommendation.product.name,
    price: recommendation.product.price
      ? {
          currency: recommendation.product.price.currency,
          minimumAmount:
            recommendation.product.price.minimumAmount ?? null,
          maximumAmount:
            recommendation.product.price.maximumAmount ?? null,
          validityStatus:
            recommendation.product.price.validityStatus,
        }
      : null,
    dataClassification: recommendation.dataClassification,
  };
}

async function projectForReport(
  projectId: string,
): Promise<ProjectRow> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, projectCode: true, name: true },
  });
  if (!project) {
    throw new AppError("PROJECT_NOT_FOUND", "项目不存在。", 404);
  }
  return project;
}

async function professionalReviewItems(
  requirement: RequirementRecord,
): Promise<ProfessionalReviewReportItem[]> {
  const extractionId =
    requirement.fields.fieldSources?._documentExtractionId;
  if (!extractionId) {
    return [];
  }
  const fields = await prisma.extractionField.findMany({
    where: {
      extractionId,
      fieldClassification: "PROFESSIONAL",
    },
    orderBy: [{ pageNumber: "asc" }, { fieldLabel: "asc" }],
    select: {
      fieldKey: true,
      fieldLabel: true,
      pageNumber: true,
      sourceText: true,
      sourceRefs: true,
    },
  });
  return fields.map((field: ProfessionalFieldRow) => ({
    fieldKey: field.fieldKey,
    label: field.fieldLabel,
    pageNumber: field.pageNumber,
    sourceRef: firstSourceRef(field.sourceRefs).sourceRef,
    sourceText: field.sourceText,
  }));
}

async function buildReport(input: {
  audience: "CUSTOMER" | "SALES";
  project: ProjectRow;
  requirement: RequirementRecord;
  selection: {
    id: string;
    status: "COMPLETED";
    rulesVersion: string;
    result: SelectionResult;
    createdAt: Date;
  };
  handoff?: DocumentReviewReport["handoff"];
}): Promise<DocumentReviewReport> {
  return {
    audience: input.audience,
    generatedAt: new Date(),
    project: input.project,
    requirement: {
      id: input.requirement.id,
      version: input.requirement.version,
      status: "CUSTOMER_CONFIRMED",
      installationScenario: input.requirement.installationScenario,
      missingFields: getMissingFieldLabels(
        input.requirement.missingFields,
      ),
    },
    fields: reportFields(input.requirement),
    professionalReviewItems: await professionalReviewItems(
      input.requirement,
    ),
    selection: {
      id: input.selection.id,
      status: "COMPLETED",
      rulesVersion: input.selection.rulesVersion,
      createdAt: input.selection.createdAt,
      primaryRecommendation: primarySelection(input.selection.result),
    },
    ...(input.handoff ? { handoff: input.handoff } : {}),
  };
}

export async function loadCustomerDocumentReviewReport(
  projectId: string,
): Promise<DocumentReviewReportResult> {
  const [project, requirement, selectionRuns] = await Promise.all([
    projectForReport(projectId),
    getLatestRequirement(projectId),
    listSelectionRuns(projectId),
  ]);
  if (!requirement) {
    return unavailable(
      "报告尚不可用",
      "当前项目尚未建立结构化需求。",
    );
  }
  if (requirement.status !== "CUSTOMER_CONFIRMED") {
    return unavailable(
      "报告尚不可用",
      "当前需求尚未由客户确认。",
    );
  }
  const current = resolveCurrentSelectionRun(
    requirement.id,
    selectionRuns,
  );
  if (current.kind !== "CURRENT" || current.run.status !== "COMPLETED") {
    return unavailable(
      "报告尚不可用",
      "当前已确认需求尚无唯一且完成的 DEMO_MOCK 初步选型。",
    );
  }
  return {
    available: true,
    report: await buildReport({
      audience: "CUSTOMER",
      project,
      requirement,
      selection: {
        id: current.run.id,
        status: "COMPLETED",
        rulesVersion: current.run.rulesVersion,
        result: current.run.result,
        createdAt: current.run.createdAt,
      },
    }),
  };
}

export async function loadSalesHandoffDocumentReviewReport(input: {
  projectId: string;
  handoffId: string;
  handoff: SalesHandoffRecord;
}): Promise<DocumentReviewReportResult> {
  const handoff = input.handoff;
  if (
    handoff.id !== input.handoffId ||
    handoff.projectId !== input.projectId
  ) {
    throw new AppError("REPORT_NOT_FOUND", "报告不存在。", 404);
  }
  if (
    !handoff.boundRequirementId ||
    !handoff.boundSelectionRunId
  ) {
    return unavailable(
      "报告不可用",
      "该销售交接缺少绑定需求或绑定选型，无法生成资料核对报告。",
    );
  }
  const boundRequirement = handoff.requirement;
  if (!boundRequirement || boundRequirement.id !== handoff.boundRequirementId) {
    return unavailable(
      "报告不可用",
      "该销售交接的项目、需求与选型绑定不一致。",
    );
  }

  const selection = handoff.selectionRuns.find(
    (run) =>
      run.id === handoff.boundSelectionRunId &&
      run.requirementId === handoff.boundRequirementId,
  );
  if (!selection) {
    return unavailable(
      "报告不可用",
      "绑定的初步选型记录不存在或与需求不一致。",
    );
  }

  const [project, requirement] = await Promise.all([
    projectForReport(input.projectId),
    Promise.resolve(boundRequirement),
  ]);
  if (
    requirement.status !== "CUSTOMER_CONFIRMED" ||
    selection.status !== "COMPLETED"
  ) {
    return unavailable(
      "报告不可用",
      "绑定的需求或选型尚未处于可生成报告的完成状态。",
    );
  }

  return {
    available: true,
    report: await buildReport({
      audience: "SALES",
      project,
      requirement,
      selection: {
        id: selection.id,
        status: "COMPLETED",
        rulesVersion: selection.rulesVersion,
        result: selection.result,
        createdAt: selection.createdAt,
      },
      handoff: {
        id: handoff.id,
        status: handoff.status,
        summary: handoff.summary,
        budgetConcern: handoff.budgetConcern,
        updatedAt: handoff.updatedAt,
      },
    }),
  };
}
