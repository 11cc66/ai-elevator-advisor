export const SELECTION_ENGINE_VERSION = "1.1.0";

export type InstallationScenario =
  | "OLD_BUILDING_ADDITION"
  | "EXISTING_ELEVATOR_RENOVATION"
  | "NEW_BUILDING_INSTALLATION";

export type VerificationStatus =
  | "VERIFIED"
  | "UNVERIFIED"
  | "DEMO_MOCK"
  | "EXPIRED";

export type FeePriceScope =
  | "EQUIPMENT_ONLY"
  | "INSTALLATION_ONLY"
  | "WHOLE_ITEM"
  | "UNKNOWN";

export type PriceScope =
  | FeePriceScope
  | "HISTORICAL_PROJECT_EQUIPMENT_ONLY"
  | "HISTORICAL_PROJECT_INSTALLATION_ONLY"
  | "HISTORICAL_PROJECT_WHOLE_ITEM"
  | "HISTORICAL_PROJECT_UNKNOWN";

const HISTORICAL_PRICE_SCOPE_TO_FEE_SCOPE: Partial<
  Record<PriceScope, FeePriceScope>
> = {
  HISTORICAL_PROJECT_EQUIPMENT_ONLY: "EQUIPMENT_ONLY",
  HISTORICAL_PROJECT_INSTALLATION_ONLY: "INSTALLATION_ONLY",
  HISTORICAL_PROJECT_WHOLE_ITEM: "WHOLE_ITEM",
  HISTORICAL_PROJECT_UNKNOWN: "UNKNOWN",
};

export function isHistoricalProjectPriceScope(
  scope: PriceScope | null | undefined,
): boolean {
  return (
    scope !== undefined &&
    scope !== null &&
    Object.prototype.hasOwnProperty.call(
      HISTORICAL_PRICE_SCOPE_TO_FEE_SCOPE,
      scope,
    )
  );
}

export function toHistoricalProjectPriceScope(
  scope: FeePriceScope,
): PriceScope {
  if (scope === "EQUIPMENT_ONLY") {
    return "HISTORICAL_PROJECT_EQUIPMENT_ONLY";
  }
  if (scope === "INSTALLATION_ONLY") {
    return "HISTORICAL_PROJECT_INSTALLATION_ONLY";
  }
  if (scope === "WHOLE_ITEM") {
    return "HISTORICAL_PROJECT_WHOLE_ITEM";
  }
  return "HISTORICAL_PROJECT_UNKNOWN";
}

export function toFeePriceScope(
  scope: PriceScope | null | undefined,
): FeePriceScope {
  if (scope === undefined || scope === null) {
    return "UNKNOWN";
  }
  return (
    HISTORICAL_PRICE_SCOPE_TO_FEE_SCOPE[scope] ??
    (scope === "EQUIPMENT_ONLY" ||
    scope === "INSTALLATION_ONLY" ||
    scope === "WHOLE_ITEM" ||
    scope === "UNKNOWN"
      ? scope
      : "UNKNOWN")
  );
}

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
  configurationCode?: string;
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
    region?: string;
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
  currency?: string;
  priceRegion?: string;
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

export type RequirementCoverageStatus =
  | "SATISFIED"
  | "UNKNOWN"
  | "NOT_MET";

export interface RequirementResolution {
  floorCovered: boolean;
  stopCovered: boolean;
  travelCovered: boolean;
  wheelchairAccessRequired: boolean;
  wheelchairAccessCovered: boolean;
  wheelchairAccessEvidenceComplete: boolean;
  requirementCoverageStatus: RequirementCoverageStatus;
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
    | "OVER_BUDGET_COMPARISON"
    | "UNMET_REQUIREMENT"
    | "UNKNOWN_REQUIREMENT"
    | "UNKNOWN_BUDGET";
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
  unmetCandidates?: SelectionCandidate[];
  unknownCandidates?: SelectionCandidate[];
  budgetUnknownCandidates?: SelectionCandidate[];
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
  const floorStatus: RequirementCoverageStatus =
    requirement.floorCount === undefined
      ? "SATISFIED"
      : product.specification.maxFloors === undefined
        ? "UNKNOWN"
        : product.specification.maxFloors >= requirement.floorCount
          ? "SATISFIED"
          : "NOT_MET";
  const stopStatus: RequirementCoverageStatus =
    requirement.stopCount === undefined
      ? "SATISFIED"
      : product.specification.maxStops === undefined
        ? "UNKNOWN"
        : product.specification.maxStops >= requirement.stopCount
          ? "SATISFIED"
          : "NOT_MET";
  const travelStatus: RequirementCoverageStatus =
    estimatedBuildingHeightM === undefined
      ? "SATISFIED"
      : product.specification.maxTravelM === undefined
        ? "UNKNOWN"
        : product.specification.maxTravelM >= estimatedBuildingHeightM
          ? "SATISFIED"
          : "NOT_MET";
  const wheelchairAccessRequired =
    requirement.wheelchairAccessRequired === true;
  const wheelchairAccessCovered =
    !wheelchairAccessRequired ||
    product.specification.supportsWheelchairAccess === true;
  const wheelchairAccessSource =
    product.specification.wheelchairAccessSourceReference?.trim() ||
    null;
  const wheelchairStatus: RequirementCoverageStatus =
    !wheelchairAccessRequired
      ? "SATISFIED"
      : product.specification.supportsWheelchairAccess === false
        ? "NOT_MET"
        : product.specification.supportsWheelchairAccess === true &&
            wheelchairAccessSource
          ? "SATISFIED"
          : "UNKNOWN";
  const coverageStatuses: RequirementCoverageStatus[] = [
    floorStatus,
    stopStatus,
    travelStatus,
    wheelchairStatus,
  ];
  const requirementCoverageStatus: RequirementCoverageStatus =
    coverageStatuses.includes("NOT_MET")
      ? "NOT_MET"
      : coverageStatuses.includes("UNKNOWN")
        ? "UNKNOWN"
        : "SATISFIED";
  const floorCovered = floorStatus === "SATISFIED";
  const stopCovered = stopStatus === "SATISFIED";
  const travelCovered = travelStatus === "SATISFIED";
  const wheelchairAccessEvidenceComplete =
    !wheelchairAccessRequired ||
    (wheelchairAccessCovered && Boolean(wheelchairAccessSource));
  const priceEvidenceReference =
    product.price?.sourceReference ?? product.priceSourceReference;
  const specificationEvidence =
    product.specificationSourceReference?.trim() || null;
  const priceEvidence = priceEvidenceReference?.trim() || null;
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
    requirementCoverageStatus,
    evidenceComplete,
    resolvesRecordedRequirements:
      requirementCoverageStatus === "SATISFIED",
    missingEvidenceReasons,
  };
}

type TotalPriceAssessment =
  | {
      status: "DETERMINED";
      totalAmount: number;
      priceScope: PriceScope;
      currency: string;
      priceEvidenceConflict: false;
    }
  | {
      status: "UNKNOWN";
      priceScope: PriceScope;
      reason: string;
      currency?: string;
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
      currency: price.currency,
      priceEvidenceConflict: false,
    };
  }
  const currency = price.currency?.trim() || "UNKNOWN";
  const wholeItemPriceEvidenceAmounts = [
    price.wholeItemPriceAmount,
    price.conflictingWholeItemPriceAmount,
  ].filter((value): value is number => value !== undefined);
  const distinctWholeItemPriceEvidence = [
    ...new Set(wholeItemPriceEvidenceAmounts),
  ];
  const sameScopeWholeItemConflict =
    distinctWholeItemPriceEvidence.length > 1;
  const priceEvidenceConflict =
    Boolean(price.priceEvidenceConflict) ||
    sameScopeWholeItemConflict;
  if (isHistoricalProjectPriceScope(priceScope)) {
    if (priceEvidenceConflict) {
      return {
        status: "UNKNOWN",
        priceScope,
        reason:
          "历史项目公开价证据存在冲突，仅保留原记录，不采用单一金额或据此判断当前预算",
        currency,
        priceEvidenceConflict: true,
        ...(wholeItemPriceEvidenceAmounts.length > 0
          ? { wholeItemPriceEvidenceAmounts }
          : {}),
      };
    }
    return {
      status: "UNKNOWN",
      priceScope,
      reason:
        "历史项目公开价仅作当时项目参考，缺少当前项目可比价格，不参与当前预算判断",
      currency,
      priceEvidenceConflict: false,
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
      currency: price.currency,
      priceEvidenceConflict: false,
    };
  }
  if (currency.toUpperCase() !== "CNY") {
    return {
      status: "UNKNOWN",
      priceScope,
      reason:
        currency === "UNKNOWN"
          ? "缺少人民币币种信息，不自行换汇判断总预算"
          : `非人民币报价（${currency}），不自行换汇判断总预算`,
      currency,
      priceEvidenceConflict: false,
    };
  }
  if (priceEvidenceConflict) {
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
      currency,
      priceEvidenceConflict: true,
      ...(wholeItemPriceEvidenceAmounts.length > 0
        ? { wholeItemPriceEvidenceAmounts }
        : {}),
    };
  }
  const explicitPriceSource =
    (price.sourceReference ?? product.priceSourceReference)?.trim() ||
    null;
  if (!explicitPriceSource) {
    return {
      status: "UNKNOWN",
      priceScope,
      reason: "缺少整项价格来源，不能判断总预算",
      currency,
      priceEvidenceConflict: false,
    };
  }
  if (price.wholeItemPriceAmount === undefined) {
    return {
      status: "UNKNOWN",
      priceScope,
      reason: "缺少整项价格金额，无法判断总预算",
      currency,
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
      currency,
      priceEvidenceConflict: true,
    };
  }

  return {
    status: "DETERMINED",
    totalAmount: price.wholeItemPriceAmount,
    priceScope,
    currency,
    priceEvidenceConflict: false,
  };
}

function buildPriceComparisonFields(
  product: SelectionProduct,
  totalPrice: TotalPriceAssessment,
): Pick<
  BudgetComparison,
  | "priceScope"
  | "currency"
  | "priceRegion"
  | "equipmentPriceAmount"
  | "installationFeeAmount"
  | "wholeItemPriceAmount"
  | "wholeItemPriceEvidenceAmounts"
  | "priceEvidenceConflict"
> {
  const priceEvidenceConflict =
    totalPrice.priceEvidenceConflict;
  const wholeItemPriceDisplayAllowed =
    totalPrice.priceScope === "WHOLE_ITEM" ||
    isHistoricalProjectPriceScope(totalPrice.priceScope);
  return {
    priceScope: totalPrice.priceScope,
    currency: product.price?.currency?.trim() || "CNY",
    priceRegion: product.price?.region?.trim() || undefined,
    equipmentPriceAmount: product.price?.equipmentPriceAmount,
    installationFeeAmount: product.price?.installationFeeAmount,
    wholeItemPriceAmount:
      !priceEvidenceConflict &&
      wholeItemPriceDisplayAllowed
        ? product.price?.wholeItemPriceAmount
        : undefined,
    wholeItemPriceEvidenceAmounts:
      totalPrice.status === "UNKNOWN" &&
      priceEvidenceConflict
        ? totalPrice.wholeItemPriceEvidenceAmounts
        : undefined,
    priceEvidenceConflict,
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
    "关键规格未知不视作满足已记录需求；首推仅来自已记录需求已满足且人民币整项价格口径明确的候选。",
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
  const withinBudgetCandidates: SelectionCandidate[] = [];
  const improvementCandidates: SelectionCandidate[] = [];
  const overBudgetCandidates: SelectionCandidate[] = [];
  const unmetCandidates: SelectionCandidate[] = [];
  const unknownCandidates: SelectionCandidate[] = [];
  const budgetUnknownCandidates: SelectionCandidate[] = [];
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
    if (requirementFloorCount !== undefined) {
      if (product.specification.maxFloors === undefined) {
        const message = `候选未提供最大楼层，无法证明覆盖已记录建筑楼层 ${requirementFloorCount} 层需求。`;
        unmatchedConstraints.push(message);
        warnings.push(message);
      } else if (
        product.specification.maxFloors < requirementFloorCount
      ) {
        const message = `候选最大楼层 ${product.specification.maxFloors} 层，低于已记录建筑楼层 ${requirementFloorCount} 层需求。`;
        unmatchedConstraints.push(message);
        warnings.push(message);
      } else {
        matchingReasons.push(
          `候选最大楼层 ${product.specification.maxFloors}，建筑楼层 ${requirementFloorCount} 层（初筛覆盖核对）。`,
        );
      }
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
    if (targets.estimatedBuildingHeightM !== undefined) {
      if (product.specification.maxTravelM === undefined) {
        const message = `候选未提供最大行程，无法证明覆盖已记录建筑高度 ${targets.estimatedBuildingHeightM} m 的初筛行程需求。`;
        unmatchedConstraints.push(message);
        warnings.push(message);
      } else if (
        product.specification.maxTravelM <
        targets.estimatedBuildingHeightM
      ) {
        const message = `候选最大行程 ${product.specification.maxTravelM} m，低于已记录建筑高度 ${targets.estimatedBuildingHeightM} m 的初筛行程需求。`;
        unmatchedConstraints.push(message);
        warnings.push(message);
      }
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
    const coverageSatisfied =
      requirementResolution.requirementCoverageStatus === "SATISFIED";
    // In this pilot, only recorded wheelchair access requires dedicated
    // equipment-source proof to justify a slightly over-budget comparison.
    const hasSourcedSpecificRequirement =
      requirementResolution.wheelchairAccessRequired &&
      requirementResolution.wheelchairAccessCovered &&
      requirementResolution.wheelchairAccessEvidenceComplete;
    const priceComparisonFields = buildPriceComparisonFields(
      product,
      totalPrice,
    );

    if (requirement.budgetMax === undefined) {
      budgetAssessment = "UNKNOWN";
      budgetComparison = {
        ...priceComparisonFields,
        totalPriceStatus: totalPrice.status,
        worthComparing: false,
        totalPriceReason:
          totalPrice.status === "UNKNOWN"
            ? totalPrice.reason
            : "客户预算上限未确认",
      };
      if (coverageSatisfied) {
        warnings.push(
          `总预算暂不可判断：${
            totalPrice.status === "UNKNOWN"
              ? totalPrice.reason
              : "客户预算上限未确认"
          }。`,
        );
      }
    } else if (totalPrice.status === "UNKNOWN") {
      budgetAssessment = "UNKNOWN";
      budgetComparison = {
        ...priceComparisonFields,
        referenceBudgetMax: requirement.budgetMax,
        totalPriceStatus: "UNKNOWN",
        totalPriceReason: totalPrice.reason,
        worthComparing: false,
      };
      if (coverageSatisfied) {
        warnings.push(`总预算暂不可判断：${totalPrice.reason}。`);
      }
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
        coverageSatisfied &&
        hasSourcedSpecificRequirement &&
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
        if (coverageSatisfied) {
          matchingReasons.push(
            `整项价格 ${formatMoney(totalAmount)} 在客户参考预算上限 ${formatMoney(requirement.budgetMax)} 内（初筛预算对照）。`,
          );
        }
      } else if (worthComparing) {
        budgetAssessment = "SLIGHTLY_OVER_BUDGET_IMPROVEMENT";
        matchingReasons.push(
          `整项价格 ${formatMoney(totalAmount)}，超出参考预算 ${formatMoney(overBudgetAmount)}（${overBudgetPercent.toFixed(1)}%）；已明确覆盖已记录需求并具备依据，标为「值得比较」，不代表预算内或工程适配。`,
        );
      } else {
        budgetAssessment = "OVER_BUDGET";
        if (coverageSatisfied) {
          const why = !requirementResolution.evidenceComplete
            ? "缺少完整规格或价格依据"
            : !hasSourcedSpecificRequirement
              ? "缺少可由来源证明解决的已记录专项需求"
              : "超出初筛比较范围";
          warnings.push(
            `整项价格 ${formatMoney(totalAmount)}，超出参考预算 ${formatMoney(overBudgetAmount)}（${overBudgetPercent.toFixed(1)}%）；${why}，不标为「值得比较」或预算内。`,
          );
        }
      }
    }

    const candidateBudgetAssessment =
      requirementResolution.requirementCoverageStatus === "SATISFIED"
        ? budgetAssessment
        : "UNKNOWN";
    const candidate: SelectionCandidate = {
      product,
      budgetAssessment: candidateBudgetAssessment,
      recommendationType: "UNKNOWN_BUDGET",
      score: candidateScore({
        budgetAssessment: candidateBudgetAssessment,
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

    if (
      requirementResolution.requirementCoverageStatus === "NOT_MET"
    ) {
      candidate.recommendationType = "UNMET_REQUIREMENT";
      unmetCandidates.push(candidate);
      continue;
    }
    if (
      requirementResolution.requirementCoverageStatus === "UNKNOWN"
    ) {
      candidate.recommendationType = "UNKNOWN_REQUIREMENT";
      unknownCandidates.push(candidate);
      continue;
    }
    if (budgetAssessment === "UNKNOWN") {
      candidate.recommendationType = "UNKNOWN_BUDGET";
      budgetUnknownCandidates.push(candidate);
      continue;
    }
    if (budgetAssessment === "WITHIN_BUDGET") {
      withinBudgetCandidates.push(candidate);
      continue;
    }
    if (
      budgetAssessment === "SLIGHTLY_OVER_BUDGET_IMPROVEMENT"
    ) {
      candidate.recommendationType = "IMPROVEMENT";
      improvementCandidates.push(candidate);
      continue;
    }
    if (budgetAssessment === "OVER_BUDGET") {
      if (requirement.hardBudget) {
        continue;
      }
      candidate.recommendationType = "OVER_BUDGET_COMPARISON";
      overBudgetCandidates.push(candidate);
      continue;
    }
  }

  const byScoreDesc = (
    left: SelectionCandidate,
    right: SelectionCandidate,
  ) => right.score - left.score;
  withinBudgetCandidates.sort(byScoreDesc);
  improvementCandidates.sort(byScoreDesc);
  overBudgetCandidates.sort(byScoreDesc);
  unmetCandidates.sort(byScoreDesc);
  unknownCandidates.sort(byScoreDesc);
  budgetUnknownCandidates.sort(byScoreDesc);

  const recommended = withinBudgetCandidates[0];
  if (recommended) {
    recommended.recommendationType = "PRIMARY";
  }
  for (const candidate of withinBudgetCandidates.slice(1)) {
    candidate.recommendationType = "ALTERNATIVE";
  }

  const completedCandidateCount =
    withinBudgetCandidates.length +
    improvementCandidates.length +
    overBudgetCandidates.length +
    budgetUnknownCandidates.length;

  return {
    status: completedCandidateCount > 0 ? "COMPLETED" : "NO_VALID_MATCH",
    rulesVersion: SELECTION_ENGINE_VERSION,
    recommendations: recommended ? [recommended] : [],
    alternatives: withinBudgetCandidates.slice(1),
    improvementCandidates,
    overBudgetCandidates,
    unmetCandidates,
    unknownCandidates,
    budgetUnknownCandidates,
    excludedCandidates,
    missingInformation,
    riskWarnings,
    professionalReviewRequired: true,
    derivedTargets: targets,
  };
}
