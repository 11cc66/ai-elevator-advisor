import type {
  RequirementRecord,
  SelectionRunRecord,
} from "../mvp/types";

export const SALES_SCREENING_DISCLAIMER =
  "仅用于首次勘察准备，不是正式报价，也不构成工程适配结论或专业审核结果。";

export function isOldBuildingAdditionRequirement(
  requirement: Pick<
    RequirementRecord,
    "installationScenario"
  > | null,
): boolean {
  return (
    requirement?.installationScenario ===
    "OLD_BUILDING_ADDITION"
  );
}

export type SalesScreeningAvailability = "AVAILABLE" | "UNAVAILABLE";

export type SalesScreeningSiteKey =
  | "shaftWidthMm"
  | "shaftDepthMm"
  | "pitDepthMm"
  | "overheadMm";

export type SalesScreeningSiteStatus =
  | "MISSING_MEASUREMENT"
  | "CANDIDATE_DATA_MISSING"
  | "NO_CLEAR_CONFLICT"
  | "CONFLICT"
  | "UNKNOWN";

export type SalesScreeningGroup =
  | "PRIMARY"
  | "ALTERNATIVE"
  | "IMPROVEMENT"
  | "OVER_BUDGET"
  | "UNMET"
  | "UNKNOWN_SPEC"
  | "BUDGET_UNKNOWN";

export interface SalesScreeningBudgetSummary {
  status:
    | "WITHIN_BUDGET"
    | "OVER_BUDGET"
    | "UNKNOWN"
    | "NOT_APPLICABLE";
  label: string;
  currency: string;
  totalAmount?: number;
  referenceBudgetMax?: number;
  deltaAmount?: number;
  reason?: string;
}

export interface SalesScreeningCandidateSummary {
  productId: string;
  productLabel: string;
  productName: string | null;
  group: SalesScreeningGroup;
  groupLabel: string;
  comparable: boolean;
  dataClassification: string | null;
  budget: SalesScreeningBudgetSummary;
  reasons: string[];
}

export interface SalesScreeningConflictSummary {
  key: SalesScreeningSiteKey | string;
  label: string;
  message: string;
  measuredMm?: number;
  candidateRequirementMm?: number;
}

export interface SalesScreeningExcludedCandidateSummary {
  productId: string;
  productLabel: string;
  productName: string | null;
  dataClassification: string | null;
  reasons: string[];
  conflicts: SalesScreeningConflictSummary[];
}

export interface SalesScreeningSiteCheckSummary {
  key: SalesScreeningSiteKey;
  label: string;
  status: SalesScreeningSiteStatus;
  statusLabel: string;
  message: string;
  measuredMm?: number;
  measuredSource?: string;
  recordedValueMm?: number;
  recordedSource?: string;
  candidateRequirementValues: number[];
}

export interface SalesInitialScreeningSummary {
  availability: SalesScreeningAvailability;
  unavailableReason: string | null;
  requirementId: string | null;
  requirementVersion: number | null;
  requirementStatus: string | null;
  selectionRunId: string | null;
  selectionStatus: string | null;
  rulesVersion: string | null;
  stopCount: number | null;
  referenceBudgetMax: number | null;
  wheelchairAccessRequired: boolean | null;
  candidates: SalesScreeningCandidateSummary[];
  excludedCandidates: SalesScreeningExcludedCandidateSummary[];
  siteChecks: SalesScreeningSiteCheckSummary[];
  notes: string[];
}

type SalesScreeningRunInput = Pick<
  SelectionRunRecord,
  "id" | "requirementId" | "status" | "rulesVersion"
> & {
  result: unknown;
  projectId?: string;
  inputSnapshot?: unknown;
};

const SITE_DEFINITIONS = [
  { key: "shaftWidthMm", label: "井道净宽" },
  { key: "shaftDepthMm", label: "井道净深" },
  { key: "pitDepthMm", label: "底坑深度" },
  { key: "overheadMm", label: "顶层高度" },
] as const satisfies ReadonlyArray<{
  key: SalesScreeningSiteKey;
  label: string;
}>;

const CANDIDATE_GROUP_DEFINITIONS = [
  {
    resultKey: "recommendations",
    group: "PRIMARY",
    label: "首选方案",
    comparable: true,
  },
  {
    resultKey: "alternatives",
    group: "ALTERNATIVE",
    label: "备选方案",
    comparable: true,
  },
  {
    resultKey: "improvementCandidates",
    group: "IMPROVEMENT",
    label: "值得比较",
    comparable: true,
  },
  {
    resultKey: "overBudgetCandidates",
    group: "OVER_BUDGET",
    label: "预算外对照",
    comparable: true,
  },
  {
    resultKey: "unmetCandidates",
    group: "UNMET",
    label: "不满足需求",
    comparable: false,
  },
  {
    resultKey: "unknownCandidates",
    group: "UNKNOWN_SPEC",
    label: "关键规格未知",
    comparable: false,
  },
  {
    resultKey: "budgetUnknownCandidates",
    group: "BUDGET_UNKNOWN",
    label: "总预算暂不可判断",
    comparable: false,
  },
] as const;

const SITE_STATUS_LABELS: Record<
  SalesScreeningSiteStatus,
  string
> = {
  MISSING_MEASUREMENT: "待现场测量",
  CANDIDATE_DATA_MISSING: "候选尺寸待确认",
  NO_CLEAR_CONFLICT: "仍需现场复核",
  CONFLICT: "存在尺寸冲突",
  UNKNOWN: "待核实",
};

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function asRecord(
  value: unknown,
): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : null;
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : null;
}

function readPositiveNumber(value: unknown): number | null {
  const number = readFiniteNumber(value);
  return number !== null && number > 0 ? number : null;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => readString(item))
    .filter((item): item is string => item !== null);
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function formatAmount(
  value: number,
  currency = "CNY",
): string {
  const normalized = currency.trim().toUpperCase();
  const amount = value.toLocaleString("zh-CN");
  return normalized === "" || normalized === "CNY"
    ? `¥${amount}`
    : `${currency.trim()} ${amount}`;
}

function formatPercent(value: number): string {
  return Number(value.toFixed(1)).toLocaleString("zh-CN");
}

function readSiteStatus(
  value: unknown,
): SalesScreeningSiteStatus | null {
  if (
    value === "MISSING_MEASUREMENT" ||
    value === "CANDIDATE_DATA_MISSING" ||
    value === "NO_CLEAR_CONFLICT" ||
    value === "CONFLICT" ||
    value === "UNKNOWN"
  ) {
    return value;
  }
  return null;
}

function isSiteKey(value: string): value is SalesScreeningSiteKey {
  return SITE_DEFINITIONS.some((definition) => definition.key === value);
}

function siteLabel(key: string): string {
  return (
    SITE_DEFINITIONS.find((definition) => definition.key === key)
      ?.label ?? key
  );
}

function productSummary(value: unknown): {
  productId: string;
  productLabel: string;
  productName: string | null;
} {
  const product = asRecord(value);
  const productId =
    readString(product?.productId) ??
    `unknown-product-${readString(product?.modelCode) ?? "missing"}`;
  const modelCode = readString(product?.modelCode);
  const configurationCode = readString(
    product?.configurationCode,
  );
  const modelLabel = [
    modelCode,
    configurationCode
      ? `配置 ${configurationCode}`
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
  const identityParts = [
    readString(product?.manufacturer),
    readString(product?.brand),
    modelLabel || null,
  ].filter((part): part is string => part !== null);
  const productName = readString(product?.name);
  return {
    productId,
    productLabel:
      identityParts.join(" · ") ||
      productName ||
      "候选产品信息缺失",
    productName,
  };
}

function readBudgetSummary(input: {
  candidate: Record<string, unknown>;
  group: SalesScreeningGroup;
  fallbackBudgetMax: number | null;
}): SalesScreeningBudgetSummary {
  const { candidate, group, fallbackBudgetMax } = input;
  const comparison = asRecord(candidate.budgetComparison);
  const currency = readString(comparison?.currency) ?? "CNY";
  const totalAmount = readFiniteNumber(comparison?.totalAmount);
  const referenceBudgetMax =
    readFiniteNumber(comparison?.referenceBudgetMax) ??
    fallbackBudgetMax;
  const totalPriceStatus = readString(
    comparison?.totalPriceStatus,
  );
  const reason = readString(comparison?.totalPriceReason);
  const assessment = readString(candidate.budgetAssessment);

  if (group === "UNMET" || group === "UNKNOWN_SPEC") {
    return {
      status: "NOT_APPLICABLE",
      label:
        group === "UNMET"
          ? "明确不满足需求，不进入预算判断；原始报价仅留档"
          : "关键规格未知，不进入预算判断；原始报价仅留档",
      currency,
      ...(totalAmount !== null ? { totalAmount } : {}),
      ...(referenceBudgetMax !== null
        ? { referenceBudgetMax }
        : {}),
    };
  }

  if (
    totalPriceStatus === "DETERMINED" &&
    totalAmount !== null
  ) {
    if (referenceBudgetMax === null) {
      return {
        status: "UNKNOWN",
        label: "缺少客户参考预算上限，无法计算预算差额",
        currency,
        totalAmount,
        ...(reason ? { reason } : {}),
      };
    }
    const deltaAmount = totalAmount - referenceBudgetMax;
    if (deltaAmount > 0) {
      const percent =
        readFiniteNumber(comparison?.overBudgetPercent) ??
        (referenceBudgetMax > 0
          ? (deltaAmount / referenceBudgetMax) * 100
          : 0);
      return {
        status: "OVER_BUDGET",
        label: `超出参考预算 ${formatAmount(
          deltaAmount,
          currency,
        )}（${formatPercent(percent)}%）`,
        currency,
        totalAmount,
        referenceBudgetMax,
        deltaAmount,
      };
    }
    return {
      status: "WITHIN_BUDGET",
      label:
        deltaAmount === 0
          ? "参考预算内，与参考预算上限持平"
          : `参考预算内，较参考预算上限低 ${formatAmount(
              Math.abs(deltaAmount),
              currency,
            )}`,
      currency,
      totalAmount,
      referenceBudgetMax,
      deltaAmount,
    };
  }

  if (totalPriceStatus === "UNKNOWN" || reason) {
    const conflict =
      comparison?.priceEvidenceConflict === true;
    return {
      status: "UNKNOWN",
      label: `总预算暂不可判断：${
        reason ??
        (conflict
          ? "同口径报价证据冲突，不自行取低价"
          : "缺少可判断的整项报价依据")
      }`,
      currency,
      ...(totalAmount !== null ? { totalAmount } : {}),
      ...(referenceBudgetMax !== null
        ? { referenceBudgetMax }
        : {}),
      ...(reason ? { reason } : {}),
    };
  }

  if (assessment === "WITHIN_BUDGET") {
    return {
      status: "WITHIN_BUDGET",
      label: "参考预算内（初筛快照未记录预算差额）",
      currency,
      ...(totalAmount !== null ? { totalAmount } : {}),
      ...(referenceBudgetMax !== null
        ? { referenceBudgetMax }
        : {}),
    };
  }
  if (
    assessment === "OVER_BUDGET" ||
    assessment === "SLIGHTLY_OVER_BUDGET_IMPROVEMENT"
  ) {
    return {
      status: "OVER_BUDGET",
      label: "超出参考预算（初筛快照未记录预算差额）",
      currency,
      ...(totalAmount !== null ? { totalAmount } : {}),
      ...(referenceBudgetMax !== null
        ? { referenceBudgetMax }
        : {}),
    };
  }

  return {
    status: "UNKNOWN",
    label: "总预算暂不可判断：初筛快照未记录整项报价差额信息",
    currency,
    ...(totalAmount !== null ? { totalAmount } : {}),
    ...(referenceBudgetMax !== null
      ? { referenceBudgetMax }
      : {}),
  };
}

function candidateReasons(input: {
  candidate: Record<string, unknown>;
  group: SalesScreeningGroup;
  comparable: boolean;
  budget: SalesScreeningBudgetSummary;
}): string[] {
  const { candidate, group, comparable, budget } = input;
  const matchingReasons = readStringArray(candidate.matchingReasons);
  const unmatchedConstraints = readStringArray(
    candidate.unmatchedConstraints,
  );
  const warnings = readStringArray(candidate.warnings);
  const reasons = comparable
    ? [...matchingReasons, ...unmatchedConstraints]
    : [...unmatchedConstraints, ...warnings];
  if (group === "BUDGET_UNKNOWN" && budget.reason) {
    reasons.unshift(`总预算暂不可判断：${budget.reason}`);
  }
  const unique = uniqueStrings(reasons);
  return unique.length > 0
    ? unique
    : [
        comparable
          ? "初筛快照未记录候选比较理由。"
          : "初筛快照未记录该候选未进入比较的详细原因。",
      ];
}

function buildUnavailableSummary(input: {
  requirement: Pick<
    RequirementRecord,
    "id" | "version" | "status"
  > | null;
  run: SalesScreeningRunInput | null;
  reason: string;
}): SalesInitialScreeningSummary {
  return {
    availability: "UNAVAILABLE",
    unavailableReason: input.reason,
    requirementId: input.requirement?.id ?? null,
    requirementVersion: input.requirement?.version ?? null,
    requirementStatus: input.requirement?.status ?? null,
    selectionRunId: input.run?.id ?? null,
    selectionStatus: input.run?.status ?? null,
    rulesVersion: input.run?.rulesVersion ?? null,
    stopCount: null,
    referenceBudgetMax: null,
    wheelchairAccessRequired: null,
    candidates: [],
    excludedCandidates: [],
    siteChecks: [],
    notes: [SALES_SCREENING_DISCLAIMER],
  };
}

export function buildSalesInitialScreeningSummary(input: {
  projectId: string;
  boundRequirementId: string | null;
  boundSelectionRunId: string | null;
  requirement: Pick<
    RequirementRecord,
    "id" | "version" | "status" | "fields"
  > | null;
  run: SalesScreeningRunInput | null;
}): SalesInitialScreeningSummary {
  const { projectId, requirement, run } = input;

  if (
    !input.boundRequirementId ||
    !requirement ||
    requirement.id !== input.boundRequirementId
  ) {
    return buildUnavailableSummary({
      requirement: requirement ?? null,
      run,
      reason: "交接绑定的客户需求版本缺失或与项目不一致。",
    });
  }
  if (
    !input.boundSelectionRunId ||
    !run ||
    run.id !== input.boundSelectionRunId ||
    run.requirementId !== requirement.id ||
    (run.projectId !== undefined && run.projectId !== projectId)
  ) {
    return buildUnavailableSummary({
      requirement,
      run: run ?? null,
      reason: "交接绑定的初步选型快照缺失或与绑定需求不一致。",
    });
  }
  const result = asRecord(run.result);
  if (!result) {
    return buildUnavailableSummary({
      requirement,
      run,
      reason: "交接绑定的初步选型快照无法读取。",
    });
  }

  const inputSnapshot = asRecord(run.inputSnapshot);
  if (inputSnapshot) {
    const snapshotRequirementId = readString(
      inputSnapshot.requirementId,
    );
    const snapshotRequirementVersion = readFiniteNumber(
      inputSnapshot.requirementVersion,
    );
    const snapshotProjectId = readString(inputSnapshot.projectId);
    if (
      (snapshotRequirementId &&
        snapshotRequirementId !== requirement.id) ||
      (snapshotRequirementVersion !== null &&
        snapshotRequirementVersion !== requirement.version) ||
      (snapshotProjectId && snapshotProjectId !== projectId)
    ) {
      return buildUnavailableSummary({
        requirement,
        run,
        reason:
          "选型输入快照与交接绑定的需求版本或项目不一致，不能展示为可信初筛。",
      });
    }
  }

  const confirmedFields = asRecord(
    inputSnapshot?.confirmedFields,
  );
  const requirementFields = asRecord(
    requirement.fields,
  ) as Record<string, unknown> | null;
  const fieldRecord = requirementFields ?? {};
  const derivedTargets = asRecord(result.derivedTargets);
  const stopCount =
    readPositiveNumber(fieldRecord.stopCount) ??
    readPositiveNumber(confirmedFields?.stopCount) ??
    readPositiveNumber(derivedTargets?.stopCount);
  const wheelchairValue =
    typeof fieldRecord.wheelchairAccessRequired === "boolean"
      ? fieldRecord.wheelchairAccessRequired
      : typeof confirmedFields?.wheelchairAccessRequired ===
          "boolean"
        ? confirmedFields.wheelchairAccessRequired
        : null;

  const groupRecords: Array<{
    candidate: Record<string, unknown>;
    group: SalesScreeningGroup;
    label: string;
    comparable: boolean;
    index: number;
  }> = [];
  for (const definition of CANDIDATE_GROUP_DEFINITIONS) {
    const rows = result[definition.resultKey];
    if (!Array.isArray(rows)) {
      continue;
    }
    rows.forEach((row, index) => {
      const candidate = asRecord(row);
      if (!candidate) {
        return;
      }
      if (
        definition.group === "PRIMARY" &&
        index > 0
      ) {
        groupRecords.push({
          candidate,
          group: "ALTERNATIVE",
          label: "备选方案",
          comparable: true,
          index,
        });
        return;
      }
      groupRecords.push({
        candidate,
        group: definition.group,
        label: definition.label,
        comparable: definition.comparable,
        index,
      });
    });
  }

  const excludedRows = Array.isArray(result.excludedCandidates)
    ? result.excludedCandidates
    : [];
  const excludedCandidates: SalesScreeningExcludedCandidateSummary[] =
    [];
  const excludedConflicts = new Map<
    SalesScreeningSiteKey,
    Array<{
      message: string;
      measuredMm?: number;
      candidateRequirementMm?: number;
    }>
  >();

  for (const row of excludedRows) {
    const record = asRecord(row);
    if (!record) {
      continue;
    }
    const product = productSummary(record.product);
    const conflictItems = Array.isArray(record.conflictItems)
      ? record.conflictItems
      : [];
    const conflicts: SalesScreeningConflictSummary[] = [];
    for (const itemValue of conflictItems) {
      const item = asRecord(itemValue);
      if (!item) {
        continue;
      }
      const key = readString(item.key) ?? "unknown";
      const message =
        readString(item.message) ?? "现场尺寸与候选要求存在冲突。";
      const measuredMm = readPositiveNumber(item.measuredMm) ?? undefined;
      const candidateRequirementMm =
        readPositiveNumber(item.candidateRequirementMm) ?? undefined;
      conflicts.push({
        key,
        label: readString(item.label) ?? siteLabel(key),
        message,
        ...(measuredMm !== undefined ? { measuredMm } : {}),
        ...(candidateRequirementMm !== undefined
          ? { candidateRequirementMm }
          : {}),
      });
      if (isSiteKey(key)) {
        const list = excludedConflicts.get(key) ?? [];
        list.push({
          message,
          ...(measuredMm !== undefined ? { measuredMm } : {}),
          ...(candidateRequirementMm !== undefined
            ? { candidateRequirementMm }
            : {}),
        });
        excludedConflicts.set(key, list);
      }
    }
    const reasons = uniqueStrings([
      ...conflicts.map((conflict) => conflict.message),
      ...readStringArray(record.warnings),
    ]);
    excludedCandidates.push({
      productId: product.productId,
      productLabel: product.productLabel,
      productName: product.productName,
      dataClassification:
        readString(record.dataClassification) ?? null,
      reasons:
        reasons.length > 0
          ? reasons
          : ["有来源的现场测量与候选尺寸存在冲突，已排除。"],
      conflicts,
    });
  }

  const budgetCandidates = groupRecords
    .map((entry) => asRecord(entry.candidate.budgetComparison))
    .filter((value): value is Record<string, unknown> =>
      Boolean(value),
    );
  const referenceBudgetMax =
    readPositiveNumber(fieldRecord.budgetMax) ??
    readPositiveNumber(confirmedFields?.budgetMax) ??
    budgetCandidates
      .map((comparison) =>
        readPositiveNumber(comparison.referenceBudgetMax),
      )
      .find((value): value is number => value !== null) ??
    null;

  const candidates = groupRecords.map(
    ({ candidate, group, label, comparable }) => {
      const product = productSummary(candidate.product);
      const budget = readBudgetSummary({
        candidate,
        group,
        fallbackBudgetMax: referenceBudgetMax,
      });
      return {
        productId: product.productId,
        productLabel: product.productLabel,
        productName: product.productName,
        group,
        groupLabel: label,
        comparable,
        dataClassification:
          readString(candidate.dataClassification) ?? null,
        budget,
        reasons: candidateReasons({
          candidate,
          group,
          comparable,
          budget,
        }),
      } satisfies SalesScreeningCandidateSummary;
    },
  );

  const evidenceBySite = new Map<
    SalesScreeningSiteKey,
    Array<{
      status: SalesScreeningSiteStatus;
      message?: string;
      measuredMm?: number;
      measuredSource?: string;
      candidateRequirementMm?: number;
    }>
  >();
  for (const definition of SITE_DEFINITIONS) {
    evidenceBySite.set(definition.key, []);
  }

  for (const { candidate } of groupRecords) {
    const siteVerification = asRecord(candidate.siteVerification);
    const items = Array.isArray(siteVerification?.items)
      ? siteVerification.items
      : [];
    for (const itemValue of items) {
      const item = asRecord(itemValue);
      if (!item) {
        continue;
      }
      const key = readString(item.key);
      const status = readSiteStatus(item.status);
      if (!key || !isSiteKey(key) || !status) {
        continue;
      }
      const list = evidenceBySite.get(key) ?? [];
      list.push({
        status,
        ...(readString(item.message)
          ? { message: readString(item.message) ?? undefined }
          : {}),
        ...(readPositiveNumber(item.measuredMm) !== null
          ? {
              measuredMm:
                readPositiveNumber(item.measuredMm) ?? undefined,
            }
          : {}),
        ...(readString(item.measuredSource)
          ? {
              measuredSource:
                readString(item.measuredSource) ?? undefined,
            }
          : {}),
        ...(readPositiveNumber(item.candidateRequirementMm) !== null
          ? {
              candidateRequirementMm:
                readPositiveNumber(
                  item.candidateRequirementMm,
                ) ?? undefined,
            }
          : {}),
      });
      evidenceBySite.set(key, list);
    }
  }
  for (const [key, conflicts] of excludedConflicts) {
    const list = evidenceBySite.get(key) ?? [];
    for (const conflict of conflicts) {
      list.push({
        status: "CONFLICT",
        message: conflict.message,
        ...(conflict.measuredMm !== undefined
          ? { measuredMm: conflict.measuredMm }
          : {}),
        ...(conflict.candidateRequirementMm !== undefined
          ? {
              candidateRequirementMm:
                conflict.candidateRequirementMm,
            }
          : {}),
      });
    }
    evidenceBySite.set(key, list);
  }

  const snapshotMeasurements = asRecord(
    inputSnapshot?.siteMeasurements,
  );
  const provenance = asRecord(fieldRecord.fieldProvenance);
  const siteChecks = SITE_DEFINITIONS.map((definition) => {
    const evidence = evidenceBySite.get(definition.key) ?? [];
    const conflict = evidence.find(
      (item) => item.status === "CONFLICT",
    );
    const missing = evidence.some(
      (item) => item.status === "MISSING_MEASUREMENT",
    );
    const candidateMissing = evidence.some(
      (item) => item.status === "CANDIDATE_DATA_MISSING",
    );
    const noClear = evidence.some(
      (item) => item.status === "NO_CLEAR_CONFLICT",
    );
    const snapshotMeasurement = asRecord(
      snapshotMeasurements?.[definition.key],
    );
    const recordedValueMm =
      readPositiveNumber(fieldRecord[definition.key]) ??
      readPositiveNumber(
        confirmedFields?.[definition.key],
      ) ??
      undefined;
    const fieldProvenance = asRecord(
      provenance?.[definition.key],
    );
    const provenanceKind = readString(
      fieldProvenance?.kind,
    );
    const recordedSource =
      provenanceKind === "DOCUMENT_CONFIRMED"
        ? "文件确认"
        : provenanceKind === "MANUAL_ENTRY"
          ? "客户表单"
          : provenanceKind === "ADVISOR_MESSAGE"
            ? "顾问补答"
            : recordedValueMm !== undefined
              ? "来源未标记"
              : undefined;
    const measuredMm =
      conflict?.measuredMm ??
      evidence.find(
        (item) => item.measuredMm !== undefined,
      )?.measuredMm ??
      readPositiveNumber(snapshotMeasurement?.valueMm) ??
      undefined;
    const measuredSource =
      evidence.find((item) => item.measuredSource)
        ?.measuredSource ??
      readString(snapshotMeasurement?.source) ??
      undefined;
    const candidateRequirementValues = [
      ...new Set(
        evidence
          .map((item) => item.candidateRequirementMm)
          .filter(
            (item): item is number => item !== undefined,
          ),
      ),
    ].sort((left, right) => left - right);

    let status: SalesScreeningSiteStatus;
    let message: string;
    if (conflict) {
      status = "CONFLICT";
      message =
        conflict.message ??
        "现场记录与候选尺寸存在冲突，需现场复测并保留原始记录。";
    } else if (missing) {
      status = "MISSING_MEASUREMENT";
      message =
        recordedValueMm !== undefined
          ? `可比较，待现场测量（需求记录 ${recordedValueMm} mm，${
              recordedSource ?? "来源未标记"
            }）`
          : "可比较，待现场测量";
    } else if (candidateMissing) {
      status = "CANDIDATE_DATA_MISSING";
      message = "候选尺寸待确认，仍需现场核实。";
    } else if (noClear) {
      status = "NO_CLEAR_CONFLICT";
      message =
        measuredMm !== undefined
          ? `初筛记录 ${measuredMm} mm，未见明显冲突，仍需现场复核。`
          : "初筛未见明显冲突，仍需现场复核。";
    } else {
      status = "UNKNOWN";
      message =
        recordedValueMm !== undefined
          ? `需求记录 ${recordedValueMm} mm（${
              recordedSource ?? "来源未标记"
            }），仍需现场核实。`
          : "初筛快照未记录该尺寸状态，需现场核实。";
    }

    return {
      key: definition.key,
      label: definition.label,
      status,
      statusLabel: SITE_STATUS_LABELS[status],
      message,
      ...(measuredMm !== undefined ? { measuredMm } : {}),
      ...(measuredSource ? { measuredSource } : {}),
      ...(recordedValueMm !== undefined
        ? { recordedValueMm }
        : {}),
      ...(recordedSource ? { recordedSource } : {}),
      candidateRequirementValues,
    } satisfies SalesScreeningSiteCheckSummary;
  });

  const notes = [
    SALES_SCREENING_DISCLAIMER,
    "本摘要只读取交接绑定的需求版本与初步选型快照，不按最新产品库重算历史结果。",
  ];
  if (run.status !== "COMPLETED") {
    notes.push(
      `绑定选型状态为 ${run.status}；仅按已保存快照展示，不代表存在有效推荐。`,
    );
  }

  return {
    availability: "AVAILABLE",
    unavailableReason: null,
    requirementId: requirement.id,
    requirementVersion: requirement.version,
    requirementStatus: requirement.status,
    selectionRunId: run.id,
    selectionStatus: run.status,
    rulesVersion:
      readString(result.rulesVersion) ??
      readString(run.rulesVersion) ??
      null,
    stopCount,
    referenceBudgetMax,
    wheelchairAccessRequired: wheelchairValue,
    candidates,
    excludedCandidates,
    siteChecks,
    notes,
  };
}
