import {
  requirementDraftSchema,
  type RequirementDraft,
} from "@elevator/contracts";

import type {
  RequirementRecord,
  SelectionRunRecord,
} from "../mvp/types";
import { deriveMissingRequirementFields } from "../advisor/missing-fields";

export type BuildingHeightBasisSource =
  | "CUSTOMER_STATED"
  | "DOCUMENT_CONFIRMED"
  | "DERIVED_FROM_FLOOR_COUNT_AND_FLOOR_HEIGHT"
  | "UNAVAILABLE";

export interface BuildingHeightBasis {
  source: BuildingHeightBasisSource;
  valueM: number | null;
}

type HeightBasis =
  | {
      kind: "CUSTOMER_STATED";
      valueM: number;
      label: "客户填写";
      description: string;
    }
  | {
      kind: "DOCUMENT_CONFIRMED";
      valueM: number;
      label: "文件确认";
      description: string;
    }
  | {
      kind: "DERIVED";
      valueM: number;
      label: "按楼层和层高推算";
      description: string;
    }
  | {
      kind: "UNAVAILABLE";
      valueM: null;
      label: "未提供" | "无法读取";
      description: string;
    };

export interface SelectionBasisInput {
  key: string;
  label: string;
  value: string;
  usedByRules: boolean;
  verificationNote?: string;
}

export interface SelectionBasisPresentation {
  availability: "AVAILABLE" | "UNAVAILABLE";
  requirementId: string | null;
  requirementVersion: number | null;
  requirementStatus: string | null;
  confirmedInputs: SelectionBasisInput[];
  heightBasis: HeightBasis;
  rulesVersion: string;
  derivedTargets: {
    stopCount?: number;
    estimatedBuildingHeightM?: number;
    minimumCapacityKg?: number;
    minimumSpeedMps?: number;
  };
  verificationNotes: string[];
}

interface TrustedBasis {
  kind: "TRUSTED";
  requirementId: string;
  requirementVersion: number;
  requirementStatus: "CUSTOMER_CONFIRMED";
  fields: RequirementDraft;
  snapshotBasis: BuildingHeightBasis | null;
}

interface SnapshotIdentity {
  kind: "IDENTITY_ONLY";
  requirementId: string;
  requirementVersion: number;
}

type SnapshotResolution =
  | TrustedBasis
  | SnapshotIdentity
  | "INVALID"
  | null;

type SelectionBasisRun = Pick<
  SelectionRunRecord,
  | "projectId"
  | "requirementId"
  | "rulesVersion"
  | "result"
  | "inputSnapshot"
  | "requirement"
>;

const ruleInputFields = new Set([
  "floorCount",
  "stopCount",
  "floorHeight",
  "buildingHeight",
  "budgetMin",
  "budgetMax",
  "shaftWidthMm",
  "shaftDepthMm",
  "pitDepthMm",
  "overheadMm",
]);

const drawingStatusLabels = {
  NONE: "暂无图纸",
  AVAILABLE_NOT_ANALYZED: "有图纸，尚未解析",
  ANALYSIS_UNAVAILABLE: "图纸解析暂不可用",
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function measurementsEqual(left: number, right: number): boolean {
  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    return false;
  }
  const tolerance =
    Math.max(1, Math.abs(left), Math.abs(right)) * 1e-12;
  return Math.abs(left - right) <= tolerance;
}

function normalizeCalculatedMeasurement(value: number): number {
  return Number(value.toPrecision(15));
}

function legacyDerivedMeasurement(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function businessFieldsEqual(
  left: RequirementDraft,
  right: RequirementDraft,
): boolean {
  const leftFields = businessFields(left);
  const rightFields = businessFields(right);
  for (const key of Object.keys(leftFields) as Array<
    keyof typeof leftFields
  >) {
    const leftValue = leftFields[key];
    const rightValue = rightFields[key];
    if (
      (key === "floorHeight" || key === "buildingHeight") &&
      typeof leftValue === "number" &&
      typeof rightValue === "number"
    ) {
      if (!measurementsEqual(leftValue, rightValue)) {
        return false;
      }
      continue;
    }
    if (JSON.stringify(leftValue) !== JSON.stringify(rightValue)) {
      return false;
    }
  }
  return true;
}

function businessFields(fields: RequirementDraft) {
  return {
    installationScenario: fields.installationScenario,
    buildingUse: fields.buildingUse ?? null,
    buildingType: fields.buildingType ?? null,
    floorCount: fields.floorCount ?? null,
    stopCount: fields.stopCount ?? null,
    floorHeight: fields.floorHeight ?? null,
    buildingHeight: fields.buildingHeight ?? null,
    shaftWidthMm: fields.shaftWidthMm ?? null,
    shaftDepthMm: fields.shaftDepthMm ?? null,
    pitDepthMm: fields.pitDepthMm ?? null,
    overheadMm: fields.overheadMm ?? null,
    budgetMin: fields.budgetMin ?? null,
    budgetMax: fields.budgetMax ?? null,
    externalInstallationAllowed:
      fields.externalInstallationAllowed ?? null,
    wheelchairAccessRequired:
      fields.wheelchairAccessRequired ?? null,
    buildingDescription: fields.buildingDescription ?? null,
    siteConditions: fields.siteConditions ?? null,
    drawingStatus: fields.drawingStatus ?? null,
    existingElevatorDescription:
      fields.existingElevatorDescription ?? null,
    renovationGoal: fields.renovationGoal ?? null,
    missingFields: fields.missingFields,
    professionalReviewRequired: fields.professionalReviewRequired,
  };
}

export function deriveBuildingHeightBasisFromFields(
  fields: RequirementDraft,
): BuildingHeightBasis {
  if (fields.buildingHeight !== undefined) {
    return {
      source:
        fields.fieldProvenance?.buildingHeight?.kind ===
        "DOCUMENT_CONFIRMED"
          ? "DOCUMENT_CONFIRMED"
          : "CUSTOMER_STATED",
      valueM: fields.buildingHeight,
    };
  }
  if (fields.floorCount && fields.floorHeight) {
    return {
      source: "DERIVED_FROM_FLOOR_COUNT_AND_FLOOR_HEIGHT",
      valueM: normalizeCalculatedMeasurement(
        fields.floorCount * fields.floorHeight,
      ),
    };
  }
  return {
    source: "UNAVAILABLE",
    valueM: null,
  };
}

function parseValidatedFields(value: unknown): RequirementDraft | null {
  const parsed = requirementDraftSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function fromRequirement(
  run: SelectionBasisRun,
  requirement: RequirementRecord,
): TrustedBasis | null {
  if (
    requirement.id !== run.requirementId ||
    requirement.projectId !== run.projectId ||
    requirement.status !== "CUSTOMER_CONFIRMED" ||
    !Number.isInteger(requirement.version) ||
    requirement.version < 1 ||
    requirement.missingFields.length !== 0
  ) {
    return null;
  }
  const fields = parseValidatedFields(requirement.fields);
  if (
    !fields ||
    fields.installationScenario !== requirement.installationScenario ||
    deriveMissingRequirementFields(
      requirement.installationScenario,
      fields,
    ).length > 0
  ) {
    return null;
  }
  return {
    kind: "TRUSTED",
    requirementId: requirement.id,
    requirementVersion: requirement.version,
    requirementStatus: "CUSTOMER_CONFIRMED",
    fields,
    snapshotBasis: null,
  };
}

function readSnapshotBasis(
  value: unknown,
): BuildingHeightBasis | null | "INVALID" {
  if (value === undefined) {
    return null;
  }
  if (!isRecord(value)) {
    return "INVALID";
  }
  const source = value.source;
  if (
    source !== "CUSTOMER_STATED" &&
    source !== "DOCUMENT_CONFIRMED" &&
    source !== "DERIVED_FROM_FLOOR_COUNT_AND_FLOOR_HEIGHT" &&
    source !== "UNAVAILABLE"
  ) {
    return "INVALID";
  }
  if (
    value.valueM !== null &&
    (typeof value.valueM !== "number" ||
      !Number.isFinite(value.valueM) ||
      value.valueM <= 0)
  ) {
    return "INVALID";
  }
  if (source === "UNAVAILABLE" && value.valueM !== null) {
    return "INVALID";
  }
  if (source !== "UNAVAILABLE" && value.valueM === null) {
    return "INVALID";
  }
  return {
    source,
    valueM:
      typeof value.valueM === "number"
        ? value.valueM
        : null,
  };
}

function fromSnapshot(
  run: SelectionBasisRun,
): SnapshotResolution {
  const snapshot = run.inputSnapshot;
  if (snapshot === undefined || snapshot === null) {
    return null;
  }
  if (!isRecord(snapshot)) {
    return "INVALID";
  }
  if (
    snapshot.requirementId !== run.requirementId ||
    typeof snapshot.requirementVersion !== "number" ||
    !Number.isInteger(snapshot.requirementVersion) ||
    snapshot.requirementVersion < 1 ||
    (snapshot.projectId !== undefined &&
      snapshot.projectId !== run.projectId)
  ) {
    return "INVALID";
  }
  const hasStatus = Object.prototype.hasOwnProperty.call(
    snapshot,
    "requirementStatus",
  );
  const hasConfirmedFields = Object.prototype.hasOwnProperty.call(
    snapshot,
    "confirmedFields",
  );
  const hasBuildingHeightBasis = Object.prototype.hasOwnProperty.call(
    snapshot,
    "buildingHeightBasis",
  );
  if (
    !hasStatus &&
    !hasConfirmedFields &&
    !hasBuildingHeightBasis
  ) {
    const identityOnlyKeys = new Set([
      "projectId",
      "requirementId",
      "requirementVersion",
      "products",
    ]);
    if (
      Object.keys(snapshot).some(
        (key) => !identityOnlyKeys.has(key),
      )
    ) {
      return "INVALID";
    }
    return {
      kind: "IDENTITY_ONLY",
      requirementId: run.requirementId,
      requirementVersion: snapshot.requirementVersion,
    };
  }
  if (snapshot.requirementStatus !== "CUSTOMER_CONFIRMED") {
    return "INVALID";
  }
  if (!hasConfirmedFields) {
    return "INVALID";
  }
  const fields = parseValidatedFields(snapshot.confirmedFields);
  if (
    !fields ||
    deriveMissingRequirementFields(
      fields.installationScenario,
      fields,
    ).length > 0
  ) {
    return "INVALID";
  }
  const snapshotBasis = readSnapshotBasis(
    snapshot.buildingHeightBasis,
  );
  if (snapshotBasis === "INVALID") {
    return "INVALID";
  }
  return {
    kind: "TRUSTED",
    requirementId: run.requirementId,
    requirementVersion: snapshot.requirementVersion,
    requirementStatus: "CUSTOMER_CONFIRMED",
    fields,
    snapshotBasis,
  };
}

function resolveTrustedBasis(
  run: SelectionBasisRun,
): TrustedBasis | null {
  const bound = run.requirement
    ? fromRequirement(run, run.requirement)
    : null;
  const snapshot = fromSnapshot(run);
  if (run.requirement && !bound) {
    return null;
  }
  if (snapshot === "INVALID") {
    return null;
  }
  if (!bound) {
    return snapshot?.kind === "TRUSTED" ? snapshot : null;
  }
  if (!snapshot) {
    return bound;
  }
  if (snapshot.kind === "IDENTITY_ONLY") {
    return snapshot.requirementId === bound.requirementId &&
      snapshot.requirementVersion === bound.requirementVersion
      ? bound
      : null;
  }
  if (
    snapshot.requirementId !== bound.requirementId ||
    snapshot.requirementVersion !== bound.requirementVersion ||
    snapshot.requirementStatus !== bound.requirementStatus ||
    !businessFieldsEqual(snapshot.fields, bound.fields)
  ) {
    return null;
  }
  return {
    ...bound,
    snapshotBasis: snapshot.snapshotBasis,
  };
}

function formatMoney(value: number): string {
  return `¥${value.toLocaleString("zh-CN")}`;
}

const siteMeasurementSourceLabels = {
  MANUAL_ENTRY: "客户表单填写",
  DOCUMENT_CONFIRMED: "文件确认",
  ADVISOR_MESSAGE: "顾问对话补答",
} as const;

function formatSiteMeasurement(
  fields: RequirementDraft,
  key:
    | "shaftWidthMm"
    | "shaftDepthMm"
    | "pitDepthMm"
    | "overheadMm",
): string | undefined {
  const value = fields[key];
  if (value === undefined) {
    return undefined;
  }
  const provenance = fields.fieldProvenance?.[key];
  const sourceLabel =
    provenance === undefined
      ? "来源未标记"
      : siteMeasurementSourceLabels[provenance.kind];
  return `${value} mm（${sourceLabel}）`;
}

function buildConfirmedInputs(
  fields: RequirementDraft,
): SelectionBasisInput[] {
  const inputs: SelectionBasisInput[] = [];
  const add = (
    key: string,
    label: string,
    value: string | undefined,
    options?: {
      usedByRules?: boolean;
      verificationNote?: string;
    },
  ) => {
    if (value !== undefined && value !== "") {
      inputs.push({
        key,
        label,
        value,
        usedByRules:
          options?.usedByRules ?? ruleInputFields.has(key),
        verificationNote: options?.verificationNote,
      });
    }
  };

  add("buildingUse", "建筑用途", fields.buildingUse, {
    usedByRules: false,
    verificationNote:
      "建筑用途当前仅记录，不参与确定性候选筛选。",
  });
  add("buildingType", "建筑类型", fields.buildingType, {
    usedByRules: false,
    verificationNote:
      "建筑类型当前仅记录，不参与确定性候选筛选。",
  });
  add(
    "floorCount",
    "楼层",
    fields.floorCount === undefined
      ? undefined
      : `${fields.floorCount} 层`,
  );
  add(
    "stopCount",
    "实际停靠站数",
    fields.stopCount === undefined
      ? undefined
      : `${fields.stopCount} 站`,
    {
      verificationNote:
        "实际停靠站数作为初筛覆盖核对输入，不替代现场停靠方案确认。",
    },
  );
  add(
    "floorHeight",
    "层高",
    fields.floorHeight === undefined
      ? undefined
      : `${fields.floorHeight} m`,
    {
      usedByRules: fields.buildingHeight === undefined,
      verificationNote:
        fields.buildingHeight === undefined
          ? undefined
          : "客户明确总高优先用于规则，层高仅记录。",
    },
  );
  add(
    "buildingHeight",
    "建筑总高",
    fields.buildingHeight === undefined
      ? undefined
      : `${fields.buildingHeight} m`,
  );
  for (const [key, label] of [
    ["shaftWidthMm", "井道净宽"],
    ["shaftDepthMm", "井道净深"],
    ["pitDepthMm", "底坑深度"],
    ["overheadMm", "顶层高度"],
  ] as const) {
    const hasSource = Boolean(fields.fieldProvenance?.[key]);
    add(key, label, formatSiteMeasurement(fields, key), {
      usedByRules: hasSource,
      verificationNote: hasSource
        ? "该记录仅用于初筛尺寸冲突核对，不构成工程适配结论，仍需现场复测。"
        : "该记录缺少来源标记，未作为初筛冲突证据，仍需现场测量。",
    });
  }
  if (
    fields.budgetMin !== undefined ||
    fields.budgetMax !== undefined
  ) {
    const minimum =
      fields.budgetMin === undefined
        ? "不限"
        : formatMoney(fields.budgetMin);
    const maximum =
      fields.budgetMax === undefined
        ? "待确认"
        : formatMoney(fields.budgetMax);
    inputs.push({
      key: "budget",
      label: "参考预算",
      value: `${minimum} 至 ${maximum}`,
      usedByRules: true,
      verificationNote:
        "当前规则仅使用预算上限进行候选对照，预算下限仅记录。",
    });
  }
  add(
    "externalInstallationAllowed",
    "外装条件",
    fields.externalInstallationAllowed === undefined
      ? undefined
      : fields.externalInstallationAllowed
        ? "允许"
        : "不允许",
    {
      usedByRules: false,
      verificationNote:
        "本轮规则仅记录该条件，尚未据此完成外装可行性判断，仍需现场核实。",
    },
  );
  add(
    "wheelchairAccessRequired",
    "轮椅通行需求",
    fields.wheelchairAccessRequired === undefined
      ? undefined
      : fields.wheelchairAccessRequired
        ? "需要"
        : "不需要",
    {
      usedByRules: fields.wheelchairAccessRequired === true,
      verificationNote:
        fields.wheelchairAccessRequired === true
          ? "用于初筛候选轮椅通行覆盖与来源核对，不替代无障碍专业适配复核。"
          : "客户未要求轮椅通行或尚未记录；该字段不参与候选排除。",
    },
  );
  add(
    "drawingStatus",
    "图纸状态",
    fields.drawingStatus
      ? drawingStatusLabels[fields.drawingStatus]
      : undefined,
    {
      usedByRules: false,
      verificationNote: "图纸状态不替代专业图纸审查。",
    },
  );
  return inputs;
}

function buildHeightBasis(
  basis: TrustedBasis,
  run: SelectionBasisRun,
): HeightBasis | null {
  const derived = deriveBuildingHeightBasisFromFields(basis.fields);
  const outputHeight = run.result.derivedTargets.estimatedBuildingHeightM;
  if (derived.source === "UNAVAILABLE") {
    if (basis.snapshotBasis?.source !== undefined &&
        basis.snapshotBasis.source !== "UNAVAILABLE") {
      return null;
    }
    return {
      kind: "UNAVAILABLE",
      valueM: null,
      label: "未提供",
      description: "该次选型没有可核验的建筑总高依据。",
    };
  }
  if (
    outputHeight === undefined ||
    derived.valueM === null ||
    !measurementsEqual(outputHeight, derived.valueM)
  ) {
    return null;
  }
  const rawDerivedProduct =
    basis.fields.floorCount !== undefined &&
    basis.fields.floorHeight !== undefined
      ? basis.fields.floorCount * basis.fields.floorHeight
      : null;
  const legacyDerivedSnapshot =
    basis.snapshotBasis?.source ===
      "DERIVED_FROM_FLOOR_COUNT_AND_FLOOR_HEIGHT" &&
    derived.source ===
      "DERIVED_FROM_FLOOR_COUNT_AND_FLOOR_HEIGHT" &&
    basis.snapshotBasis.valueM !== null &&
    rawDerivedProduct !== null &&
    measurementsEqual(
      basis.snapshotBasis.valueM,
      legacyDerivedMeasurement(rawDerivedProduct),
    ) &&
    !measurementsEqual(
      basis.snapshotBasis.valueM,
      derived.valueM,
    );
  if (
    basis.snapshotBasis &&
    (basis.snapshotBasis.source !== derived.source ||
      !(
        basis.snapshotBasis.valueM === null &&
        derived.valueM === null
      ) &&
      (basis.snapshotBasis.valueM === null ||
        derived.valueM === null ||
        !measurementsEqual(
          basis.snapshotBasis.valueM,
          derived.valueM,
        ))) &&
      !legacyDerivedSnapshot
  ) {
    return null;
  }
  if (derived.source === "DOCUMENT_CONFIRMED") {
    return {
      kind: "DOCUMENT_CONFIRMED",
      valueM: derived.valueM as number,
      label: "文件确认",
      description: `建筑总高 ${derived.valueM} m 来自文件字段确认，不等同客户手工填写。`,
    };
  }
  if (derived.source === "CUSTOMER_STATED") {
    return {
      kind: "CUSTOMER_STATED",
      valueM: derived.valueM as number,
      label: "客户填写",
      description: `客户确认建筑总高 ${derived.valueM} m。`,
    };
  }
  const displayedDerivedHeight =
    legacyDerivedSnapshot &&
    typeof basis.snapshotBasis?.valueM === "number"
      ? basis.snapshotBasis.valueM
      : derived.valueM;
  return {
    kind: "DERIVED",
    valueM: displayedDerivedHeight,
    label: "按楼层和层高推算",
    description:
      `${basis.fields.floorCount} 层 × ` +
      `${basis.fields.floorHeight} m/层 = ` +
      `${displayedDerivedHeight} m`,
  };
}

function unavailable(
  run: SelectionBasisRun,
  description: string,
): SelectionBasisPresentation {
  return {
    availability: "UNAVAILABLE",
    requirementId: null,
    requirementVersion: null,
    requirementStatus: null,
    confirmedInputs: [],
    heightBasis: {
      kind: "UNAVAILABLE",
      valueM: null,
      label: "无法读取",
      description,
    },
    rulesVersion: run.rulesVersion,
    derivedTargets: run.result.derivedTargets,
    verificationNotes: [],
  };
}

export function buildSelectionBasisPresentation(
  run: SelectionBasisRun,
): SelectionBasisPresentation {
  const trusted = resolveTrustedBasis(run);
  if (!trusted) {
    return unavailable(
      run,
      "历史结果仍保留，但需求绑定、确认状态或输入快照无法形成可信依据。",
    );
  }
  const heightBasis = buildHeightBasis(trusted, run);
  if (!heightBasis) {
    return unavailable(
      run,
      "需求中的高度依据、历史快照和规则输出不一致，不能作为可信输入展示。",
    );
  }
  const confirmedInputs = buildConfirmedInputs(trusted.fields);
  const verificationNotes = unique([
    ...confirmedInputs
      .map((input) => input.verificationNote)
      .filter((note): note is string => Boolean(note)),
    ...(trusted.fields.buildingDescription ||
    trusted.fields.siteConditions ||
    trusted.fields.existingElevatorDescription ||
    trusted.fields.renovationGoal
      ? [
          "需求中的自由文本说明不作为公开选型摘要展示，现场条件、原有电梯和改造目标仍需专业核实。",
        ]
      : []),
  ]);
  return {
    availability: "AVAILABLE",
    requirementId: trusted.requirementId,
    requirementVersion: trusted.requirementVersion,
    requirementStatus: trusted.requirementStatus,
    confirmedInputs,
    heightBasis,
    rulesVersion: run.rulesVersion,
    derivedTargets: run.result.derivedTargets,
    verificationNotes,
  };
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}
