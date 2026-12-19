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

function r3LegacyRoundedMeasurement(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

describe("buildSelectionBasisPresentation", () => {
  it("distinguishes a customer-stated total height from a derived estimate", () => {
    const stated = buildSelectionBasisPresentation({
      projectId: "project-1",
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
      projectId: "project-1",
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
      projectId: "project-1",
      requirementId: "requirement-v1",
      rulesVersion: "1.0.0",
      result: {
        ...result,
        derivedTargets: {
          ...result.derivedTargets,
          estimatedBuildingHeightM: 22.4,
        },
      },
      inputSnapshot: {
        projectId: "project-1",
        requirementId: "requirement-v1",
        requirementVersion: 1,
        requirementStatus: "CUSTOMER_CONFIRMED",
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

  it("keeps a historical 1.0.0 selection, its original snapshot, and its original binding intact", () => {
    const fields = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3,
      budgetMax: 500_000,
      externalInstallationAllowed: false,
      missingFields: [],
      professionalReviewRequired: true,
    };
    const basis = buildSelectionBasisPresentation({
      projectId: "project-legacy",
      requirementId: "requirement-legacy-v1",
      rulesVersion: "1.0.0",
      result: {
        ...result,
        rulesVersion: "1.0.0",
        derivedTargets: {
          minimumCapacityKg: 1000,
          minimumSpeedMps: 1.5,
          estimatedBuildingHeightM: 24,
        },
      },
      inputSnapshot: {
        projectId: "project-legacy",
        requirementId: "requirement-legacy-v1",
        requirementVersion: 1,
        requirementStatus: "CUSTOMER_CONFIRMED",
        confirmedFields: fields,
        buildingHeightBasis: {
          source: "DERIVED_FROM_FLOOR_COUNT_AND_FLOOR_HEIGHT",
          valueM: 24,
        },
      },
      requirement: {
        id: "requirement-legacy-v1",
        projectId: "project-legacy",
        conversationId: "conversation-legacy",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 1,
        fields,
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-01T00:00:00.000Z"),
      },
    });

    expect(basis).toMatchObject({
      availability: "AVAILABLE",
      requirementId: "requirement-legacy-v1",
      requirementVersion: 1,
      rulesVersion: "1.0.0",
      derivedTargets: {
        minimumCapacityKg: 1000,
        minimumSpeedMps: 1.5,
        estimatedBuildingHeightM: 24,
      },
    });
  });

  it("stays compatible with legacy identity-only snapshots when the bound requirement is valid", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v2",
      rulesVersion: "1.0.0",
      result,
      inputSnapshot: {
        requirementId: "requirement-v2",
        requirementVersion: 2,
        products: [
          {
            productId: "product-1",
            specificationVersion: 1,
          },
        ],
      },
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

    expect(basis.availability).toBe("AVAILABLE");
    expect(basis.requirementVersion).toBe(2);
  });

  it("fails closed when neither a bound requirement nor a safe snapshot exists", () => {
    expect(
      buildSelectionBasisPresentation({
        projectId: "project-1",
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

  it.each(["DRAFT", "UNKNOWN", null])(
    "does not treat requirement status %s as customer-confirmed evidence",
    (status) => {
      const basis = buildSelectionBasisPresentation({
        projectId: "project-1",
        requirementId: "requirement-v2",
        rulesVersion: "1.0.0",
        result,
        requirement: {
          id: "requirement-v2",
          projectId: "project-1",
          conversationId: "conversation-1",
          installationScenario: "OLD_BUILDING_ADDITION",
          status: status as "DRAFT",
          version: 2,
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
          updatedAt: new Date("2026-12-14T00:00:00.000Z"),
        },
      });

      expect(basis.availability).toBe("UNAVAILABLE");
      expect(basis.confirmedInputs).toEqual([]);
    },
  );

  it("rejects project and version identity conflicts", () => {
    const wrongProject = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v2",
      rulesVersion: "1.0.0",
      result,
      requirement: {
        id: "requirement-v2",
        projectId: "project-2",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 2,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
      },
    });
    expect(wrongProject.availability).toBe("UNAVAILABLE");

    const versionConflict = buildSelectionBasisPresentation({
      projectId: "project-1",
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
          floorCount: 8,
          floorHeight: 3,
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
      },
      inputSnapshot: {
        requirementId: "requirement-v2",
        requirementVersion: 3,
        requirementStatus: "CUSTOMER_CONFIRMED",
        confirmedFields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          floorCount: 9,
          floorHeight: 3,
          missingFields: [],
          professionalReviewRequired: true,
        },
      },
    });
    expect(versionConflict.availability).toBe("UNAVAILABLE");
  });

  it("does not fall back to a snapshot when a bound requirement is malformed", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v2",
      rulesVersion: "1.0.0",
      result,
      requirement: {
        id: "requirement-v2",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "DRAFT",
        version: 2,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          floorCount: 8,
          floorHeight: 3,
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
      },
      inputSnapshot: {
        projectId: "project-1",
        requirementId: "requirement-v2",
        requirementVersion: 2,
        requirementStatus: "CUSTOMER_CONFIRMED",
        confirmedFields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          floorCount: 8,
          floorHeight: 3,
          missingFields: [],
          professionalReviewRequired: true,
        },
      },
    });

    expect(basis.availability).toBe("UNAVAILABLE");
    expect(basis.confirmedInputs).toEqual([]);
  });

  it("does not label a document-confirmed height as customer manual input", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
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
          buildingHeight: 24,
          budgetMax: 500_000,
          externalInstallationAllowed: false,
          buildingDescription: "合成建筑说明",
          fieldSources: {
            buildingHeight: "file:SENSITIVE_FILE_ID",
          },
          fieldProvenance: {
            buildingHeight: {
              kind: "DOCUMENT_CONFIRMED",
              fileId: "file-1",
              fileVersionId: "version-1",
              extractionId: "extraction-1",
              extractionFieldId: "field-1",
              pageNumber: 1,
              sourceText: "SENSITIVE_SOURCE_TEXT",
              sourceRef: "SENSITIVE_SOURCE_REF",
              positionData: { x: 1 },
              originalValue: 24,
              confirmedValue: 24,
              review: {
                id: "review-1",
                reviewSequence: 1,
                action: "CONFIRM",
                correctedValue: null,
                note: "SENSITIVE_REVIEW_NOTE",
                actorUserId: "SENSITIVE_REVIEWER_ID",
                reviewedAt: "2026-12-14T00:00:00.000Z",
              },
            },
          },
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
      },
    });

    expect(basis.heightBasis).toMatchObject({
      kind: "DOCUMENT_CONFIRMED",
      label: "文件确认",
      valueM: 24,
    });
    const serialized = JSON.stringify(basis);
    expect(serialized).not.toContain("SENSITIVE_");
  });

  it("fails closed when saved height and output-derived height conflict", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v2",
      rulesVersion: "1.0.0",
      result: {
        ...result,
        derivedTargets: {
          ...result.derivedTargets,
          estimatedBuildingHeightM: 30,
        },
      },
      requirement: {
        id: "requirement-v2",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 2,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          floorCount: 8,
          buildingHeight: 24,
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
      },
    });

    expect(basis.availability).toBe("UNAVAILABLE");
    expect(basis.confirmedInputs).toEqual([]);
  });

  it("localises drawing status and distinguishes non-rule external conditions", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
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
          budgetMax: 500_000,
          drawingStatus: "AVAILABLE_NOT_ANALYZED",
          externalInstallationAllowed: false,
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
      },
    });

    expect(basis.confirmedInputs).toContainEqual(
      expect.objectContaining({
        key: "drawingStatus",
        value: "有图纸，尚未解析",
      }),
    );
    expect(basis.confirmedInputs).toContainEqual(
      expect.objectContaining({
        key: "externalInstallationAllowed",
        value: "不允许",
        usedByRules: false,
        verificationNote: expect.stringContaining("现场"),
      }),
    );
  });

  it("rejects a legacy identity snapshot whose version differs from the bound requirement", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v4",
      rulesVersion: "1.0.0",
      result,
      inputSnapshot: {
        requirementId: "requirement-v4",
        requirementVersion: 999,
        products: [],
      },
      requirement: {
        id: "requirement-v4",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 4,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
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

    expect(basis.availability).toBe("UNAVAILABLE");
  });

  it("rejects a confirmed row whose required scenario fields are incomplete", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v4",
      rulesVersion: "1.0.0",
      result,
      requirement: {
        id: "requirement-v4",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 4,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
      },
    });

    expect(basis.availability).toBe("UNAVAILABLE");
    expect(basis.confirmedInputs).toEqual([]);
  });

  it("marks only fields actually read by the historical rules", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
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
          buildingType: "板楼",
          floorCount: 8,
          floorHeight: 3,
          buildingHeight: 24,
          budgetMin: 400_000,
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

    const byKey = new Map(
      basis.confirmedInputs.map((input) => [input.key, input]),
    );
    expect(byKey.get("buildingUse")?.usedByRules).toBe(false);
    expect(byKey.get("buildingType")?.usedByRules).toBe(false);
    expect(byKey.get("floorHeight")?.usedByRules).toBe(false);
    expect(byKey.get("floorHeight")?.verificationNote).toContain(
      "总高优先",
    );
    expect(byKey.get("buildingHeight")?.usedByRules).toBe(true);
    expect(byKey.get("budget")?.verificationNote).toContain(
      "预算上限",
    );
  });

  it("shows actual stops and sourced site measurements used only for preliminary conflict screening", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-stop-basis",
      rulesVersion: "1.0.0",
      result: {
        ...result,
        derivedTargets: {
          stopCount: 8,
          estimatedBuildingHeightM: 24,
        },
      },
      requirement: {
        id: "requirement-stop-basis",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 6,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          stopCount: 8,
          floorHeight: 3,
          budgetMax: 600_000,
          externalInstallationAllowed: false,
          shaftWidthMm: 1600,
          pitDepthMm: 1300,
          fieldProvenance: {
            shaftWidthMm: {
              kind: "MANUAL_ENTRY",
              value: 1600,
              requestId: "request-1",
              updatedById: "user-1",
              updatedAt: "2026-12-17T00:00:00.000Z",
            },
            pitDepthMm: {
              kind: "DOCUMENT_CONFIRMED",
              fileId: "file-1",
              fileVersionId: "version-1",
              extractionId: "extraction-1",
              extractionFieldId: "field-1",
              pageNumber: 1,
              sourceText: "SENSITIVE_SITE_SOURCE_TEXT",
              sourceRef: "SENSITIVE_SITE_SOURCE_REF",
              positionData: { x: 1 },
              originalValue: 1300,
              confirmedValue: 1300,
              review: {
                id: "review-1",
                reviewSequence: 1,
                action: "CONFIRM",
                correctedValue: null,
                note: "SENSITIVE_SITE_REVIEW_NOTE",
                actorUserId: "SENSITIVE_REVIEWER_ID",
                reviewedAt: "2026-12-17T00:00:00.000Z",
              },
            },
          },
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-17T00:00:00.000Z"),
      },
    });

    const byKey = new Map(
      basis.confirmedInputs.map((input) => [input.key, input]),
    );
    expect(byKey.get("stopCount")).toMatchObject({
      value: "8 站",
      usedByRules: true,
    });
    expect(byKey.get("shaftWidthMm")).toMatchObject({
      value: "1600 mm（客户表单填写）",
      usedByRules: true,
      verificationNote: expect.stringContaining("不构成工程适配结论"),
    });
    expect(byKey.get("pitDepthMm")).toMatchObject({
      value: "1300 mm（文件确认）",
      usedByRules: true,
    });
    expect(basis.derivedTargets.stopCount).toBe(8);
    expect(JSON.stringify(basis)).not.toContain("SENSITIVE_");
  });

  it("does not treat an unsourced dimension as preliminary conflict evidence", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-unsourced-dimension",
      rulesVersion: "1.0.0",
      result,
      requirement: {
        id: "requirement-unsourced-dimension",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 7,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          floorHeight: 3,
          budgetMax: 600_000,
          externalInstallationAllowed: false,
          overheadMm: 3500,
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-17T00:00:00.000Z"),
      },
    });

    const overhead = basis.confirmedInputs.find(
      (input) => input.key === "overheadMm",
    );
    expect(overhead).toMatchObject({
      value: "3500 mm（来源未标记）",
      usedByRules: false,
      verificationNote: expect.stringContaining("缺少来源标记"),
    });
  });

  it("shows a recorded wheelchair-access requirement as an explicit preliminary rule input", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-wheelchair",
      rulesVersion: "1.0.0",
      result: {
        ...result,
        derivedTargets: {
          stopCount: 8,
          estimatedBuildingHeightM: 24,
        },
      },
      requirement: {
        id: "requirement-wheelchair",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 8,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          stopCount: 8,
          floorHeight: 3,
          budgetMax: 600_000,
          externalInstallationAllowed: false,
          wheelchairAccessRequired: true,
          missingFields: [],
          professionalReviewRequired: true,
        },
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-17T00:00:00.000Z"),
      },
    });
    expect(
      basis.confirmedInputs.find(
        (input) => input.key === "wheelchairAccessRequired",
      ),
    ).toMatchObject({
      label: "轮椅通行需求",
      value: "需要",
      usedByRules: true,
      verificationNote: expect.stringContaining(
        "不替代无障碍专业适配复核",
      ),
    });
  });

  it("preserves a valid five-decimal persisted building height", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v5",
      rulesVersion: "1.0.0",
      result: {
        ...result,
        derivedTargets: {
          ...result.derivedTargets,
          estimatedBuildingHeightM: 24.12345,
        },
      },
      requirement: {
        id: "requirement-v5",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 5,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          buildingHeight: 24.12345,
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

    expect(basis.availability).toBe("AVAILABLE");
    expect(basis.heightBasis).toMatchObject({
      kind: "CUSTOMER_STATED",
      valueM: 24.12345,
    });
    expect(
      basis.confirmedInputs.find(
        (input) => input.key === "buildingHeight",
      )?.value,
    ).toBe("24.12345 m");
  });

  it.each([
    {
      name: "persisted rule output",
      result: {
        ...result,
        derivedTargets: {
          ...result.derivedTargets,
          estimatedBuildingHeightM: 24.12346,
        },
      },
      inputSnapshot: undefined,
    },
    {
      name: "persisted snapshot basis",
      result: {
        ...result,
        derivedTargets: {
          ...result.derivedTargets,
          estimatedBuildingHeightM: 24.12345,
        },
      },
      inputSnapshot: {
        projectId: "project-1",
        requirementId: "requirement-v5",
        requirementVersion: 5,
        requirementStatus: "CUSTOMER_CONFIRMED",
        confirmedFields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          buildingHeight: 24.12345,
          budgetMax: 500_000,
          externalInstallationAllowed: false,
          missingFields: [],
          professionalReviewRequired: true,
        },
        buildingHeightBasis: {
          source: "CUSTOMER_STATED",
          valueM: 24.12346,
        },
      },
    },
  ])(
    "fails closed when $name contains a real height contradiction",
    ({ result: contradictoryResult, inputSnapshot }) => {
      const basis = buildSelectionBasisPresentation({
        projectId: "project-1",
        requirementId: "requirement-v5",
        rulesVersion: "1.0.0",
        result: contradictoryResult,
        inputSnapshot,
        requirement: {
          id: "requirement-v5",
          projectId: "project-1",
          conversationId: "conversation-1",
          installationScenario: "OLD_BUILDING_ADDITION",
          status: "CUSTOMER_CONFIRMED",
          version: 5,
          fields: {
            installationScenario: "OLD_BUILDING_ADDITION",
            buildingUse: "住宅",
            floorCount: 8,
            buildingHeight: 24.12345,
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

      expect(basis.availability).toBe("UNAVAILABLE");
      expect(basis.derivedTargets).toEqual(
        contradictoryResult.derivedTargets,
      );
    },
  );

  it("keeps an identity-only snapshot compatible with a valid five-decimal bound requirement", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v5",
      rulesVersion: "1.0.0",
      result: {
        ...result,
        derivedTargets: {
          ...result.derivedTargets,
          estimatedBuildingHeightM: 24.12345,
        },
      },
      inputSnapshot: {
        requirementId: "requirement-v5",
        requirementVersion: 5,
        products: [],
      },
      requirement: {
        id: "requirement-v5",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 5,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          buildingHeight: 24.12345,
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

    expect(basis.availability).toBe("AVAILABLE");
    expect(basis.rulesVersion).toBe("1.0.0");
    expect(basis.heightBasis.valueM).toBe(24.12345);
  });

  it.each([
    {
      floorHeight: 3.12345,
      expectedLegacyHeight: 21.8642,
    },
    {
      floorHeight: 2.60065,
      expectedLegacyHeight: 18.2045,
    },
  ])(
    "accepts R3 write-path rounding for $floorHeight m floor height",
    ({ floorHeight, expectedLegacyHeight }) => {
    const exactHeight = 7 * floorHeight;
    const legacyHeight =
      r3LegacyRoundedMeasurement(exactHeight);
    const fields = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 7,
      floorHeight,
      budgetMax: 500_000,
      externalInstallationAllowed: false,
      missingFields: [],
      professionalReviewRequired: true,
    };
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-r3",
      rulesVersion: "1.0.0",
      result: {
        ...result,
        derivedTargets: {
          ...result.derivedTargets,
          estimatedBuildingHeightM: exactHeight,
        },
      },
      inputSnapshot: {
        projectId: "project-1",
        requirementId: "requirement-r3",
        requirementVersion: 3,
        requirementStatus: "CUSTOMER_CONFIRMED",
        confirmedFields: fields,
        buildingHeightBasis: {
          source: "DERIVED_FROM_FLOOR_COUNT_AND_FLOOR_HEIGHT",
          valueM: legacyHeight,
        },
      },
      requirement: {
        id: "requirement-r3",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 3,
        fields,
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
      },
    });

    expect(legacyHeight).toBe(expectedLegacyHeight);
    expect(basis.availability).toBe("AVAILABLE");
    expect(basis.heightBasis).toMatchObject({
      kind: "DERIVED",
      valueM: expectedLegacyHeight,
    });
    expect(basis.rulesVersion).toBe("1.0.0");
    expect(
      basis.derivedTargets.estimatedBuildingHeightM,
    ).toBe(exactHeight);
    },
  );

  it.each(["CUSTOMER_STATED", "DOCUMENT_CONFIRMED"] as const)(
    "does not apply R3 derived rounding compatibility to %s heights",
    (source) => {
    const fields = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 7,
      buildingHeight: 21.86415,
      budgetMax: 500_000,
      externalInstallationAllowed: false,
      fieldProvenance:
        source === "DOCUMENT_CONFIRMED"
          ? {
              buildingHeight: {
                kind: "DOCUMENT_CONFIRMED" as const,
                fileId: "file-1",
                fileVersionId: "version-1",
                extractionId: "extraction-1",
                extractionFieldId: "field-1",
                pageNumber: 1,
                sourceText: "DEMO_MOCK source",
                sourceRef: "DEMO_MOCK ref",
                positionData: { x: 1 },
                originalValue: 21.86415,
                confirmedValue: 21.86415,
                review: {
                  id: "review-1",
                  reviewSequence: 1,
                  action: "CONFIRM" as const,
                  correctedValue: null,
                  note: null,
                  actorUserId: "reviewer-1",
                  reviewedAt: "2026-12-14T00:00:00.000Z",
                },
              },
            }
          : undefined,
      missingFields: [],
      professionalReviewRequired: true,
    };
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-r3-stated",
      rulesVersion: "1.0.0",
      result: {
        ...result,
        derivedTargets: {
          ...result.derivedTargets,
          estimatedBuildingHeightM: 21.86415,
        },
      },
      inputSnapshot: {
        projectId: "project-1",
        requirementId: "requirement-r3-stated",
        requirementVersion: 4,
        requirementStatus: "CUSTOMER_CONFIRMED",
        confirmedFields: fields,
        buildingHeightBasis: {
          source,
          valueM: 21.8642,
        },
      },
      requirement: {
        id: "requirement-r3-stated",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 4,
        fields,
        missingFields: [],
        professionalReviewRequired: true,
        updatedAt: new Date("2026-12-14T00:00:00.000Z"),
      },
    });

    expect(basis.availability).toBe("UNAVAILABLE");
    },
  );

  it("rejects partial legacy snapshot fields that contradict the bound requirement", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v4",
      rulesVersion: "1.0.0",
      result,
      inputSnapshot: {
        requirementId: "requirement-v4",
        requirementVersion: 4,
        confirmedFields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          buildingHeight: 30,
          budgetMax: 500_000,
          externalInstallationAllowed: false,
          missingFields: [],
          professionalReviewRequired: true,
        },
      },
      requirement: {
        id: "requirement-v4",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 4,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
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

    expect(basis.availability).toBe("UNAVAILABLE");
  });

  it("rejects a partial legacy snapshot basis when confirmation status is missing", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v4",
      rulesVersion: "1.0.0",
      result,
      inputSnapshot: {
        requirementId: "requirement-v4",
        requirementVersion: 4,
        buildingHeightBasis: {
          source: "CUSTOMER_STATED",
          valueM: 30,
        },
      },
      requirement: {
        id: "requirement-v4",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 4,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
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

    expect(basis.availability).toBe("UNAVAILABLE");
  });

  it("rejects a confirmed partial snapshot without complete fields", () => {
    const basis = buildSelectionBasisPresentation({
      projectId: "project-1",
      requirementId: "requirement-v4",
      rulesVersion: "1.0.0",
      result,
      inputSnapshot: {
        requirementId: "requirement-v4",
        requirementVersion: 4,
        requirementStatus: "CUSTOMER_CONFIRMED",
        buildingHeightBasis: {
          source: "CUSTOMER_STATED",
          valueM: 24,
        },
      },
      requirement: {
        id: "requirement-v4",
        projectId: "project-1",
        conversationId: "conversation-1",
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 4,
        fields: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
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

    expect(basis.availability).toBe("UNAVAILABLE");
  });
});
