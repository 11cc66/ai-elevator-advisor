import {
  evaluateSelection,
  type SelectionSiteMeasurements,
  type SiteMeasurementSource,
} from "../../../../../packages/selection-engine/src/index";

import { AppError } from "@/server/http/errors";
import type { RequirementDraft } from "@elevator/contracts";

import {
  createSelectionRun,
  getLatestRequirement,
  listCatalogProducts,
  listSelectionRuns,
} from "../mvp/store";
import { deriveBuildingHeightBasisFromFields } from "./basis-presentation";
import { toSelectionRunPublicDto } from "./public-dto";

const SITE_MEASUREMENT_FIELDS = [
  "shaftWidthMm",
  "shaftDepthMm",
  "pitDepthMm",
  "overheadMm",
] as const;

function deriveSiteMeasurementSource(
  fields: RequirementDraft,
  fieldKey: (typeof SITE_MEASUREMENT_FIELDS)[number],
): SiteMeasurementSource | null {
  const provenance = fields.fieldProvenance?.[fieldKey];
  if (!provenance) {
    return null;
  }
  if (provenance.kind === "MANUAL_ENTRY") {
    return "MANUAL_ENTRY";
  }
  if (provenance.kind === "DOCUMENT_CONFIRMED") {
    return "DOCUMENT_CONFIRMED";
  }
  if (provenance.kind === "ADVISOR_MESSAGE") {
    return "ADVISOR_MESSAGE";
  }
  return null;
}

function deriveSiteMeasurements(
  fields: RequirementDraft,
): SelectionSiteMeasurements | undefined {
  const measurements: SelectionSiteMeasurements = {};
  let hasSourceBackedMeasurement = false;
  for (const fieldKey of SITE_MEASUREMENT_FIELDS) {
    const valueMm = fields[fieldKey];
    const source = deriveSiteMeasurementSource(fields, fieldKey);
    if (valueMm === undefined || !source) {
      continue;
    }
    hasSourceBackedMeasurement = true;
    measurements[fieldKey] = { valueMm, source };
  }
  return hasSourceBackedMeasurement ? measurements : undefined;
}

export async function runPreliminarySelection(input: {
  projectId: string;
  userId: string;
  requirementVersion: number;
}) {
  const requirement = await getLatestRequirement(input.projectId);
  if (!requirement || requirement.version !== input.requirementVersion) {
    throw new AppError(
      "REQUIREMENT_VERSION_CONFLICT",
      "需求版本已变化，请刷新后重新选型。",
      409,
    );
  }
  if (requirement.status !== "CUSTOMER_CONFIRMED") {
    throw new AppError(
      "REQUIREMENT_NOT_CONFIRMED",
      "客户确认需求后才能进行初步选型。",
      409,
    );
  }

  const products = await listCatalogProducts();
  const confirmedFields = {
    ...requirement.fields,
    installationScenario: requirement.installationScenario,
    missingFields: [],
    professionalReviewRequired: true,
  };
  const siteMeasurements = deriveSiteMeasurements(confirmedFields);
  const result = evaluateSelection(
    {
      installationScenario: requirement.installationScenario,
      buildingUse: requirement.fields.buildingUse,
      buildingType: requirement.fields.buildingType,
      floorCount: requirement.fields.floorCount,
      stopCount: requirement.fields.stopCount,
      floorHeight: requirement.fields.floorHeight,
      buildingHeight: requirement.fields.buildingHeight,
      budgetMin: requirement.fields.budgetMin,
      budgetMax: requirement.fields.budgetMax,
      hardBudget: false,
      externalInstallationAllowed:
        requirement.fields.externalInstallationAllowed,
      wheelchairAccessRequired:
        requirement.fields.wheelchairAccessRequired,
      siteMeasurements,
    },
    products,
  );
  return createSelectionRun({
    projectId: input.projectId,
    requirementId: requirement.id,
    expectedRequirementVersion: requirement.version,
    createdById: input.userId,
    inputSnapshot: {
      projectId: input.projectId,
      requirementId: requirement.id,
      requirementVersion: requirement.version,
      requirementStatus: requirement.status,
      confirmedFields,
      siteMeasurements: siteMeasurements ?? null,
      buildingHeightBasis:
        deriveBuildingHeightBasisFromFields(confirmedFields),
      products: products.map((product) => ({
        productId: product.productId,
        modelCode: product.modelCode,
        configurationCode: product.configurationCode,
        specificationVersion: product.specificationVersion,
        specificationId: product.specificationId,
        priceVersion: product.priceVersion,
        verificationStatus: product.verificationStatus,
        specificationSourceReference:
          product.specificationSourceReference ?? null,
        priceSourceReference:
          product.priceSourceReference ?? null,
        sourceReferences: product.sourceReferences,
        specification: { ...product.specification },
        price: product.price ? { ...product.price } : null,
      })),
    },
    result,
  });
}

export { listSelectionRuns };

export async function listPublicSelectionRuns(projectId: string) {
  const runs = await listSelectionRuns(projectId);
  return runs.map(toSelectionRunPublicDto);
}
