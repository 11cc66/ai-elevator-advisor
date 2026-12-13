import { describe, expect, it } from "vitest";

import { buildSelectionBasisPresentation } from "../src/modules/selection/basis-presentation";

const result = {
  status: "COMPLETED" as const,
  rulesVersion: "1.0.0",
  recommendations: [],
  alternatives: [],
  improvementCandidates: [],
  missingInformation: [],
  riskWarnings: [],
  professionalReviewRequired: true as const,
  derivedTargets: {
    minimumCapacityKg: 800,
    minimumSpeedMps: 1,
    estimatedBuildingHeightM: 24,
  },
};

describe("buildSelectionBasisPresentation", () => {
  it("distinguishes a customer-stated total height from a derived estimate", () => {
    const stated = buildSelectionBasisPresentation({
      requirementId: "requirement-v2",
      rulesVersion: "1.0.0",
      result,
      requirement: {
        id: "requirement-v2",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 2,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          floorHeight: 3,
          buildingHeight: 24,
          budgetMax: 500_000,
          externalInstallationAllowed: false,
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
      },
    });

    expect(stated).toMatchObject({
      availability: "AVAILABLE",
      requirementVersion: 2,
      heightBasis: {
        kind: "CUSTOMER_STATED",
        valueM: 24,
        label: "客户填写",
      },
      rulesVersion: "1.0.0",
      derivedTargets: {
        minimumCapacityKg: 800,
        minimumSpeedMps: 1,
      },
    });

    const derived = buildSelectionBasisPresentation({
      requirementId: "requirement-v3",
      rulesVersion: "1.0.0",
      result,
      requirement: {
        id: "requirement-v3",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 3,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          floorHeight: 3,
          budgetMax: 500_000,
          externalInstallationAllowed: false,
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T02:00:00.000Z"),
      },
    });

    expect(derived.heightBasis).toEqual({
      kind: "DERIVED",
      valueM: 24,
      label: "按楼层和层高推算",
      description: "8 层 × 3 m/层 = 24 m",
    });
  });

  it("uses the persisted requirement identity when the snapshot is complete", () => {
    const basis = buildSelectionBasisPresentation({
      requirementId: "requirement-v1",
      rulesVersion: "1.0.0",
      result,
      inputSnapshot: {
        requirementId: "requirement-v1",
        requirementVersion: 1,
        confirmedFields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 7,
          floorHeight: 3.2,
          budgetMax: 480_000,
          externalInstallationAllowed: false,
          missingFields: [],
          professionalReviewRequired: true,
        },
      },
    });

    expect(basis).toMatchObject({
      availability: "AVAILABLE",
      requirementId: "requirement-v1",
      requirementVersion: 1,
      heightBasis: {
        kind: "DERIVED",
        valueM: 22.4,
      },
    });
  });

  it("fails closed when neither a bound requirement nor a safe snapshot exists", () => {
    expect(
      buildSelectionBasisPresentation({
        requirementId: "requirement-missing",
        rulesVersion: "1.0.0",
        result,
        inputSnapshot: null,
      }),
    ).toMatchObject({
      availability: "UNAVAILABLE",
      requirementVersion: null,
      confirmedInputs: [],
    });
  });
});
