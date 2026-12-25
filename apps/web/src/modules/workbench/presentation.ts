import {
  resolveSalesHandoffSelection,
  type SelectionRunCandidate,
} from "./selection-consistency";

export type BadgeTone =
  | "neutral"
  | "info"
  | "success"
  | "warning"
  | "danger";

export interface Presentation {
  label: string;
  description: string;
  tone: BadgeTone;
}

export const BUSINESS_SCENARIO_CODES = [
  "OLD_BUILDING_ADDITION",
  "EXISTING_ELEVATOR_RENOVATION",
  "NEW_BUILDING_INSTALLATION",
] as const;

export type BusinessScenarioCode =
  (typeof BUSINESS_SCENARIO_CODES)[number];

const SCENARIOS: Record<string, Presentation> = {
  OLD_BUILDING_ELEVATOR: {
    label: "旧楼加装电梯",
    description: "既有建筑新增电梯，需要结合现场条件开展进一步确认。",
    tone: "info",
  },
  OLD_BUILDING_ADDITION: {
    label: "旧楼加装电梯",
    description: "既有建筑新增电梯，需要结合现场条件开展进一步确认。",
    tone: "info",
  },
  EXISTING_ELEVATOR_RENOVATION: {
    label: "旧电梯更新",
    description: "对现有电梯进行更新或改造，现场设备和井道条件需要核实。",
    tone: "warning",
  },
  NEW_BUILDING_INSTALLATION: {
    label: "新楼安装电梯",
    description: "新建建筑配置电梯，图纸和工程条件仍以专业确认结果为准。",
    tone: "success",
  },
};

const PROJECT_STATUS: Record<string, Presentation> = {
  DRAFT: {
    label: "资料整理中",
    description: "项目正在收集需求与基础资料。",
    tone: "info",
  },
  ACTIVE: {
    label: "事项推进中",
    description: "项目已经进入持续处理阶段。",
    tone: "success",
  },
  ARCHIVED: {
    label: "已归档",
    description: "项目当前处于归档状态，可继续查看历史记录。",
    tone: "neutral",
  },
};

const REQUIREMENT_STATUS: Record<string, Presentation> = {
  DRAFT: {
    label: "需求待确认",
    description: "信息仍在整理，客户确认后才可进行初步方案匹配。",
    tone: "warning",
  },
  CUSTOMER_CONFIRMED: {
    label: "客户已确认",
    description: "客户已确认基础信息，不代表工程条件已经专业审核。",
    tone: "success",
  },
};

const SELECTION_STATUS: Record<string, Presentation> = {
  COMPLETED: {
    label: "初步方案已生成",
    description: "已按当前需求生成初步匹配结果，仍需人工复核。",
    tone: "success",
  },
  NO_VALID_MATCH: {
    label: "暂无可直接匹配方案",
    description: "当前条件下没有可直接展示的候选，需要补充信息或核对产品目录。",
    tone: "warning",
  },
};

const SALES_HANDOFF_SELECTION_STATUS: Record<string, Presentation> = {
  CURRENT_COMPLETED: {
    label: "当前需求选型有效",
    description: "销售交接可以关联当前需求的有效初步选型。",
    tone: "success",
  },
  CURRENT_INCOMPLETE: {
    label: "当前选型尚未完成",
    description: "需要先完成当前需求的初步选型。",
    tone: "warning",
  },
  CURRENT_NO_MATCH: {
    label: "当前需求暂无匹配",
    description: "需要调整条件或核对产品目录后重新选型。",
    tone: "warning",
  },
  STALE: {
    label: "选型已失效",
    description: "需求已更新，旧选型仅保留历史，需要重新生成。",
    tone: "danger",
  },
  NOT_GENERATED: {
    label: "尚未生成当前选型",
    description: "当前需求还没有对应的初步选型。",
    tone: "neutral",
  },
  NO_REQUIREMENT: {
    label: "尚未建立需求",
    description: "需要先完成需求整理和客户确认。",
    tone: "neutral",
  },
  REQUIREMENT_NOT_CONFIRMED: {
    label: "当前需求尚未确认",
    description: "客户确认当前需求后才能生成初步选型。",
    tone: "warning",
  },
  LEGACY_UNBOUND: {
    label: "旧交接未绑定",
    description: "该交接没有持久需求与选型依据，仅保留历史查看。",
    tone: "warning",
  },
  AMBIGUOUS: {
    label: "选型记录存在歧义",
    description: "当前需求存在无法唯一排序的选型记录，需要人工核对。",
    tone: "danger",
  },
  INVALID_TIMESTAMP: {
    label: "选型记录时间异常",
    description: "无法可靠判断当前选型，需要人工核对。",
    tone: "danger",
  },
};

const SALES_STATUS: Record<string, Presentation> = {
  PENDING_FOLLOW_UP: {
    label: "待销售跟进",
    description: "项目已进入销售队列，尚未开始联系。",
    tone: "info",
  },
  IN_FOLLOW_UP: {
    label: "销售跟进中",
    description: "销售人员正在核实需求或预算事项。",
    tone: "warning",
  },
  CUSTOMER_RESPONDED: {
    label: "客户已反馈",
    description: "客户已经反馈，等待销售人员继续处理。",
    tone: "success",
  },
  CLOSED: {
    label: "跟进已关闭",
    description: "当前销售跟进已关闭，历史记录仍可查看。",
    tone: "neutral",
  },
};

const CUSTOMER_SALES_PROGRESS: Record<string, Presentation> = {
  NONE: {
    label: "尚未提交销售交接",
    description: "当前需求与选型尚未形成有效的销售交接。",
    tone: "neutral",
  },
  WAITING_ASSIGNMENT: {
    label: "等待管理员分配销售",
    description: "交接已经提交，正在等待管理员安排销售负责人。",
    tone: "info",
  },
  WAITING_FOLLOW_UP: {
    label: "等待销售联系",
    description: "销售负责人已分配，等待销售人员开始跟进。",
    tone: "info",
  },
  IN_FOLLOW_UP: {
    label: "销售正在跟进",
    description: "销售人员正在核实需求、预算或后续条件。",
    tone: "warning",
  },
  CUSTOMER_RESPONDED: {
    label: "已记录客户反馈",
    description: "客户反馈已经记录，等待销售人员继续处理。",
    tone: "success",
  },
  CLOSED: {
    label: "销售交接已关闭",
    description: "本次销售交接已关闭，历史记录仍然保留。",
    tone: "neutral",
  },
};

export function getCustomerSalesProgressPresentation(
  state: string,
): Presentation {
  return (
    CUSTOMER_SALES_PROGRESS[state] ?? {
      label: "销售进度待核实",
      description: "当前销售进度无法可靠确认，请等待工作人员处理。",
      tone: "warning",
    }
  );
}

const RECOMMENDATION_TYPE: Record<string, Presentation> = {
  PRIMARY: {
    label: "首选方案",
    description: "按当前规则优先展示的候选。",
    tone: "success",
  },
  ALTERNATIVE: {
    label: "备选方案",
    description: "满足当前初步条件，可作为比较候选。",
    tone: "info",
  },
  IMPROVEMENT: {
    label: "值得比较候选",
    description: "整项价格超出参考预算但满足初筛比较条件，仍需核实。",
    tone: "warning",
  },
  OVER_BUDGET_COMPARISON: {
    label: "预算外对照",
    description: "整项价格超出参考预算，仅用于对照，不标为值得比较或预算内。",
    tone: "warning",
  },
  UNMET_REQUIREMENT: {
    label: "不满足需求",
    description: "候选明确不满足已记录需求，不进入首推或备选。",
    tone: "danger",
  },
  UNKNOWN_REQUIREMENT: {
    label: "关键规格未知",
    description: "关键规格或来源尚未确认，不冒充满足，不进入首推或备选。",
    tone: "warning",
  },
  UNKNOWN_BUDGET: {
    label: "总预算暂不可判断",
    description: "缺少明确人民币整项报价来源、币种不符或总价证据冲突，不判预算内或值得比较。",
    tone: "neutral",
  },
};

const BUDGET_ASSESSMENT: Record<string, Presentation> = {
  WITHIN_BUDGET: {
    label: "参考预算内",
    description: "整项价格在当前参考预算上限内，仍需确认正式范围与有效期。",
    tone: "success",
  },
  SLIGHTLY_OVER_BUDGET_IMPROVEMENT: {
    label: "值得比较",
    description: "整项价格超出参考预算但具备比较依据，仍需核实范围与工程条件。",
    tone: "warning",
  },
  OVER_BUDGET: {
    label: "超出参考预算",
    description: "整项价格超出参考预算，不标为值得比较或预算内。",
    tone: "danger",
  },
  UNKNOWN: {
    label: "总预算暂不可判断",
    description: "仅有设备价、价格范围不明或总价证据冲突，不能判断总预算。",
    tone: "neutral",
  },
};

const DATA_CLASSIFICATION: Record<string, Presentation> = {
  DEMO_MOCK: {
    label: "演示数据",
    description: "仅用于流程演示，不得作为采购或工程依据。",
    tone: "warning",
  },
  OPERATIONAL: {
    label: "业务数据",
    description: "来自当前业务记录，仍需按业务状态核实。",
    tone: "info",
  },
  VERIFIED: {
    label: "已审核",
    description: "数据已进入审核状态，使用范围仍以业务规则为准。",
    tone: "success",
  },
  UNVERIFIED: {
    label: "待审核",
    description: "数据尚未完成审核，不应作为正式结论。",
    tone: "warning",
  },
  EXPIRED: {
    label: "已过期",
    description: "数据已超过有效期，需要重新核实。",
    tone: "danger",
  },
};

const BUILDING_STATUS: Record<string, Presentation> = {
  DRAFT: {
    label: "资料草稿",
    description: "建筑资料仍在整理。",
    tone: "info",
  },
  ACTIVE: {
    label: "已启用",
    description: "建筑资料当前可用于项目流程。",
    tone: "success",
  },
  ARCHIVED: {
    label: "已归档",
    description: "建筑资料当前处于归档状态。",
    tone: "neutral",
  },
};

const INSTALLATION_UNIT_STATUS: Record<string, Presentation> = {
  PENDING_CONFIRMATION: {
    label: "待确认",
    description: "安装位置或工程条件仍需确认。",
    tone: "warning",
  },
  ACTIVE: {
    label: "已确认",
    description: "安装单元当前处于有效状态。",
    tone: "success",
  },
  ARCHIVED: {
    label: "已归档",
    description: "安装单元当前处于归档状态。",
    tone: "neutral",
  },
};

const ADVISOR_CONVERSATION_STATUS: Record<string, Presentation> = {
  ACTIVE: {
    label: "会话进行中",
    description: "可以继续补充或修改需求。",
    tone: "success",
  },
  CLOSED: {
    label: "会话已结束",
    description: "可继续查看历史消息和需求记录。",
    tone: "neutral",
  },
};

const ADVISOR_PROVIDER: Record<string, Presentation> = {
  MOCK: {
    label: "Mock AI",
    description: "使用确定性演示回复，不调用真实模型。",
    tone: "warning",
  },
  REAL_PROVIDER: {
    label: "真实模型",
    description: "由已配置的真实模型 Provider 提供回复。",
    tone: "info",
  },
};

const MISSING_FIELD_LABELS: Record<string, string> = {
  buildingUse: "建筑用途",
  buildingType: "建筑类型",
  installationScenario: "安装场景",
  floorCount: "楼层数量",
  stopCount: "实际停靠站数",
  floorHeight: "层高",
  buildingHeight: "建筑总高",
  shaftWidthMm: "井道净宽",
  shaftDepthMm: "井道净深",
  pitDepthMm: "底坑深度",
  overheadMm: "顶层高度",
  buildingHeightOrFloorHeight: "层高或建筑总高",
  budgetMin: "预算下限",
  budgetMax: "预算上限",
  externalInstallationAllowed: "是否允许外装",
  wheelchairAccessRequired: "轮椅通行需求",
  buildingDescription: "建筑情况说明",
  siteConditions: "现场条件",
  drawingStatus: "图纸状态",
  existingElevatorDescription: "原有电梯情况",
  renovationGoal: "改造目标",
};

function fallbackPresentation(kind: string): Presentation {
  return {
    label: `${kind}待确认`,
    description: "当前信息无法对应到已知业务状态，请联系工作人员核实。",
    tone: "neutral",
  };
}

function resolve(
  values: Record<string, Presentation>,
  code: string | null | undefined,
  kind: string,
): Presentation {
  if (!code) {
    return fallbackPresentation(kind);
  }
  return values[code] ?? fallbackPresentation(kind);
}

export function getScenarioPresentation(code: string) {
  return resolve(SCENARIOS, code, "业务场景");
}

export function getProjectStatusPresentation(code: string) {
  return resolve(PROJECT_STATUS, code, "项目状态");
}

export function getProjectRecordStatusLabel(code: string) {
  return `档案记录：${getProjectStatusPresentation(code).label}`;
}

export function getRequirementStatusPresentation(code: string) {
  return resolve(REQUIREMENT_STATUS, code, "需求状态");
}

export function getSelectionStatusPresentation(code: string) {
  return resolve(SELECTION_STATUS, code, "方案状态");
}

export function getSalesStatusPresentation(code: string) {
  return resolve(SALES_STATUS, code, "销售状态");
}

export function getSalesHandoffSelectionPresentation(code: string) {
  return resolve(
    SALES_HANDOFF_SELECTION_STATUS,
    code,
    "销售交接选型上下文",
  );
}

export function getRecommendationTypePresentation(code: string) {
  return resolve(RECOMMENDATION_TYPE, code, "推荐类型");
}

export function getBudgetAssessmentPresentation(code: string) {
  return resolve(BUDGET_ASSESSMENT, code, "预算状态");
}

export function getDataClassificationPresentation(code: string) {
  return resolve(DATA_CLASSIFICATION, code, "数据状态");
}

export function getBuildingStatusPresentation(code: string) {
  return resolve(BUILDING_STATUS, code, "建筑状态");
}

export function getInstallationUnitStatusPresentation(code: string) {
  return resolve(INSTALLATION_UNIT_STATUS, code, "安装单元状态");
}

export function getAdvisorConversationStatusPresentation(code: string) {
  return resolve(ADVISOR_CONVERSATION_STATUS, code, "会话状态");
}

export function getAdvisorProviderPresentation(code: string) {
  return resolve(ADVISOR_PROVIDER, code, "顾问服务");
}

export const ADVISOR_PROVIDER_SOURCES = [
  "MOCK",
  "MOCK_FALLBACK",
  "DEEPSEEK_OFFICIAL",
  "DEEPSEEK_LOOPBACK",
] as const;

export type AdvisorProviderSourceValue =
  (typeof ADVISOR_PROVIDER_SOURCES)[number];

export function readAdvisorProviderSource(
  structuredPayload: unknown,
): AdvisorProviderSourceValue | null {
  if (typeof structuredPayload !== "object" || structuredPayload === null) {
    return null;
  }
  const value = (
    structuredPayload as { providerSource?: unknown }
  ).providerSource;
  return typeof value === "string" &&
    (ADVISOR_PROVIDER_SOURCES as readonly string[]).includes(value)
    ? (value as AdvisorProviderSourceValue)
    : null;
}

export function getAdvisorProviderSourcePresentation(input: {
  provider: string;
  structuredPayload?: unknown;
}): {
  key: AdvisorProviderSourceValue | null;
  label: string;
  description: string;
  tone: BadgeTone;
} {
  const source = readAdvisorProviderSource(input.structuredPayload);
  switch (source) {
    case "DEEPSEEK_OFFICIAL":
      return {
        key: source,
        label: "真实模型 · DeepSeek 官方 API",
        description: "本次回复来自官方 DeepSeek 端点的结构化结果。",
        tone: "success",
      };
    case "DEEPSEEK_LOOPBACK":
      return {
        key: source,
        label: "本机回环替身",
        description: "本次回复来自本机回环替身端点，不是官方云端调用。",
        tone: "info",
      };
    case "MOCK_FALLBACK":
      return {
        key: source,
        label: "Mock AI · 回退",
        description: "真实模型调用失败后回退到确定性 Mock 回复。",
        tone: "warning",
      };
    case "MOCK":
      return {
        key: source,
        label: "Mock AI · 未启用真实模型",
        description: "未配置或未启用真实模型，使用确定性演示回复。",
        tone: "warning",
      };
    default: {
      const base = getAdvisorProviderPresentation(input.provider);
      return {
        key: null,
        label: base.label,
        description: base.description,
        tone: base.tone,
      };
    }
  }
}

export function getMissingFieldLabels(
  missingFields: readonly string[],
): string[] {
  return missingFields.map(
    (field) => MISSING_FIELD_LABELS[field] ?? "其他待确认信息",
  );
}

export function getRequirementFieldLabel(field: string): string {
  return MISSING_FIELD_LABELS[field] ?? field;
}

export type WorkbenchStepState =
  | "COMPLETE"
  | "CURRENT"
  | "PENDING"
  | "ATTENTION"
  | "RESTRICTED";

export interface WorkbenchStep {
  id: "intake" | "confirmation" | "selection" | "sales";
  title: string;
  state: WorkbenchStepState;
  detail: string;
}

export type WorkbenchActionTarget = "advisor" | "sales" | "project";

export interface WorkbenchNextAction {
  id: string;
  label: string;
  description: string;
  target: WorkbenchActionTarget;
  actionLabel: string | null;
}

export interface ProjectWorkbench {
  steps: WorkbenchStep[];
  completedCount: number;
  nextAction: WorkbenchNextAction;
  completedItems: string[];
  pendingItems: string[];
  professionalReviewNote: string;
}

interface WorkbenchRequirement {
  id: string;
  status: string;
  missingFields: readonly string[];
  version: number;
}

interface WorkbenchSelection extends SelectionRunCandidate {
  result: {
    recommendations: readonly unknown[];
    alternatives: readonly unknown[];
    improvementCandidates: readonly unknown[];
    missingInformation?: readonly string[];
  };
}

interface WorkbenchSalesHandoff {
  status: string;
  updatedAt?: Date;
  boundRequirementId?: string | null;
  boundSelectionRunId?: string | null;
}

export function buildProjectWorkbench(input: {
  projectStatus: string;
  audience?: "staff";
  requirement: WorkbenchRequirement | null;
  selectionRuns: readonly WorkbenchSelection[];
  salesHandoff: WorkbenchSalesHandoff | null;
  customerSalesProgress?: {
    progressState: string;
    status: string | null;
    updatedAt?: Date | null;
  } | null;
  salesVisible: boolean;
  canRequestSalesFollowUp: boolean;
}): ProjectWorkbench {
  const requirement = input.requirement;
  const staffView = input.audience === "staff";
  const hasRequirement = Boolean(requirement);
  const hasMissingFields = Boolean(requirement?.missingFields.length);
  const requirementConfirmed =
    requirement?.status === "CUSTOMER_CONFIRMED";
  const selectionContext = resolveSalesHandoffSelection(
    requirement,
    input.selectionRuns,
    input.salesHandoff &&
      ("boundRequirementId" in input.salesHandoff ||
        "boundSelectionRunId" in input.salesHandoff)
      ? {
          boundRequirementId:
            input.salesHandoff.boundRequirementId ?? null,
          boundSelectionRunId:
            input.salesHandoff.boundSelectionRunId ?? null,
        }
      : input.salesHandoff?.updatedAt,
  );
  const selectionRun = selectionContext.run;
  const selectionCompleted =
    selectionContext.state === "CURRENT_COMPLETED";
  const selectionHasNoMatch =
    selectionContext.state === "CURRENT_NO_MATCH";
  const selectionNotCompleted =
    selectionContext.state === "CURRENT_INCOMPLETE";
  const selectionNeedsManualReview =
    selectionContext.state === "AMBIGUOUS" ||
    selectionContext.state === "INVALID_TIMESTAMP";
  const selectionIsStale =
    selectionContext.state === "STALE" ||
    (selectionContext.state === "REQUIREMENT_NOT_CONFIRMED" &&
      selectionContext.hasSelectionHistory);
  const hasVisibleSalesHandoff =
    input.salesVisible && Boolean(input.salesHandoff);
  const customerProgress =
    !input.salesVisible && input.customerSalesProgress?.progressState !== "NONE"
      ? input.customerSalesProgress
      : null;
  const selectionCreatedAt = selectionRun?.createdAt;
  const salesUpdatedAt = input.salesHandoff?.updatedAt;
  const salesNeedsReview =
    hasVisibleSalesHandoff &&
    (!selectionCompleted ||
      selectionContext.handoffRequiresReview ||
      (selectionCreatedAt !== undefined &&
        salesUpdatedAt !== undefined &&
        salesUpdatedAt.getTime() < selectionCreatedAt.getTime()));
  const salesClosed = input.salesHandoff?.status === "CLOSED";

  const intakeState: WorkbenchStepState = !hasRequirement
    ? "CURRENT"
    : hasMissingFields
      ? "ATTENTION"
      : "COMPLETE";
  const confirmationState: WorkbenchStepState = requirementConfirmed
    ? "COMPLETE"
    : hasRequirement && !hasMissingFields
      ? "CURRENT"
      : "PENDING";
  const selectionState: WorkbenchStepState = selectionCompleted
    ? "COMPLETE"
    : selectionHasNoMatch
      ? "ATTENTION"
      : selectionNeedsManualReview
        ? "ATTENTION"
        : selectionIsStale
          ? "ATTENTION"
          : selectionNotCompleted
            ? "ATTENTION"
            : requirementConfirmed
              ? "CURRENT"
              : "PENDING";
  const salesState: WorkbenchStepState = customerProgress
    ? customerProgress.progressState === "CLOSED"
      ? "COMPLETE"
      : "CURRENT"
    : !input.salesVisible
      ? "RESTRICTED"
    : salesNeedsReview
      ? "ATTENTION"
      : salesClosed
        ? "COMPLETE"
        : hasVisibleSalesHandoff
          ? "CURRENT"
          : "PENDING";

  const steps: WorkbenchStep[] = [
    {
      id: "intake",
      title: "需求整理",
      state: intakeState,
      detail: !requirement
        ? "尚未建立结构化需求"
        : hasMissingFields
          ? `尚有 ${requirement.missingFields.length} 项信息待补充`
          : requirementConfirmed
            ? `需求 v${requirement.version} 已确认`
            : `需求 v${requirement.version} 已整理`,
    },
    {
      id: "confirmation",
      title: "客户确认",
      state: confirmationState,
      detail: requirementConfirmed
        ? "客户已确认基础信息"
        : hasRequirement && !hasMissingFields
          ? "等待客户确认需求"
          : "信息补充后可提交确认",
    },
    {
      id: "selection",
      title: "初步方案",
      state: selectionState,
      detail: selectionCompleted
        ? "已生成初步匹配结果"
        : selectionHasNoMatch
          ? "当前没有可直接匹配的方案"
          : selectionNeedsManualReview
            ? "选型记录无法唯一排序，需要人工核对"
            : selectionIsStale
              ? "需求已更新，需要重新生成初步方案"
              : selectionNotCompleted
                ? "当前选型未满足完成条件，需要重新核对"
                : requirementConfirmed
                  ? "可以生成初步方案"
                  : "需求确认后可进行匹配",
    },
    {
      id: "sales",
      title: "销售跟进",
      state: salesState,
      detail: customerProgress
        ? getCustomerSalesProgressPresentation(
            customerProgress.progressState,
          ).label
        : !input.salesVisible
        ? "销售进展仅向销售管理权限账号显示"
        : salesNeedsReview
          ? "方案已更新，销售跟进需复核"
          : salesClosed
            ? "当前跟进已关闭"
            : hasVisibleSalesHandoff
              ? getSalesStatusPresentation(
                  input.salesHandoff?.status ?? "",
                ).label
              : selectionCompleted
                ? staffView ? "当前方案暂无可处理的交接" : "可按需提交销售跟进"
                : selectionHasNoMatch
                  ? "先核对匹配条件"
                  : "生成初步方案后可提交跟进",
    },
  ];

  const completedItems: string[] = [];
  const pendingItems: string[] = [];

  if (hasRequirement && !hasMissingFields) {
    completedItems.push("已整理需求信息");
  } else if (!hasRequirement) {
    pendingItems.push("建立需求并补充楼层、预算和现场条件");
  } else {
    pendingItems.push(
      `补充${getMissingFieldLabels(requirement?.missingFields ?? []).join("、")}`,
    );
  }

  if (requirementConfirmed) {
    completedItems.push("客户已确认基础需求");
  } else if (hasRequirement) {
    pendingItems.push("由客户确认当前需求版本");
  }

  if (selectionCompleted) {
    completedItems.push("已生成初步方案");
  } else if (selectionHasNoMatch) {
    pendingItems.push("核对需求、预算或产品目录后重新初步选型");
  } else if (selectionNeedsManualReview) {
    pendingItems.push("人工核对当前需求存在歧义的多条选型记录");
  } else if (selectionIsStale) {
    pendingItems.push("当前需求尚未生成对应的初步方案");
  } else if (selectionNotCompleted) {
    pendingItems.push("当前需求的选型结果未满足完成条件");
  } else if (requirementConfirmed) {
    pendingItems.push("生成初步方案");
  }

  if (customerProgress) {
    completedItems.push("已提交当前销售交接");
    if (customerProgress.progressState !== "CLOSED") {
      pendingItems.push(
        getCustomerSalesProgressPresentation(
          customerProgress.progressState,
        ).label,
      );
    }
  } else if (
    hasVisibleSalesHandoff &&
    !salesNeedsReview &&
    selectionCompleted
  ) {
    completedItems.push("已提交销售跟进");
  } else if (salesNeedsReview) {
    pendingItems.push("复核销售跟进是否仍然对应当前方案");
  } else if (selectionCompleted) {
    pendingItems.push(
      input.canRequestSalesFollowUp
        ? "按需提交销售交接"
        : "销售跟进信息由有权限的销售人员处理",
    );
  }

  let nextAction: WorkbenchNextAction;
  if (input.projectStatus === "ARCHIVED") {
    nextAction = {
      id: "archived",
      label: "查看历史记录",
      description: "项目已归档，如需继续业务处理，请由工作人员核实恢复方式。",
      target: "project",
      actionLabel: null,
    };
  } else if (!hasRequirement) {
    nextAction = {
      id: "start-requirement",
      label: "开始需求对话",
      description: "通过需求顾问补充项目场景、楼层、预算和现场条件。",
      target: "advisor",
      actionLabel: "开始需求对话",
    };
  } else if (hasMissingFields) {
    nextAction = {
      id: "complete-requirement",
      label: "补充需求信息",
      description: "补齐缺失项后，再提交客户确认。",
      target: "advisor",
      actionLabel: "补充需求信息",
    };
  } else if (!requirementConfirmed) {
    nextAction = {
      id: "confirm-requirement",
      label: "确认需求信息",
      description: "核对当前需求版本，并由客户完成基础信息确认。",
      target: "advisor",
      actionLabel: "确认需求信息",
    };
  } else if (selectionNeedsManualReview) {
    nextAction = {
      id: "review-selection-ambiguity",
      label: "核对当前需求的选型记录",
      description: "当前需求存在无法唯一排序的选型记录，不能自动认定完成状态。",
      target: "project",
      actionLabel: null,
    };
  } else if (selectionIsStale) {
    nextAction = {
      id: "rerun-stale-selection",
      label: "为当前需求重新生成初步方案",
      description: "已有初步方案属于旧需求版本，不能继续用于当前需求。",
      target: "advisor",
      actionLabel: "重新生成初步方案",
    };
  } else if (!selectionRun) {
    nextAction = {
      id: "run-selection",
      label: "生成初步方案",
      description: "使用当前已确认需求运行确定性初步匹配。",
      target: "advisor",
      actionLabel: "生成初步方案",
    };
  } else if (selectionHasNoMatch) {
    nextAction = {
      id: "review-selection-inputs",
      label: "核对匹配条件",
      description: "检查缺失信息、预算条件或演示产品目录后重新匹配。",
      target: "advisor",
      actionLabel: "核对匹配条件",
    };
  } else if (selectionNotCompleted) {
    nextAction = {
      id: "rerun-incomplete-selection",
      label: "重新生成当前需求的初步方案",
      description: "当前需求的选型结果未满足完成条件，不能进入销售后续。",
      target: "advisor",
      actionLabel: "重新生成初步方案",
    };
  } else if (customerProgress) {
    nextAction = {
      id: "customer-sales-progress",
      label: getCustomerSalesProgressPresentation(
        customerProgress.progressState,
      ).label,
      description: getCustomerSalesProgressPresentation(
        customerProgress.progressState,
      ).description,
      target: "project",
      actionLabel: null,
    };
  } else if (salesNeedsReview) {
    nextAction = {
      id: "review-stale-sales-handoff",
      label: "复核销售跟进",
      description: "方案已更新，现有销售跟进需要由销售人员确认是否仍然有效。",
      target: input.salesVisible ? "sales" : "project",
      actionLabel: input.salesVisible ? "打开销售工作台" : null,
    };
  } else if (!input.salesVisible) {
    nextAction = {
      id: "sales-restricted",
      label: "当前方案已生成",
      description: "销售跟进信息仅向销售管理权限账号显示，可由工作人员继续处理。",
      target: input.canRequestSalesFollowUp ? "sales" : "project",
      actionLabel: input.canRequestSalesFollowUp
        ? "提交销售跟进"
        : null,
    };
  } else if (!hasVisibleSalesHandoff) {
    nextAction = {
      id: "request-sales-follow-up",
      label: staffView ? "查看销售工作台" : "查看方案并按需联系销售",
      description: staffView
        ? "当前方案暂无可处理的交接。可在工作台查看分配给你的工单。"
        : "方案仅为初步建议，需要人工跟进预算、现场和专业条件。",
      target: "sales",
      actionLabel: staffView ? "打开销售工作台" : input.canRequestSalesFollowUp
        ? "提交销售跟进"
        : null,
    };
  } else if (input.salesHandoff?.status === "PENDING_FOLLOW_UP") {
    nextAction = {
      id: "wait-for-sales",
      label: staffView ? "查看待跟进工单" : "等待销售人员联系",
      description: "销售交接已记录，可继续查看方案与后续状态。",
      target: "sales",
      actionLabel: "打开销售工作台",
    };
  } else if (input.salesHandoff?.status === "IN_FOLLOW_UP") {
    nextAction = {
      id: "sales-in-progress",
      label: staffView ? "继续跟进客户" : "销售正在跟进",
      description: "如预算或需求变化，请通过现有需求流程补充。",
      target: "sales",
      actionLabel: "打开销售工作台",
    };
  } else if (input.salesHandoff?.status === "CUSTOMER_RESPONDED") {
    nextAction = {
      id: "sales-response",
      label: staffView ? "处理客户反馈" : "等待销售处理反馈",
      description: "客户反馈已记录，方案和价格仍以正式审核结果为准。",
      target: "sales",
      actionLabel: "打开销售工作台",
    };
  } else {
    nextAction = {
      id: "closed-follow-up",
      label: "查看已关闭的销售记录",
      description: "历史记录仍然保留；如需重新处理，请由工作人员确认后续流程。",
      target: "project",
      actionLabel: null,
    };
  }

  return {
    steps,
    completedCount: steps.filter((step) => step.state === "COMPLETE")
      .length,
    nextAction,
    completedItems,
    pendingItems,
    professionalReviewNote:
      "当前工作台只反映需求、客户确认、初步选型和销售交接记录。现场勘察、专业工程审核与正式报价不在本流程完成范围内。",
  };
}
