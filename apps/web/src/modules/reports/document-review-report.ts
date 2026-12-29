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
  source: ReportFieldSource;
}

type DocumentConfirmedSource = Extract<
  RequirementFieldProvenance,
  { kind: "DOCUMENT_CONFIRMED" }
>;

export type ReportFieldSource =
  | (DocumentConfirmedSource & { state: "AVAILABLE" })
  | {
      kind: "DOCUMENT_CONFIRMED";
      state: "REDACTED_PERMISSION" | "UNAVAILABLE";
    }
  | Exclude<
      RequirementFieldProvenance,
      { kind: "DOCUMENT_CONFIRMED" }
    >
  | null;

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
  configurationCode?: string;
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
  professionalReviewNotice: string | null;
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

interface SourceChain {
  projectId: string;
  expectedFileId: string | null;
  versions: Map<
    string,
    {
      fileId: string;
      projectId: string;
    }
  >;
  extractions: Map<string, { fileVersionId: string }>;
  fields: Map<string, { extractionId: string; fieldKey: string }>;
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
  sourceChain: SourceChain | null,
  includeFileSourceText: boolean,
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
        source: reportFieldSource({
          fieldKey,
          provenance:
            requirement.fields.fieldProvenance?.[fieldKey] ?? null,
          sourceChain,
          includeFileSourceText,
        }),
      },
    ];
  });
}

function reportFieldSource(input: {
  fieldKey: string;
  provenance: RequirementFieldProvenance | null;
  sourceChain: SourceChain | null;
  includeFileSourceText: boolean;
}): ReportFieldSource {
  const provenance = input.provenance;
  if (!provenance) {
    return null;
  }
  if (provenance.kind !== "DOCUMENT_CONFIRMED") {
    return provenance;
  }
  if (!input.includeFileSourceText) {
    return {
      kind: "DOCUMENT_CONFIRMED",
      state: "REDACTED_PERMISSION",
    };
  }
  const version = input.sourceChain?.versions.get(
    provenance.fileVersionId,
  );
  const extraction = input.sourceChain?.extractions.get(
    provenance.extractionId,
  );
  const field = input.sourceChain?.fields.get(
    provenance.extractionFieldId,
  );
  const available =
    version?.fileId === provenance.fileId &&
    version.projectId === input.sourceChain?.projectId &&
    extraction?.fileVersionId === provenance.fileVersionId &&
    field?.extractionId === provenance.extractionId &&
    field.fieldKey === input.fieldKey;
  return available
    ? {
        ...provenance,
        state: "AVAILABLE",
      }
    : {
        kind: "DOCUMENT_CONFIRMED",
        state: "UNAVAILABLE",
      };
}

async function loadSourceChain(
  requirement: RequirementRecord,
): Promise<SourceChain> {
  const documentSources = Object.values(
    requirement.fields.fieldProvenance ?? {},
  ).filter(
    (
      source,
    ): source is Extract<
      RequirementFieldProvenance,
      { kind: "DOCUMENT_CONFIRMED" }
    > => source.kind === "DOCUMENT_CONFIRMED",
  );
  const extractionId =
    requirement.fields.fieldSources?._documentExtractionId;
  const fileVersionId =
    requirement.fields.fieldSources?._documentFileVersionId;
  const fileId = requirement.fields.fieldSources?._documentFileId;

  const versionIds = new Set(
    documentSources.map((source) => source.fileVersionId),
  );
  const extractionIds = new Set(
    documentSources.map((source) => source.extractionId),
  );
  const fieldIds = new Set(
    documentSources.map((source) => source.extractionFieldId),
  );
  if (extractionId) extractionIds.add(extractionId);
  if (fileVersionId) versionIds.add(fileVersionId);

  const [versions, extractions, fields] = await Promise.all([
    prisma.fileVersion.findMany({
      where: { id: { in: [...versionIds] }, fulfillmentInternal: false },
      select: {
        id: true,
        fileId: true,
        file: { select: { projectId: true } },
      },
    }),
    prisma.fileExtraction.findMany({
      where: { id: { in: [...extractionIds] } },
      select: { id: true, fileVersionId: true },
    }),
    prisma.extractionField.findMany({
      where: { id: { in: [...fieldIds] } },
      select: { id: true, extractionId: true, fieldKey: true },
    }),
  ]);
  return {
    projectId: requirement.projectId,
    expectedFileId: fileId ?? null,
    versions: new Map(
      versions.map((version) => [
        version.id,
        {
          fileId: version.fileId,
          projectId: version.file.projectId,
        },
      ]),
    ),
    extractions: new Map(
      extractions.map((extraction) => [
        extraction.id,
        { fileVersionId: extraction.fileVersionId },
      ]),
    ),
    fields: new Map(
      fields.map((field) => [
        field.id,
        {
          extractionId: field.extractionId,
          fieldKey: field.fieldKey,
        },
      ]),
    ),
  };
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
    ...(recommendation.product.configurationCode
      ? {
          configurationCode:
            recommendation.product.configurationCode,
        }
      : {}),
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
  extractionId: string,
): Promise<ProfessionalReviewReportItem[]> {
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

function hasValidProfessionalSource(
  requirement: RequirementRecord,
  sourceChain: SourceChain,
): boolean {
  const extractionId =
    requirement.fields.fieldSources?._documentExtractionId;
  const fileVersionId =
    requirement.fields.fieldSources?._documentFileVersionId;
  if (!extractionId || !fileVersionId || !sourceChain.expectedFileId) {
    return false;
  }
  const version = sourceChain.versions.get(fileVersionId);
  const extraction = sourceChain.extractions.get(extractionId);
  return (
    version?.fileId === sourceChain.expectedFileId &&
    version.projectId === sourceChain.projectId &&
    extraction?.fileVersionId === fileVersionId
  );
}

async function buildReport(input: {
  audience: "CUSTOMER" | "SALES";
  project: ProjectRow;
  requirement: RequirementRecord;
  includeFileSourceText: boolean;
  selection: {
    id: string;
    status: "COMPLETED";
    rulesVersion: string;
    result: SelectionResult;
    createdAt: Date;
  };
  handoff?: DocumentReviewReport["handoff"];
}): Promise<DocumentReviewReport> {
  const sourceChain = input.includeFileSourceText
    ? await loadSourceChain(input.requirement)
    : null;
  const extractionId =
    input.requirement.fields.fieldSources?._documentExtractionId;
  const professionalSourceAvailable =
    Boolean(sourceChain && extractionId) &&
    hasValidProfessionalSource(input.requirement, sourceChain!);
  const professionalReviewItemsResult =
    professionalSourceAvailable && extractionId
      ? await professionalReviewItems(extractionId)
      : [];
  const professionalReviewNotice = !input.includeFileSourceText
    ? "当前账号缺少项目级 file.read，PDF 摘录和原文位置未载入。"
    : !professionalSourceAvailable
      ? "历史资料来源不属于当前项目或归属链不完整，原文未载入。"
      : null;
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
    fields: reportFields(
      input.requirement,
      sourceChain,
      input.includeFileSourceText,
    ),
    professionalReviewItems: professionalReviewItemsResult,
    professionalReviewNotice,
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
  includeFileSourceText: boolean,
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
      includeFileSourceText,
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
      includeFileSourceText: true,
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
