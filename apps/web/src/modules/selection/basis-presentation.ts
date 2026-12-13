import {
  requirementDraftSchema,
  type RequirementDraft,
} from "@elevator/contracts";

import type {
  RequirementRecord,
  SelectionRunRecord,
} from "../mvp/types";

type HeightBasis =
  | {
      kind: "CUSTOMER_STATED";
      valueM: number;
      label: "客户填写";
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

export interface SelectionBasisPresentation {
  availability: "AVAILABLE" | "UNAVAILABLE";
  requirementId: string | null;
  requirementVersion: number | null;
  requirementStatus: string | null;
  confirmedInputs: Array<{
    key: string;
    label: string;
    value: string;
  }>;
  heightBasis: HeightBasis;
  rulesVersion: string;
  derivedTargets: {
    minimumCapacityKg?: number;
    minimumSpeedMps?: number;
    estimatedBuildingHeightM?: number;
  };
}

interface SnapshotBasis {
  requirementId: string;
  requirementVersion: number;
  requirementStatus: string | null;
  fields: RequirementDraft;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSnapshot(
  input: unknown,
  expectedRequirementId: string,
): SnapshotBasis | null {
  if (!isRecord(input)) {
    return null;
  }
  if (
    input.requirementId !== expectedRequirementId ||
    typeof input.requirementVersion !== "number" ||
    !Number.isInteger(input.requirementVersion) ||
    input.requirementVersion < 1
  ) {
    return null;
  }
  const fields = requirementDraftSchema.safeParse(
    input.confirmedFields,
  );
  if (!fields.success) {
    return null;
  }
  return {
    requirementId: input.requirementId,
    requirementVersion: input.requirementVersion,
    requirementStatus:
      typeof input.requirementStatus === "string"
        ? input.requirementStatus
        : null,
    fields: fields.data,
  };
}

function fromRequirement(
  requirement: RequirementRecord,
  expectedRequirementId: string,
): SnapshotBasis | null {
  if (requirement.id !== expectedRequirementId) {
    return null;
  }
  return {
    requirementId: requirement.id,
    requirementVersion: requirement.version,
    requirementStatus: requirement.status,
    fields: requirement.fields,
  };
}

function resolveBasis(
  run: Parameters<typeof buildSelectionBasisPresentation>[0],
): SnapshotBasis | null {
  if (run.requirement) {
    const fromBoundRequirement = fromRequirement(
      run.requirement,
      run.requirementId,
    );
    if (fromBoundRequirement) {
      return fromBoundRequirement;
    }
  }
  return readSnapshot(run.inputSnapshot, run.requirementId);
}

function formatMoney(value: number): string {
  return `¥${value.toLocaleString("zh-CN")}`;
}

function buildConfirmedInputs(
  fields: RequirementDraft,
): SelectionBasisPresentation["confirmedInputs"] {
  const inputs: SelectionBasisPresentation["confirmedInputs"] = [];
  const add = (key: string, label: string, value: string | undefined) => {
    if (value !== undefined && value !== "") {
      inputs.push({ key, label, value });
    }
  };

  add("buildingUse", "建筑用途", fields.buildingUse);
  add("buildingType", "建筑类型", fields.buildingType);
  add(
    "floorCount",
    "楼层",
    fields.floorCount === undefined
      ? undefined
      : `${fields.floorCount} 层`,
  );
  add(
    "floorHeight",
    "层高",
    fields.floorHeight === undefined
      ? undefined
      : `${fields.floorHeight} m`,
  );
  add(
    "buildingHeight",
    "客户填写建筑总高",
    fields.buildingHeight === undefined
      ? undefined
      : `${fields.buildingHeight} m`,
  );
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
  );
  add("drawingStatus", "图纸状态", fields.drawingStatus);
  add(
    "existingElevatorDescription",
    "原有电梯情况",
    fields.existingElevatorDescription,
  );
  add("renovationGoal", "改造目标", fields.renovationGoal);
  add("buildingDescription", "建筑情况", fields.buildingDescription);
  add("siteConditions", "现场条件", fields.siteConditions);
  return inputs;
}

function buildHeightBasis(fields: RequirementDraft): HeightBasis {
  if (fields.buildingHeight !== undefined) {
    return {
      kind: "CUSTOMER_STATED",
      valueM: fields.buildingHeight,
      label: "客户填写",
      description: `客户明确填写建筑总高 ${fields.buildingHeight} m`,
    };
  }
  if (fields.floorCount && fields.floorHeight) {
    const valueM =
      Math.round(
        fields.floorCount * fields.floorHeight * 10_000,
      ) / 10_000;
    return {
      kind: "DERIVED",
      valueM,
      label: "按楼层和层高推算",
      description: `${fields.floorCount} 层 × ${fields.floorHeight} m/层 = ${valueM} m`,
    };
  }
  return {
    kind: "UNAVAILABLE",
    valueM: null,
    label: "未提供",
    description: "该历史选型没有保存可验证的建筑总高依据。",
  };
}

export function buildSelectionBasisPresentation(
  run: Pick<
    SelectionRunRecord,
    | "requirementId"
    | "rulesVersion"
    | "result"
    | "inputSnapshot"
    | "requirement"
  >,
): SelectionBasisPresentation {
  const basis = resolveBasis(run);
  if (!basis) {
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
        description:
          "该历史选型仍保留结果，但未找到可验证的需求依据。",
      },
      rulesVersion: run.rulesVersion,
      derivedTargets: run.result.derivedTargets,
    };
  }
  return {
    availability: "AVAILABLE",
    requirementId: basis.requirementId,
    requirementVersion: basis.requirementVersion,
    requirementStatus: basis.requirementStatus,
    confirmedInputs: buildConfirmedInputs(basis.fields),
    heightBasis: buildHeightBasis(basis.fields),
    rulesVersion: run.rulesVersion,
    derivedTargets: run.result.derivedTargets,
  };
}
