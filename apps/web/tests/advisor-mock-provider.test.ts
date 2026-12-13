import { describe, expect, it } from "vitest";

import { MockAIProvider } from "../src/modules/advisor/mock-provider";

describe("MockAIProvider", () => {
  it("extracts old-building requirements without inventing load or speed", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {},
      userMessage:
        "住宅旧楼加装，8层，层高约3米，预算40-50万，外装可以考虑，有图纸。",
    });

    expect(reply.provider).toBe("MOCK");
    expect(reply.requirementPatch).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3,
      budgetMin: 400_000,
      budgetMax: 500_000,
      externalInstallationAllowed: true,
      drawingStatus: "AVAILABLE_NOT_ANALYZED",
    });
    expect(reply.requirementPatch).not.toHaveProperty("capacityKg");
    expect(reply.requirementPatch).not.toHaveProperty("speedMps");
    expect(reply.requiresProfessionalReview).toBe(true);
  });

  it("asks for missing fields deterministically", async () => {
    const first = await new MockAIProvider().reply({
      installationScenario: "NEW_BUILDING_INSTALLATION",
      currentRequirement: {},
      userMessage: "我想了解新楼安装。",
    });
    const second = await new MockAIProvider().reply({
      installationScenario: "NEW_BUILDING_INSTALLATION",
      currentRequirement: {},
      userMessage: "我想了解新楼安装。",
    });

    expect(first).toEqual(second);
    expect(first.missingFields).toContain("floorCount");
    expect(first.answerText).toContain("Mock AI");
  });

  it("recognises an explicit external-installation refusal", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {},
      userMessage: "外装不允许。",
    });

    expect(reply.requirementPatch.externalInstallationAllowed).toBe(false);
    expect(reply.missingFields).not.toContain(
      "externalInstallationAllowed",
    );
  });

  it("updates follow-up questions while preserving prior answers", async () => {
    const provider = new MockAIProvider();
    const first = await provider.reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {},
      userMessage: "住宅，建筑总高24米。",
    });

    expect(first.requirementPatch).toMatchObject({
      buildingUse: "住宅",
      buildingHeight: 24,
    });
    expect(first.missingFields).not.toContain(
      "buildingHeightOrFloorHeight",
    );
    expect(first.missingFields[0]).toBe("floorCount");

    const currentRequirement = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      ...first.requirementPatch,
    };
    const second = await provider.reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement,
      userMessage: "共8层，预算40-50万，外装不允许。",
    });
    const merged = {
      ...currentRequirement,
      ...second.requirementPatch,
    };

    expect(merged).toMatchObject({
      buildingUse: "住宅",
      buildingHeight: 24,
      floorCount: 8,
      budgetMax: 500_000,
      externalInstallationAllowed: false,
    });
    expect(second.missingFields).toEqual([]);
  });
});
