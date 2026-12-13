import { describe, expect, it } from "vitest";

import { toSelectionRunPublicDto } from "../src/modules/selection/public-dto";

const result = {
  status: "COMPLETED" as const,
  rulesVersion: "1.0.0",
  recommendations: [],
  alternatives: [],
  improvementCandidates: [],
  missingInformation: [],
  riskWarnings: ["需专业复核"],
  professionalReviewRequired: true as const,
  derivedTargets: {
    minimumCapacityKg: 1000,
  },
};

describe("toSelectionRunPublicDto", () => {
  it("uses an explicit public whitelist and excludes internal evidence", () => {
    const dto = toSelectionRunPublicDto({
      id: "run-1",
      projectId: "project-1",
      requirementId: "requirement-v2",
      status: "COMPLETED",
      rulesVersion: "1.0.0",
      result,
      createdAt: new Date("2026-12-14T01:00:00.000Z"),
      inputSnapshot: {
        requirementId: "requirement-v2",
        confirmedFields: {
          buildingDescription: "SENSITIVE_INPUT_SNAPSHOT_MARKER",
        },
        products: [{ productId: "SENSITIVE_PRODUCT_INPUT" }],
      },
      requirement: {
        id: "requirement-v2",
        projectId: "project-1",
        conversationId: "SENSITIVE_CONVERSATION_ID",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 2,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingDescription: "SENSITIVE_DESCRIPTION_MARKER",
          fieldSources: {
            buildingDescription:
              "manual-entry:SENSITIVE_REQUEST_ID:SENSITIVE_ACTOR_ID",
          },
          fieldProvenance: {
            buildingDescription: {
              kind: "MANUAL_ENTRY",
              value: "SENSITIVE_PROVENANCE_VALUE",
              requestId: "SENSITIVE_REQUEST_ID",
              updatedById: "SENSITIVE_ACTOR_ID",
              updatedAt: "2026-12-14T01:00:00.000Z",
            },
          },
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T01:00:00.000Z"),
      },
    });

    expect(Object.keys(dto).sort()).toEqual([
      "createdAt",
      "id",
      "projectId",
      "requirementId",
      "result",
      "rulesVersion",
      "status",
    ]);
    const serialized = JSON.stringify(dto);
    expect(serialized).not.toContain("inputSnapshot");
    expect(dto).not.toHaveProperty("requirement");
    expect(serialized).not.toContain("fieldSources");
    expect(serialized).not.toContain("fieldProvenance");
    expect(serialized).not.toContain("conversationId");
    expect(serialized).not.toContain("SENSITIVE_");
  });
});
