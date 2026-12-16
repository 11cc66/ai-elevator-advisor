export const SELECTION_ENGINE_VERSION = "1.0.0";

export type InstallationScenario =
  | "OLD_BUILDING_ADDITION"
  | "EXISTING_ELEVATOR_RENOVATION"
  | "NEW_BUILDING_INSTALLATION";

export type VerificationStatus =
  | "VERIFIED"
  | "UNVERIFIED"
  | "DEMO_MOCK"
  | "EXPIRED";

export type PriceScope =
  | "EQUIPMENT_ONLY"
  | "INSTALLATION_ONLY"
  | "WHOLE_ITEM"
  | "UNKNOWN";

export type SiteMeasurementKey =
  | "shaftWidthMm"
  | "shaftDepthMm"
  | "pitDepthMm"
  | "overheadMm";

export type SiteMeasurementSource =
  | "MANUAL_ENTRY"
  | "DOCUMENT_CONFIRMED"
  | "ADVISOR_MESSAGE";

export interface SelectionSiteMeasurement {
  valueMm: number;
  source: SiteMeasurementSource;
}

export interface SelectionSiteMeasurements {
  shaftWidthMm?: SelectionSiteMeasurement;
  shaftDepthMm?: SelectionSiteMeasurement;
  pitDepthMm?: SelectionSiteMeasurement;
  overheadMm?: SelectionSiteMeasurement;
}

export interface SelectionRequirement {
  installationScenario: InstallationScenario;
  buildingUse?: string;
  buildingType?: string;
  floorCount?: number;
  stopCount?: number;
  floorHeight?: number;
  buildingHeight?: number;
  budgetMin?: number;
  budgetMax?: number;
  hardBudget?: boolean;
  externalInstallationAllowed?: boolean;
  wheelchairAccessRequired?: boolean;
  siteMeasurements?: SelectionSiteMeasurements;
}

export interface SelectionProduct {
  productId: string;
  manufacturer: string;
  brand: string;
  modelCode: string;
  name: string;
  applicableScenarios: InstallationScenario[];
  verificationStatus: VerificationStatus;
  specification: {
    capacityKg?: number;
    speedMps?: number;
    maxFloors?: number;
    maxStops?: number;
    maxTravelM?: number;
    shaftWidthMm?: number;
    shaftDepthMm?: number;
    pitDepthMm?: number;
    overheadMm?: number;
    machineRoomType?: "MRL" | "MR" | "UNKNOWN";
    supportsWheelchairAccess?: boolean;
    wheelchairAccessSourceReference?: string;
  };
  price?: {
    minimumAmount?: number;
    maximumAmount?: number;
    equipmentPriceAmount?: number;
    installationFeeAmount?: number;
    wholeItemPriceAmount?: number;
    conflictingWholeItemPriceAmount?: number;
    priceScope?: PriceScope;
    priceEvidenceConflict?: boolean;
    currency: string;
    validityStatus: "VALID" | "EXPIRED" | "DEMO_MOCK";
    sourceReference?: string;
  };
  specificationSourceReference?: string;
  priceSourceReference?: string;
  sourceReferences: string[];
  specificationVersion?: number;
}

export type BudgetAssessment =
  | "WITHIN_BUDGET"
  | "SLIGHTLY_OVER_BUDGET_IMPROVEMENT"
  | "OVER_BUDGET"
  | "UNKNOWN";

export type SiteVerificationStatus =
  | "MISSING_MEASUREMENT"
  | "CANDIDATE_DATA_MISSING"
  | "NO_CLEAR_CONFLICT"
  | "CONFLICT";

export interface SiteVerificationItem {
  key: SiteMeasurementKey;
  label: string;
  status: SiteVerificationStatus;
  measuredMm?: number;
  measuredSource?: SiteMeasurementSource;
  candidateRequirementMm?: number;
  message: string;
}

export interface SiteVerification {
  items: SiteVerificationItem[];
  hasConflict: boolean;
  requiresOnSiteVerification: true;
  note: string;
}

export interface BudgetComparison {
  referenceBudgetMax?: number;
  totalPriceStatus: "DETERMINED" | "UNKNOWN";
  totalPriceReason?: string;
  priceScope?: PriceScope;
  equipmentPriceAmount?: number;
  installationFeeAmount?: number;
  wholeItemPriceAmount?: number;
  wholeItemPriceEvidenceAmounts?: number[];
  priceEvidenceConflict?: boolean;
  totalAmount?: number;
  overBudgetAmount?: number;
  overBudgetPercent?: number;
  worthComparing?: boolean;
}

export interface RequirementResolution {
  floorCovered: boolean;
  stopCovered: boolean;
  travelCovered: boolean;
  wheelchairAccessRequired: boolean;
  wheelchairAccessCovered: boolean;
  wheelchairAccessEvidenceComplete: boolean;
  evidenceComplete: boolean;
  resolvesRecordedRequirements: boolean;
  missingEvidenceReasons: string[];
}

export interface SelectionCandidate {
  product: SelectionProduct;
  budgetAssessment: BudgetAssessment;
  recommendationType:
    | "PRIMARY"
    | "ALTERNATIVE"
    | "IMPROVEMENT"
    | "OVER_BUDGET_COMPARISON";
  score: number;
  matchingReasons: string[];
  unmatchedConstraints: string[];
  warnings: string[];
  sourceReferences: string[];
  dataClassification: "DEMO_MOCK" | "OPERATIONAL";
  siteVerification?: SiteVerification;
  budgetComparison?: BudgetComparison;
  requirementResolution?: RequirementResolution;
}

export interface SelectionExcludedCandidate {
  product: SelectionProduct;
  exclusionReason: "SITE_DIMENSION_CONFLICT";
  conflictItems: SiteVerificationItem[];
  warnings: string[];
  sourceReferences: string[];
  dataClassification: "DEMO_MOCK" | "OPERATIONAL";
}

export interface SelectionResult {
  status: "COMPLETED" | "NO_VALID_MATCH";
  rulesVersion: string;
  recommendations: SelectionCandidate[];
  alternatives: SelectionCandidate[];
  improvementCandidates: SelectionCandidate[];
  overBudgetCandidates?: SelectionCandidate[];
  excludedCandidates?: SelectionExcludedCandidate[];
  missingInformation: string[];
  riskWarnings: string[];
  professionalReviewRequired: true;
  derivedTargets: {
    stopCount?: number;
    estimatedBuildingHeightM?: number;
    /**
     * Legacy fields retained only for reading historical snapshots.
     * The current screening engine does not derive capacity or speed from floors.
     */
    minimumCapacityKg?: number;
    minimumSpeedMps?: number;
  };
}

export interface SelectionEngineDescriptor {
  name: "deterministic-selection-engine";
  version: string;
  implemented: true;
}

const SITE_MEASUREMENT_DEFINITIONS = [
  { key: "shaftWidthMm", label: "井道净尺寸（宽）" },
  { key: "shaftDepthMm", label: "井道净尺寸（深）" },
  { key: "pitDepthMm", label: "底坑深度" },
  { key: "overheadMm", label: "顶层高度" },
] as const satisfies ReadonlyArray<{
  key: SiteMeasurementKey;
  label: string;
}>;

const SITE_VERIFICATION_NOTE =
  "井道净尺寸、底坑深度、顶层高度仍需现场测量与专业复核，本结果不构成工程适配结论。";
const COMPARISON_MARGIN_RATIO = 0.15;

function formatMoney(value: number): string {
  return `¥${value.toLocaleString("zh-CN")}`;
}

export function describeSelectionEngine(): SelectionEngineDescriptor {
  return {
    name: "deterministic-selection-engine",
    version: SELECTION_ENGINE_VERSION,
    implemented: true,
  };
}

export function derivePreliminaryTargets(
  requirement: SelectionRequirement,
): SelectionResult["derivedTargets"] {
  const estimatedBuildingHeightM =
    requirement.buildingHeight ??
    (requirement.floorCount !== undefined &&
    requirement.floorHeight !== undefined
      ? requirement.floorCount * requirement.floorHeight
      : undefined);

  return {
    ...(requirement.stopCount !== undefined
      ? { stopCount: requirement.stopCount }
      : {}),
    ...(estimatedBuildingHeightM !== undefined
      ? { estimatedBuildingHeightM }
      : {}),
  };
}

function isValidSiteMeasurement(
  measurement: SelectionSiteMeasurement | undefined,
): measurement is SelectionSiteMeasurement {
  return Boolean(
    measurement &&
      Number.isFinite(measurement.valueMm) &&
      measurement.valueMm > 0 &&
      (measurement.source === "MANUAL_ENTRY" ||
        measurement.source === "DOCUMENT_CONFIRMED" ||
        measurement.source === "ADVISOR_MESSAGE"),
  );
}

function buildSiteVerification(
  requirement: SelectionRequirement,
  product: SelectionProduct,
): SiteVerification {
  const items = SITE_MEASUREMENT_DEFINITIONS.map((definition) => {
    const measured = requirement.siteMeasurements?.[definition.key];
    const candidateRequirementMm =
      product.specification[definition.key];
    if (!isValidSiteMeasurement(measured)) {
      return {
        key: definition.key,
        label: definition.label,
        status: "MISSING_MEASUREMENT" as const,
        ...(candidateRequirementMm !== undefined
          ? { candidateRequirementMm }
          : {}),
        message: "可比较，待现场测量",
      };
    }
    if (candidateRequirementMm === undefined) {
      return {
        key: definition.key,
        label: definition.label,
        status: "CANDIDATE_DATA_MISSING" as const,
        measuredMm: measured.valueMm,
        measuredSource: measured.source,
        message: "候选尺寸待确认，仍需现场核实",
      };
    }
    if (candidateRequirementMm > measured.valueMm) {
      return {
        key: definition.key,
        label: definition.label,
        status: "CONFLICT" as const,
        measuredMm: measured.valueMm,
        measuredSource: measured.source,
        candidateRequirementMm,
        message: `冲突：现场记录 ${measured.valueMm} mm 小于候选要求 ${candidateRequirementMm} mm`,
      };
    }
    return {
      key: definition.key,
      label: definition.label,
      status: "NO_CLEAR_CONFLICT" as const,
      measuredMm: measured.valueMm,
      measuredSource: measured.source,
      candidateRequirementMm,
      message: "初筛未见明显冲突，仍需现场复核",
    };
  });

  return {
    items,
    hasConflict: items.some((item) => item.status === "CONFLICT"),
    requiresOnSiteVerification: true,
    note: SITE_VERIFICATION_NOTE,
  };
}

function buildRequirementResolution(input: {
  requirement: SelectionRequirement;
  product: SelectionProduct;
  estimatedBuildingHeightM?: number;
}): RequirementResolution {
  const { requirement, product, estimatedBuildingHeightM } = input;
  const floorCovered =
    requirement.floorCount === undefined
      ? true
      : product.specification.maxFloors !== undefined &&
        product.specification.maxFloors >= requirement.floorCount;
  const stopCovered =
    requirement.stopCount === undefined
      ? true
      : product.specification.maxStops !== undefined &&
        product.specification.maxStops >= requirement.stopCount;
  const travelCovered =
    estimatedBuildingHeightM === undefined
      ? true
      : product.specification.maxTravelM !== undefined &&
        product.specification.maxTravelM >= estimatedBuildingHeightM;
  const wheelchairAccessRequired =
    requirement.wheelchairAccessRequired === true;
  const wheelchairAccessCovered =
    !wheelchairAccessRequired ||
    product.specification.supportsWheelchairAccess === true;
  const wheelchairAccessSource =
    product.specification.wheelchairAccessSourceReference?.trim() ||
    null;
  const wheelchairAccessEvidenceComplete =
    !wheelchairAccessRequired ||
    (wheelchairAccessCovered && Boolean(wheelchairAccessSource));
  const priceEvidenceReference =
    product.price?.sourceReference ?? product.priceSourceReference;
  const genericSourceReference = product.sourceReferences.find(
    (reference) => reference.trim().length > 0,
  );
  const specificationEvidence =
    product.specificationSourceReference?.trim() ||
    genericSourceReference ||
    null;
  const priceEvidence =
    priceEvidenceReference?.trim() || genericSourceReference || null;
  const missingEvidenceReasons: string[] = [];
  if (!specificationEvidence) {
    missingEvidenceReasons.push("缺少候选规格来源依据");
  }
  if (!priceEvidence) {
    missingEvidenceReasons.push("缺少候选价格来源依据");
  }
  if (
    wheelchairAccessRequired &&
    wheelchairAccessCovered &&
    !wheelchairAccessSource
  ) {
    missingEvidenceReasons.push("缺少候选轮椅通行来源依据");
  }
  const evidenceComplete = missingEvidenceReasons.length === 0;

  return {
    floorCovered,
    stopCovered,
    travelCovered,
    wheelchairAccessRequired,
    wheelchairAccessCovered,
    wheelchairAccessEvidenceComplete,
    evidenceComplete,
    resolvesRecordedRequirements:
      floorCovered &&
      stopCovered &&
      travelCovered &&
      wheelchairAccessCovered,
    missingEvidenceReasons,
  };
}

type TotalPriceAssessment =
  | {
      status: "DETERMINED";
      totalAmount: number;
      priceScope: PriceScope;
      priceEvidenceConflict: false;
    }
  | {
      status: "UNKNOWN";
      priceScope: PriceScope;
      reason: string;
      priceEvidenceConflict: boolean;
      wholeItemPriceEvidenceAmounts?: number[];
    };

function assessTotalPrice(
  product: SelectionProduct,
): TotalPriceAssessment {
  const price = product.price;
  if (!price) {
    return {
      status: "UNKNOWN",
      priceScope: "UNKNOWN",
      reason: "缺少价格依据",
      priceEvidenceConflict: false,
    };
  }

  const priceScope = price.priceScope ?? "UNKNOWN";
  if (price.validityStatus === "EXPIRED") {
    return {
      status: "UNKNOWN",
      priceScope,
      reason: "价格依据已过期",
      priceEvidenceConflict: false,
    };
  }
  const wholeItemPriceEvidenceAmounts = [
    price.wholeItemPriceAmount,
    price.conflictingWholeItemPriceAmount,
  ].filter((value): value is number => value !== undefined);
  const distinctWholeItemPriceEvidence = [
    ...new Set(wholeItemPriceEvidenceAmounts),
  ];
  const sameScopeWholeItemConflict =
    priceScope === "WHOLE_ITEM" &&
    distinctWholeItemPriceEvidence.length > 1;
  if (price.priceEvidenceConflict || sameScopeWholeItemConflict) {
    return {
      status: "UNKNOWN",
      priceScope,
      reason: sameScopeWholeItemConflict
        ? `同口径整项报价证据相互冲突（${formatMoney(
            wholeItemPriceEvidenceAmounts[0] ?? 0,
          )} 与 ${formatMoney(
            wholeItemPriceEvidenceAmounts[1] ?? 0,
          )}），不自行取低价`
        : "总价证据存在冲突，不采用单一价格",
      priceEvidenceConflict: true,
      ...(wholeItemPriceEvidenceAmounts.length > 0
        ? { wholeItemPriceEvidenceAmounts }
        : {}),
    };
  }
  if (priceScope !== "WHOLE_ITEM") {
    const onlyEquipmentPrice =
      priceScope === "EQUIPMENT_ONLY" ||
      (price.equipmentPriceAmount !== undefined &&
        price.wholeItemPriceAmount === undefined);
    return {
      status: "UNKNOWN",
      priceScope,
      reason: onlyEquipmentPrice
        ? "仅有设备价，无法判断整项总预算"
        : "价格口径或范围不明，无法判断整项总预算",
      priceEvidenceConflict: false,
    };
  }
  if (price.wholeItemPriceAmount === undefined) {
    return {
      status: "UNKNOWN",
      priceScope,
      reason: "缺少整项价格金额，无法判断总预算",
      priceEvidenceConflict: false,
    };
  }
  if (
    price.equipmentPriceAmount !== undefined &&
    price.installationFeeAmount !== undefined &&
    price.equipmentPriceAmount + price.installationFeeAmount !==
      price.wholeItemPriceAmount
  ) {
    return {
      status: "UNKNOWN",
      priceScope,
      reason: "设备价与安装费合计与整项价格不一致，总价证据冲突",
      priceEvidenceConflict: true,
    };
  }

  return {
    status: "DETERMINED",
    totalAmount: price.wholeItemPriceAmount,
    priceScope,
    priceEvidenceConflict: false,
  };
}

function buildPriceComparisonFields(
  product: SelectionProduct,
  totalPrice: TotalPriceAssessment,
): Pick<
  BudgetComparison,
  | "priceScope"
  | "equipmentPriceAmount"
  | "installationFeeAmount"
  | "wholeItemPriceAmount"
  | "wholeItemPriceEvidenceAmounts"
  | "priceEvidenceConflict"
> {
  return {
    priceScope: totalPrice.priceScope,
    equipmentPriceAmount: product.price?.equipmentPriceAmount,
    installationFeeAmount: product.price?.installationFeeAmount,
    wholeItemPriceAmount:
      totalPrice.status === "DETERMINED"
        ? product.price?.wholeItemPriceAmount
        : undefined,
    wholeItemPriceEvidenceAmounts:
      totalPrice.status === "UNKNOWN" &&
      totalPrice.priceEvidenceConflict
        ? totalPrice.wholeItemPriceEvidenceAmounts
        : undefined,
    priceEvidenceConflict: totalPrice.priceEvidenceConflict,
  };
}

function candidateScore(input: {
  budgetAssessment: BudgetAssessment;
  product: SelectionProduct;
  requirement: SelectionRequirement;
}): number {
  const { budgetAssessment, product, requirement } = input;
  const base =
    budgetAssessment === "WITHIN_BUDGET"
      ? 100
      : budgetAssessment === "SLIGHTLY_OVER_BUDGET_IMPROVEMENT"
        ? 70
        : budgetAssessment === "OVER_BUDGET"
          ? 20
          : 40;
  const floorMargin =
    product.specification.maxFloors !== undefined &&
    requirement.floorCount !== undefined
      ? (product.specification.maxFloors - requirement.floorCount) * 0.1
      : 0;
  return base + floorMargin;
}

export function evaluateSelection(
  requirement: SelectionRequirement,
  products: readonly SelectionProduct[],
): SelectionResult {
  const requirementFloorCount = requirement.floorCount;
  const missingInformation: string[] = [];
  const riskWarnings = [
    "本结果仅为基于已记录需求的初步初筛与对比建议。",
    "结构、基础、井道、底坑和现场安装条件必须由专业勘察确认。",
    "初筛不根据楼层数推导最低载重或最低速度，载重与速度仅作为候选对比参数，不代表工程适配结论。",
  ];

  if (!requirementFloorCount) {
    missingInformation.push("floorCount");
  }
  if (!requirement.stopCount) {
    missingInformation.push("stopCount");
  }
  if (
    requirement.buildingHeight === undefined &&
    requirement.floorHeight === undefined
  ) {
    missingInformation.push("buildingHeightOrFloorHeight");
  }
  if (requirement.budgetMax === undefined) {
    missingInformation.push("budgetMax");
  }

  const targets = derivePreliminaryTargets(requirement);
  const accepted: SelectionCandidate[] = [];
  const excludedCandidates: SelectionExcludedCandidate[] = [];

  for (const product of products) {
    if (
      product.verificationStatus !== "VERIFIED" &&
      product.verificationStatus !== "DEMO_MOCK"
    ) {
      continue;
    }
    if (!product.applicableScenarios.includes(requirement.installationScenario)) {
      continue;
    }
    if (
      requirementFloorCount !== undefined &&
      (product.specification.maxFloors === undefined ||
        product.specification.maxFloors < requirementFloorCount)
    ) {
      continue;
    }
    if (
      targets.estimatedBuildingHeightM !== undefined &&
      product.specification.maxTravelM !== undefined &&
      product.specification.maxTravelM < targets.estimatedBuildingHeightM
    ) {
      continue;
    }

    const siteVerification = buildSiteVerification(requirement, product);
    const dataClassification =
      product.verificationStatus === "DEMO_MOCK"
        ? "DEMO_MOCK"
        : "OPERATIONAL";
    if (siteVerification.hasConflict) {
      const conflicts = siteVerification.items.filter(
        (item) => item.status === "CONFLICT",
      );
      excludedCandidates.push({
        product,
        exclusionReason: "SITE_DIMENSION_CONFLICT",
        conflictItems: conflicts,
        warnings: [
          `有来源的现场测量与候选尺寸存在明确冲突，已排除该候选：${conflicts
            .map((item) => `${item.label} ${item.message}`)
            .join("；")}。`,
          SITE_VERIFICATION_NOTE,
        ],
        sourceReferences: [...product.sourceReferences],
        dataClassification,
      });
      continue;
    }

    const requirementResolution = buildRequirementResolution({
      requirement,
      product,
      estimatedBuildingHeightM: targets.estimatedBuildingHeightM,
    });
    const totalPrice = assessTotalPrice(product);
    const matchingReasons: string[] = [];
    const unmatchedConstraints: string[] = [];
    const warnings: string[] = [SITE_VERIFICATION_NOTE];
    const comparisonSpecParts: string[] = [];
    if (product.specification.capacityKg !== undefined) {
      comparisonSpecParts.push(`载重 ${product.specification.capacityKg} kg`);
    }
    if (product.specification.speedMps !== undefined) {
      comparisonSpecParts.push(`速度 ${product.specification.speedMps} m/s`);
    }
    if (comparisonSpecParts.length > 0) {
      matchingReasons.push(
        `${comparisonSpecParts.join("、")} 作为初筛对比基准参数，不代表工程适配。`,
      );
    } else {
      warnings.push("候选载重或速度未提供，不能据此判断对比范围。");
    }
    if (
      requirementFloorCount !== undefined &&
      product.specification.maxFloors !== undefined
    ) {
      matchingReasons.push(
        `候选最大楼层 ${product.specification.maxFloors}，建筑楼层 ${requirementFloorCount} 层（初筛覆盖核对）。`,
      );
    }
    if (requirement.stopCount !== undefined) {
      if (product.specification.maxStops === undefined) {
        const message = `候选未提供最大停靠站数，无法证明覆盖已记录实际停靠 ${requirement.stopCount} 站需求。`;
        unmatchedConstraints.push(message);
        warnings.push(message);
      } else if (
        product.specification.maxStops < requirement.stopCount
      ) {
        const message = `候选最大停靠站 ${product.specification.maxStops} 站，低于已记录实际停靠 ${requirement.stopCount} 站需求。`;
        unmatchedConstraints.push(message);
        warnings.push(message);
      } else {
        matchingReasons.push(
          `实际停靠 ${requirement.stopCount} 站，候选最大停靠 ${product.specification.maxStops} 站（初筛覆盖核对，仍需专业确认）。`,
        );
      }
    }
    if (
      targets.estimatedBuildingHeightM !== undefined &&
      product.specification.maxTravelM === undefined
    ) {
      const message = `候选未提供最大行程，无法证明覆盖已记录建筑高度 ${targets.estimatedBuildingHeightM} m 的初筛行程需求。`;
      unmatchedConstraints.push(message);
      warnings.push(message);
    }
    if (requirement.wheelchairAccessRequired === true) {
      if (
        product.specification.supportsWheelchairAccess === true
      ) {
        if (
          product.specification.wheelchairAccessSourceReference?.trim()
        ) {
          matchingReasons.push(
            "候选明确支持已记录的轮椅通行需求，并具备可核对的轮椅通行配置来源（初筛覆盖核对，不替代无障碍专业适配复核）。",
          );
        } else {
          warnings.push(
            "候选声明支持轮椅通行，但缺少轮椅通行来源依据，不能据此标为「值得比较」。",
          );
        }
      } else {
        const message =
          product.specification.supportsWheelchairAccess === false
            ? "候选明确不支持已记录的轮椅通行需求。"
            : "候选未提供轮椅通行支持信息，无法证明覆盖已记录轮椅通行需求。";
        unmatchedConstraints.push(message);
        warnings.push(message);
      }
    }
    unmatchedConstraints.push(
      ...requirementResolution.missingEvidenceReasons,
    );

    let budgetAssessment: BudgetAssessment;
    let budgetComparison: BudgetComparison;
    let worthComparing = false;
    const priceComparisonFields = buildPriceComparisonFields(
      product,
      totalPrice,
    );

    if (requirement.budgetMax === undefined) {
      budgetAssessment = "UNKNOWN";
      budgetComparison = {
        ...priceComparisonFields,
        totalPriceStatus: totalPrice.status,
        totalPriceReason:
          totalPrice.status === "UNKNOWN"
            ? totalPrice.reason
            : "客户预算上限未确认",
      };
      warnings.push(
        `总预算暂不可判断：${
          totalPrice.status === "UNKNOWN"
            ? totalPrice.reason
            : "客户预算上限未确认"
        }。`,
      );
    } else if (totalPrice.status === "UNKNOWN") {
      budgetAssessment = "UNKNOWN";
      budgetComparison = {
        ...priceComparisonFields,
        referenceBudgetMax: requirement.budgetMax,
        totalPriceStatus: "UNKNOWN",
        totalPriceReason: totalPrice.reason,
      };
      warnings.push(`总预算暂不可判断：${totalPrice.reason}。`);
    } else {
      const totalAmount = totalPrice.totalAmount;
      const overBudgetAmount = Math.max(
        0,
        totalAmount - requirement.budgetMax,
      );
      const overBudgetPercent =
        requirement.budgetMax > 0
          ? (overBudgetAmount / requirement.budgetMax) * 100
          : 0;
      const worthComparingConditionsMet =
        requirementResolution.resolvesRecordedRequirements &&
        requirementResolution.evidenceComplete &&
        overBudgetPercent <= COMPARISON_MARGIN_RATIO * 100;
      worthComparing =
        totalAmount > requirement.budgetMax &&
        requirement.budgetMax > 0 &&
        worthComparingConditionsMet;
      budgetComparison = {
        ...priceComparisonFields,
        referenceBudgetMax: requirement.budgetMax,
        totalPriceStatus: "DETERMINED",
        totalAmount,
        overBudgetAmount,
        overBudgetPercent: Number(overBudgetPercent.toFixed(1)),
        worthComparing,
      };
      if (totalAmount <= requirement.budgetMax) {
        budgetAssessment = "WITHIN_BUDGET";
        matchingReasons.push(
          `整项价格 ${formatMoney(totalAmount)} 在客户参考预算上限 ${formatMoney(requirement.budgetMax)} 内（初筛预算对照）。`,
        );
      } else if (worthComparing) {
        budgetAssessment = "SLIGHTLY_OVER_BUDGET_IMPROVEMENT";
        matchingReasons.push(
          `整项价格 ${formatMoney(totalAmount)}，超出参考预算 ${formatMoney(overBudgetAmount)}（${overBudgetPercent.toFixed(1)}%）；已明确覆盖已记录需求并具备依据，标为「值得比较」，不代表预算内或工程适配。`,
        );
      } else {
        budgetAssessment = "OVER_BUDGET";
        const why =
          !requirementResolution.resolvesRecordedRequirements
            ? "未明确覆盖全部已记录需求"
            : !requirementResolution.evidenceComplete
              ? "缺少完整规格或价格依据"
              : "超出初筛比较范围";
        warnings.push(
          `整项价格 ${formatMoney(totalAmount)}，超出参考预算 ${formatMoney(overBudgetAmount)}（${overBudgetPercent.toFixed(1)}%）；${why}，不标为「值得比较」或预算内。`,
        );
      }
    }

    const candidate: SelectionCandidate = {
      product,
      budgetAssessment,
      recommendationType:
        budgetAssessment === "SLIGHTLY_OVER_BUDGET_IMPROVEMENT"
          ? "IMPROVEMENT"
          : budgetAssessment === "OVER_BUDGET"
            ? "OVER_BUDGET_COMPARISON"
            : "PRIMARY",
      score: candidateScore({
        budgetAssessment,
        product,
        requirement,
      }),
      matchingReasons,
      unmatchedConstraints,
      warnings,
      sourceReferences: [...product.sourceReferences],
      dataClassification,
      siteVerification,
      budgetComparison,
      requirementResolution,
    };

    if (budgetAssessment === "OVER_BUDGET" && requirement.hardBudget) {
      continue;
    }
    accepted.push(candidate);
  }

  accepted.sort((left, right) => right.score - left.score);
  const primary = accepted.filter(
    (candidate) =>
      candidate.budgetAssessment === "WITHIN_BUDGET" ||
      candidate.budgetAssessment === "UNKNOWN",
  );
  const improvementCandidates = accepted.filter(
    (candidate) =>
      candidate.budgetAssessment ===
      "SLIGHTLY_OVER_BUDGET_IMPROVEMENT",
  );
  const overBudgetCandidates = accepted.filter(
    (candidate) => candidate.budgetAssessment === "OVER_BUDGET",
  );
  const recommended = primary[0];
  if (recommended) {
    recommended.recommendationType = "PRIMARY";
  }
  for (const candidate of primary.slice(1)) {
    candidate.recommendationType = "ALTERNATIVE";
  }
  for (const candidate of improvementCandidates) {
    candidate.recommendationType = "IMPROVEMENT";
  }
  for (const candidate of overBudgetCandidates) {
    candidate.recommendationType = "OVER_BUDGET_COMPARISON";
  }

  return {
    status: accepted.length > 0 ? "COMPLETED" : "NO_VALID_MATCH",
    rulesVersion: SELECTION_ENGINE_VERSION,
    recommendations: recommended ? [recommended] : [],
    alternatives: primary.slice(1),
    improvementCandidates,
    overBudgetCandidates,
    excludedCandidates,
    missingInformation,
    riskWarnings,
    professionalReviewRequired: true,
    derivedTargets: targets,
  };
}
