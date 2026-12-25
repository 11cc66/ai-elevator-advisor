import { describe, expect, it } from "vitest";

import {
  MockAIProvider,
  type MockAdvisorInput,
} from "../src/modules/advisor/mock-provider";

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

  it("records an en-dash budget range and does not repeat the budget question", async () => {
    const provider = new MockAIProvider();
    const first = await provider.reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {},
      userMessage: "住宅旧楼加装，预算 35–36 万。",
    });

    expect(first.requirementPatch).toMatchObject({
      buildingUse: "住宅",
      budgetMin: 350_000,
      budgetMax: 360_000,
    });
    expect(first.missingFields).toEqual([
      "floorCount",
      "buildingHeightOrFloorHeight",
      "externalInstallationAllowed",
    ]);
    expect(first.answerText).toContain("预算 35–36 万元");
    expect(first.answerText).toContain("建筑大约有多少层");
    expect(first.answerText).not.toContain(
      "客户期望的设备与安装总预算范围",
    );

    const second = await provider.reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        ...first.requirementPatch,
      },
      userMessage: "8层，层高约3米，外装不允许。",
    });

    expect(second.requirementPatch).toMatchObject({
      floorCount: 8,
      floorHeight: 3,
      externalInstallationAllowed: false,
    });
    expect(second.missingFields).toEqual([]);
    expect(second.answerText).toContain("建筑共 8 层");
    expect(second.answerText).toContain("预算 35–36 万元");
    expect(second.answerText).toContain("现场勘察");
    expect(second.answerText).not.toContain("总预算范围");
  });

  it("records actual stops separately from floor count without asking the customer to choose load or speed", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {},
      userMessage:
        "住宅旧楼加装，8层，实际停靠8站，层高3米，预算60万，外装不允许，需要轮椅通行。",
    });

    expect(reply.requirementPatch).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      stopCount: 8,
      floorHeight: 3,
      budgetMax: 600_000,
      externalInstallationAllowed: false,
      wheelchairAccessRequired: true,
    });
    expect(reply.requirementPatch).not.toHaveProperty("capacityKg");
    expect(reply.requirementPatch).not.toHaveProperty("speedMps");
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

  it.each([
    {
      message: "外装不允许",
      expectedExternal: false,
    },
    {
      message: "不允许外装",
      expectedExternal: false,
    },
    {
      message: "外装可以，预算不能超50万",
      expectedExternal: true,
      expectedBudgetMax: 500_000,
    },
    {
      message: "预算不能超过50万，外装允许",
      expectedExternal: true,
      expectedBudgetMax: 500_000,
    },
    {
      message: "不能外装，图纸还不确定",
      expectedExternal: false,
      expectedDrawingUnspecified: true,
    },
    {
      message: "图纸没有，外装可以",
      expectedExternal: true,
      expectedDrawingStatus: "NONE",
    },
  ])(
    "associates clause semantics for $message",
    async ({
      message,
      expectedExternal,
      expectedBudgetMax,
      expectedDrawingStatus,
      expectedDrawingUnspecified,
    }) => {
      const reply = await new MockAIProvider().reply({
        installationScenario: "OLD_BUILDING_ADDITION",
        currentRequirement: {},
        userMessage: message,
      });

      expect(
        reply.requirementPatch.externalInstallationAllowed,
      ).toBe(expectedExternal);
      if (expectedBudgetMax !== undefined) {
        expect(reply.requirementPatch.budgetMax).toBe(
          expectedBudgetMax,
        );
      }
      if (expectedDrawingStatus !== undefined) {
        expect(reply.requirementPatch.drawingStatus).toBe(
          expectedDrawingStatus,
        );
      }
      if (expectedDrawingUnspecified) {
        expect(reply.requirementPatch.drawingStatus).toBeUndefined();
      }
    },
  );

  it.each([
    "外装是否允许还不确定",
    "外装条件待确认",
    "图纸有没有还不确定",
  ])("does not guess from an uncertain statement: %s", async (message) => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {},
      userMessage: message,
    });

    expect(reply.requirementPatch).not.toHaveProperty(
      "externalInstallationAllowed",
    );
    expect(reply.requirementPatch).not.toHaveProperty("drawingStatus");
  });

  it.each([
    ["暂时没有图纸", "NONE"],
    ["有图纸但尚未解析", "AVAILABLE_NOT_ANALYZED"],
  ] as const)("maps explicit drawing state: %s", async (message, status) => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "NEW_BUILDING_INSTALLATION",
      currentRequirement: {},
      userMessage: message,
    });

    expect(reply.requirementPatch.drawingStatus).toBe(status);
  });

  it("clears an explicit prior answer when the customer retracts it", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: true,
        missingFields: [],
        professionalReviewRequired: true,
      },
      userMessage: "外装条件改回待确认。",
    });

    expect(reply).toMatchObject({
      requirementClears: ["externalInstallationAllowed"],
    });
    expect(reply.missingFields).toContain(
      "externalInstallationAllowed",
    );
  });

  it("requires clarification for conflicting field statements", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {},
      userMessage: "外装可以，但外装不允许。",
    });

    expect(reply).toMatchObject({
      clarificationFields: ["externalInstallationAllowed"],
      requirementClears: ["externalInstallationAllowed"],
    });
    expect(reply.missingFields).toContain(
      "externalInstallationAllowed",
    );
    const sameClause = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {},
      userMessage: "外装可以但不允许外装。",
    });
    expect(sameClause).toMatchObject({
      clarificationFields: ["externalInstallationAllowed"],
      requirementClears: ["externalInstallationAllowed"],
    });
  });

  it("uses the sole missing field as context for a short answer", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        buildingUse: "住宅",
        floorCount: 8,
        floorHeight: 3,
        budgetMax: 500_000,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
      userMessage: "不允许",
    });

    expect(reply.requirementPatch.externalInstallationAllowed).toBe(false);
  });

  it("does not attach an isolated answer when context is ambiguous", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        missingFields: [
          "buildingUse",
          "externalInstallationAllowed",
        ],
        professionalReviewRequired: true,
      },
      userMessage: "可以",
    });

    expect(reply.requirementPatch.externalInstallationAllowed).toBeUndefined();
    expect(reply.requirementPatch.drawingStatus).toBeUndefined();
  });

  it.each([
    ["预算不能超过50万", 500_000],
    ["预算可以按45万", 450_000],
  ] as const)(
    "does not attach a subject-bearing budget answer to pending external context: %s",
    async (message, budgetMax) => {
      const reply = await new MockAIProvider().reply({
        installationScenario: "OLD_BUILDING_ADDITION",
        currentRequirement: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          floorHeight: 3,
          missingFields: ["externalInstallationAllowed"],
          professionalReviewRequired: true,
        },
        userMessage: message,
      });

      expect(reply.requirementPatch.budgetMax).toBe(budgetMax);
      expect(
        reply.requirementPatch.externalInstallationAllowed,
      ).toBeUndefined();
      expect(reply.missingFields).toContain(
        "externalInstallationAllowed",
      );
    },
  );

  it("separates external and budget fields joined by a conjunction", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {},
      userMessage: "外装可以但预算不能超过50万。",
    });

    expect(reply.requirementPatch).toMatchObject({
      externalInstallationAllowed: true,
      budgetMax: 500_000,
    });
    expect(reply.clarificationFields).toEqual([]);
  });

  it("treats 外装预算 as a budget statement rather than an external answer", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        buildingUse: "住宅",
        floorCount: 8,
        floorHeight: 3,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
      userMessage: "外装预算不能超过50万。",
    });

    expect(reply.requirementPatch.budgetMax).toBe(500_000);
    expect(
      reply.requirementPatch.externalInstallationAllowed,
    ).toBeUndefined();
    expect(reply.missingFields).toContain(
      "externalInstallationAllowed",
    );
  });

  it.each(["外装可以吗？", "可以？"])(
    "does not treat a question as a declarative external answer: %s",
    async (message) => {
      const reply = await new MockAIProvider().reply({
        installationScenario: "OLD_BUILDING_ADDITION",
        currentRequirement: {
          installationScenario: "OLD_BUILDING_ADDITION",
          missingFields: ["externalInstallationAllowed"],
          professionalReviewRequired: true,
        },
        userMessage: message,
      });

      expect(
        reply.requirementPatch.externalInstallationAllowed,
      ).toBeUndefined();
      expect(reply.answerText).toContain("无法可靠判断");
    },
  );

  it.each([
    ["有", "AVAILABLE_NOT_ANALYZED"],
    ["没有", "NONE"],
  ] as const)(
    "uses unique drawing context for short answer %s",
    async (message, status) => {
      const reply = await new MockAIProvider().reply({
        installationScenario: "NEW_BUILDING_INSTALLATION",
        currentRequirement: {
          installationScenario: "NEW_BUILDING_INSTALLATION",
          missingFields: ["drawingStatus"],
          professionalReviewRequired: true,
        },
        userMessage: message,
      });

      expect(reply.requirementPatch.drawingStatus).toBe(status);
    },
  );

  it("does not write an external answer from the question before a budget statement", async () => {
    const externalQuestion = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        missingFields: ["externalInstallationAllowed", "budgetMax"],
        professionalReviewRequired: true,
      },
      userMessage: "外装可以？预算50万。",
    });
    expect(externalQuestion.requirementPatch.budgetMax).toBe(500_000);
    expect(
      externalQuestion.requirementPatch.externalInstallationAllowed,
    ).toBeUndefined();
  });

  it("does not write a budget from the question before an external statement", async () => {
    const budgetQuestion = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        missingFields: ["externalInstallationAllowed", "budgetMax"],
        professionalReviewRequired: true,
      },
      userMessage: "预算可以控制在50万？外装不允许。",
    });
    expect(
      budgetQuestion.requirementPatch.externalInstallationAllowed,
    ).toBe(false);
    expect(budgetQuestion.requirementPatch.budgetMax).toBeUndefined();
  });

  it("does not write drawing status from the question before a building-use statement", async () => {
    const drawingQuestion = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        missingFields: ["drawingStatus", "buildingUse"],
        professionalReviewRequired: true,
      },
      userMessage: "有图纸？办公楼。",
    });
    expect(drawingQuestion.requirementPatch.buildingUse).toBe("办公");
    expect(drawingQuestion.requirementPatch.drawingStatus).toBeUndefined();
  });

  const questionCases: Array<{
    message: string;
    field:
      | "externalInstallationAllowed"
      | "budgetMax"
      | "drawingStatus";
    currentRequirement: MockAdvisorInput["currentRequirement"];
  }> = [
    {
      message: "外装可以吗",
      field: "externalInstallationAllowed",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "预算能控制在50万吗",
      field: "budgetMax",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        budgetMax: 600_000,
        missingFields: ["budgetMax"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "有图纸吗",
      field: "drawingStatus",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "NONE",
        missingFields: ["drawingStatus"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "外装可以，还是只能内装？",
      field: "externalInstallationAllowed",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "外装可以，还是只能内装呢",
      field: "externalInstallationAllowed",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "外装可以呢",
      field: "externalInstallationAllowed",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "有图纸么",
      field: "drawingStatus",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "NONE",
        missingFields: ["drawingStatus"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "外装能不能做",
      field: "externalInstallationAllowed",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "外装能不能做？",
      field: "externalInstallationAllowed",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "预算能不能控制在50万",
      field: "budgetMax",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        budgetMax: 600_000,
        missingFields: ["budgetMax"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "预算能不能控制在50万？",
      field: "budgetMax",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        budgetMax: 600_000,
        missingFields: ["budgetMax"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "有没有图纸",
      field: "drawingStatus",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: ["drawingStatus"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "有没有图纸？",
      field: "drawingStatus",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: ["drawingStatus"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "外装是否能做",
      field: "externalInstallationAllowed",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "图纸能否提供",
      field: "drawingStatus",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: ["drawingStatus"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "外装可不可以做",
      field: "externalInstallationAllowed",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "外装可不可以做？",
      field: "externalInstallationAllowed",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "图纸可否提供",
      field: "drawingStatus",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: ["drawingStatus"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "图纸可否提供？",
      field: "drawingStatus",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: ["drawingStatus"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "预算可不可以控制在50万",
      field: "budgetMax",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        budgetMax: 600_000,
        missingFields: ["budgetMax"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "预算可不可以控制在50万？",
      field: "budgetMax",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        budgetMax: 600_000,
        missingFields: ["budgetMax"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "预算是否能控制在50万还不确定",
      field: "budgetMax",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        budgetMax: 600_000,
        missingFields: ["budgetMax"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "预算是否能控制在50万还不确定？",
      field: "budgetMax",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        budgetMax: 600_000,
        missingFields: ["budgetMax"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "外装是否允许还不确定",
      field: "externalInstallationAllowed",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
    },
    {
      message: "图纸有没有还不确定",
      field: "drawingStatus",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: ["drawingStatus"],
        professionalReviewRequired: true,
      },
    },
  ];
  it.each(questionCases)(
    "keeps existing $field when the message is a question: $message",
    async ({ message, field, currentRequirement }) => {
      const reply = await new MockAIProvider().reply({
        installationScenario: "OLD_BUILDING_ADDITION",
        currentRequirement,
        userMessage: message,
      });

      expect(reply.requirementPatch[field]).toBeUndefined();
      expect(reply.requirementClears).not.toContain(field);
      expect(reply.clarificationFields).toContain(field);
      expect(reply.answerText).toContain("无法可靠判断");
    },
  );

  it.each([
    "如果外装允许，预算50万。",
    "外装可以的话，预算50万。",
    "如果预算50万，外装可以。",
  ])(
    "does not turn a conditional external assumption into permission: %s",
    async (message) => {
      const reply = await new MockAIProvider().reply({
        installationScenario: "OLD_BUILDING_ADDITION",
        currentRequirement: {
          installationScenario: "OLD_BUILDING_ADDITION",
          missingFields: ["externalInstallationAllowed", "budgetMax"],
          professionalReviewRequired: true,
        },
        userMessage: message,
      });

      expect(
        reply.requirementPatch.externalInstallationAllowed,
      ).toBeUndefined();
    },
  );

  it("does not treat a conditional budget as a conflicting saved budget", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        budgetMax: 600_000,
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
      userMessage: "如果预算50万，外装可以。预算上限是55万。",
    });

    expect(reply.requirementPatch.budgetMax).toBe(550_000);
    expect(reply.requirementClears).not.toContain("budgetMax");
    expect(
      reply.requirementPatch.externalInstallationAllowed,
    ).toBeUndefined();
    expect(reply.requirementClears).not.toContain(
      "externalInstallationAllowed",
    );
  });

  it("keeps a mixed statement while clarifying only the related question", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        missingFields: ["externalInstallationAllowed"],
        professionalReviewRequired: true,
      },
      userMessage: "住宅，8层，预算50万，外装可以吗？",
    });

    expect(reply.requirementPatch).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      budgetMax: 500_000,
    });
    expect(
      reply.requirementPatch.externalInstallationAllowed,
    ).toBeUndefined();
    expect(reply.clarificationFields).toEqual([
      "externalInstallationAllowed",
    ]);
    expect(reply.missingFields).toContain(
      "externalInstallationAllowed",
    );
  });

  it("keeps a complete requirement complete when the question clarifies an existing budget", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        buildingUse: "住宅",
        floorCount: 8,
        floorHeight: 3,
        budgetMax: 600_000,
        externalInstallationAllowed: false,
        missingFields: [],
        professionalReviewRequired: true,
      },
      userMessage: "预算能控制在50万吗？",
    });

    expect(reply.requirementPatch.budgetMax).toBeUndefined();
    expect(reply.requirementClears).not.toContain("budgetMax");
    expect(reply.missingFields).not.toContain("budgetMax");
    expect(reply.clarificationFields).toContain("budgetMax");
  });

  it("saves a preceding budget statement while clarifying the following question", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        buildingUse: "住宅",
        floorCount: 8,
        floorHeight: 3,
        budgetMax: 600_000,
        externalInstallationAllowed: false,
        missingFields: [],
        professionalReviewRequired: true,
      },
      userMessage: "预算50万。50万这个预算够吗？",
    });

    expect(reply.requirementPatch.budgetMax).toBe(500_000);
    expect(reply.missingFields).not.toContain("budgetMax");
    expect(reply.clarificationFields).toContain("budgetMax");
  });

  it.each([
    {
      message: "外装可以做",
      expected: {
        externalInstallationAllowed: true,
      },
    },
    {
      message: "预算上限50万",
      expected: {
        budgetMax: 500_000,
      },
    },
    {
      message: "已有图纸",
      expected: {
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
      },
    },
  ] as const)(
    "still records an explicit statement: $message",
    async ({ message, expected }) => {
      const reply = await new MockAIProvider().reply({
        installationScenario: "OLD_BUILDING_ADDITION",
        currentRequirement: {
          installationScenario: "OLD_BUILDING_ADDITION",
          missingFields: [
            "externalInstallationAllowed",
            "budgetMax",
            "drawingStatus",
          ],
          professionalReviewRequired: true,
        },
        userMessage: message,
      });

      expect(reply.requirementPatch).toMatchObject(expected);
    },
  );

  it("still clears an explicit withdrawal without a question marker", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        externalInstallationAllowed: false,
        missingFields: [],
        professionalReviewRequired: true,
      },
      userMessage: "外装不确定了",
    });

    expect(
      reply.requirementPatch.externalInstallationAllowed,
    ).toBeUndefined();
    expect(reply.requirementClears).toContain(
      "externalInstallationAllowed",
    );
  });

  it.each<
    {
      message: string;
      field: "budgetMax" | "drawingStatus";
      currentRequirement: MockAdvisorInput["currentRequirement"];
    }
  >([
    {
      message: "预算不确定了",
      field: "budgetMax",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        budgetMax: 600_000,
        missingFields: [],
        professionalReviewRequired: true,
      },
    },
    {
      message: "图纸不确定了",
      field: "drawingStatus",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: [],
        professionalReviewRequired: true,
      },
    },
  ])(
    "clears a field only for an explicit withdrawal: $message",
    async ({ message, field, currentRequirement }) => {
      const reply = await new MockAIProvider().reply({
        installationScenario: "OLD_BUILDING_ADDITION",
        currentRequirement,
        userMessage: message,
      });

      expect(reply.requirementPatch[field]).toBeUndefined();
      expect(reply.requirementClears).toContain(field);
    },
  );

  it.each([
    {
      message: "不撤回预算",
      expectedClears: [],
      expectedBudgetMaxPatch: undefined,
      expectedMissing: [],
    },
    {
      message: "撤回预算下限",
      expectedClears: ["budgetMin"],
      expectedBudgetMaxPatch: undefined,
      expectedMissing: [],
    },
    {
      message: "撤回预算上限",
      expectedClears: ["budgetMax"],
      expectedBudgetMaxPatch: undefined,
      expectedMissing: ["budgetMax"],
    },
    {
      message: "撤回预算下限。预算上限55万。",
      expectedClears: ["budgetMin"],
      expectedBudgetMaxPatch: 550_000,
      expectedMissing: [],
    },
    {
      message: "只撤回预算下限并保留预算上限",
      expectedClears: ["budgetMin"],
      expectedBudgetMaxPatch: undefined,
      expectedMissing: [],
    },
    {
      message: "只撤回预算上限并保留预算下限",
      expectedClears: ["budgetMax"],
      expectedBudgetMaxPatch: undefined,
      expectedMissing: ["budgetMax"],
    },
    {
      message: "只撤回预算下限不撤回预算上限",
      expectedClears: ["budgetMin"],
      expectedBudgetMaxPatch: undefined,
      expectedMissing: [],
    },
    {
      message: "不撤回预算上限（50万只是备选）",
      expectedClears: [],
      expectedBudgetMaxPatch: undefined,
      expectedMissing: [],
    },
    {
      message: "保留下限，上限改为50万",
      expectedClears: [],
      expectedBudgetMaxPatch: 500_000,
      expectedMissing: [],
    },
  ])(
    "binds budget withdrawal to the affected field: $message",
    async ({
      message,
      expectedClears,
      expectedBudgetMaxPatch,
      expectedMissing,
    }) => {
      const reply = await new MockAIProvider().reply({
        installationScenario: "OLD_BUILDING_ADDITION",
        currentRequirement: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          floorHeight: 3,
          budgetMin: 400_000,
          budgetMax: 600_000,
          externalInstallationAllowed: false,
          missingFields: [],
          professionalReviewRequired: true,
        },
        userMessage: message,
      });

      expect(reply.requirementClears).toEqual(expectedClears);
      expect(reply.requirementPatch.budgetMin).toBeUndefined();
      expect(reply.requirementPatch.budgetMax).toBe(
        expectedBudgetMaxPatch,
      );
      expect(reply.missingFields).toEqual(expectedMissing);
      expect(reply.clarificationFields).toEqual([]);
    },
  );

  it.each([
    "撤回预算上限还是保留预算上限",
    "预算上限大概50万",
    "撤回预算上限50万",
    "保留预算上限，预算上限改为50万",
    "预算上限改为50万，保留预算上限",
  ])(
    "keeps prior budget values and clarifies ambiguous instructions: %s",
    async (message) => {
      const reply = await new MockAIProvider().reply({
        installationScenario: "OLD_BUILDING_ADDITION",
        currentRequirement: {
          installationScenario: "OLD_BUILDING_ADDITION",
          buildingUse: "住宅",
          floorCount: 8,
          floorHeight: 3,
          budgetMin: 400_000,
          budgetMax: 600_000,
          externalInstallationAllowed: false,
          missingFields: [],
          professionalReviewRequired: true,
        },
        userMessage: message,
      });

      expect(reply.requirementClears).not.toContain("budgetMax");
      expect(reply.requirementPatch.budgetMax).toBeUndefined();
      expect(reply.missingFields).toEqual([]);
      expect(reply.clarificationFields).toContain("budgetMax");
    },
  );

  it("records independent facts while clarifying an unpunctuated question", async () => {
    const reply = await new MockAIProvider().reply({
      installationScenario: "OLD_BUILDING_ADDITION",
      currentRequirement: {
        installationScenario: "OLD_BUILDING_ADDITION",
        buildingUse: "住宅",
        floorCount: 8,
        floorHeight: 3,
        budgetMax: 600_000,
        externalInstallationAllowed: false,
        drawingStatus: "AVAILABLE_NOT_ANALYZED",
        missingFields: [],
        professionalReviewRequired: true,
      },
      userMessage: "有没有图纸，住宅，8层，预算50万。",
    });

    expect(reply.requirementPatch).toMatchObject({
      buildingUse: "住宅",
      floorCount: 8,
      budgetMax: 500_000,
    });
    expect(reply.requirementPatch.drawingStatus).toBeUndefined();
    expect(reply.requirementClears).not.toContain("drawingStatus");
    expect(reply.clarificationFields).toContain("drawingStatus");
    expect(reply.missingFields).toEqual([]);
  });
});
