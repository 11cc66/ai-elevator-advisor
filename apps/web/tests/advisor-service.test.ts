import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const mocks = vi.hoisted(() => ({
  appendMessage: vi.fn(),
  conversationBelongsToProject: vi.fn(),
  createConversation: vi.fn(),
  createRequirementVersion: vi.fn(),
  finishAdvisorRequirementTurn: vi.fn(),
  getLatestRequirement: vi.fn(),
  listConversations: vi.fn(),
  listMessages: vi.fn(),
}));

vi.mock("../src/modules/mvp/store", () => mocks);

import {
  sendAdvisorMessage,
  startAdvisorConversation,
} from "../src/modules/advisor/service";
import { MockAIProvider } from "../src/modules/advisor/mock-provider";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("startAdvisorConversation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getLatestRequirement.mockResolvedValue(null);
    mocks.createConversation.mockResolvedValue({
      id: "conversation-1",
    });
    mocks.createRequirementVersion.mockImplementation(
      async (input: unknown) => input,
    );
    mocks.appendMessage.mockImplementation(
      async (input: unknown) => input,
    );
  });

  it.each([
    {
      scenario: "OLD_BUILDING_ADDITION" as const,
      specificField: null,
    },
    {
      scenario: "EXISTING_ELEVATOR_RENOVATION" as const,
      specificField: "existingElevatorDescription",
    },
    {
      scenario: "NEW_BUILDING_INSTALLATION" as const,
      specificField: "drawingStatus",
    },
  ])(
    "uses the shared missing-field rules for $scenario",
    async ({ scenario, specificField }) => {
      await startAdvisorConversation({
        projectId: "project-1",
        userId: "customer-1",
        installationScenario: scenario,
      });

      const creation = mocks.createRequirementVersion.mock.calls[0]?.[0] as {
        fields: { missingFields: string[] };
        missingFields: string[];
      };
      expect(creation.fields.missingFields).toEqual([
        "buildingUse",
        "floorCount",
        "buildingHeightOrFloorHeight",
        "budgetMax",
        "externalInstallationAllowed",
        ...(specificField ? [specificField] : []),
      ]);
      expect(creation.missingFields).toEqual(
        creation.fields.missingFields,
      );
      expect(mocks.appendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "MOCK",
          content: expect.stringMatching(/这栋建筑主要用于住宅[^？]+？$/),
        }),
      );
      const welcome = mocks.appendMessage.mock.calls[0]?.[0].content;
      expect(welcome.match(/？/g)).toHaveLength(1);
    },
  );
});

describe("sendAdvisorMessage version barrier", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.conversationBelongsToProject.mockResolvedValue(true);
    mocks.finishAdvisorRequirementTurn.mockRejectedValue(
      Object.assign(new Error("REQUIREMENT_VERSION_CONFLICT"), {
        code: "REQUIREMENT_VERSION_CONFLICT",
      }),
    );
  });

  it("rejects an interleaved stale turn without persisting duplicate messages", async () => {
    let releaseBarrier: (() => void) | undefined;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    let markEntered: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const current = {
      id: "requirement-v4",
      projectId: "project-1",
      conversationId: "conversation-1",
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      status: "CUSTOMER_CONFIRMED" as const,
      version: 4,
      fields: {
        installationScenario: "OLD_BUILDING_ADDITION" as const,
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
    };
    mocks.getLatestRequirement.mockResolvedValue(current);
    vi.spyOn(MockAIProvider.prototype, "reply").mockImplementation(
      async () => {
        markEntered?.();
        await barrier;
        return {
          answerText: "已记录。",
          requirementPatch: {
            installationScenario: "OLD_BUILDING_ADDITION",
            floorCount: 9,
          },
          requirementClears: [],
          clarificationFields: [],
          missingFields: [],
          nextQuestions: [],
          provider: "MOCK",
          requiresProfessionalReview: true,
        };
      },
    );

    const pending = sendAdvisorMessage({
      projectId: "project-1",
      conversationId: "conversation-1",
      userId: "customer-1",
      content: "共9层。",
    });
    await entered;

    mocks.getLatestRequirement.mockResolvedValue({
      ...current,
      id: "requirement-v5",
      version: 5,
      fields: {
        ...current.fields,
        buildingHeight: undefined,
      },
    });
    releaseBarrier?.();

    await expect(pending).rejects.toMatchObject({
      code: "REQUIREMENT_VERSION_CONFLICT",
    });
    expect(mocks.finishAdvisorRequirementTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRequirementId: "requirement-v4",
        expectedRequirementVersion: 4,
        userMessage: expect.objectContaining({
          content: "共9层。",
        }),
      }),
    );
    expect(mocks.appendMessage).not.toHaveBeenCalled();
    expect(mocks.finishAdvisorRequirementTurn).toHaveBeenCalledTimes(1);
  });

  it("uses the installation scenario from the same requirement record as its fields and version", async () => {
    const current = {
      id: "requirement-v6",
      projectId: "project-1",
      conversationId: "conversation-1",
      installationScenario: "NEW_BUILDING_INSTALLATION" as const,
      status: "DRAFT" as const,
      version: 6,
      fields: {
        installationScenario: "NEW_BUILDING_INSTALLATION" as const,
        buildingUse: "办公",
        missingFields: ["drawingStatus"],
        professionalReviewRequired: true,
      },
      missingFields: ["drawingStatus"],
      professionalReviewRequired: true,
      updatedAt: new Date("2026-12-14T00:00:00.000Z"),
    };
    mocks.getLatestRequirement.mockResolvedValue(current);
    mocks.finishAdvisorRequirementTurn.mockResolvedValue({
      assistantMessage: { id: "assistant-1" },
      requirement: current,
    });
    const replySpy = vi
      .spyOn(MockAIProvider.prototype, "reply")
      .mockResolvedValue({
        answerText: "已记录。",
        requirementPatch: {
          installationScenario: "NEW_BUILDING_INSTALLATION",
        },
        requirementClears: [],
        clarificationFields: [],
        missingFields: ["drawingStatus"],
        nextQuestions: [],
        provider: "MOCK",
        requiresProfessionalReview: true,
      });

    await sendAdvisorMessage({
      projectId: "project-1",
      conversationId: "conversation-1",
      userId: "customer-1",
      content: "补充一条无关说明。",
    });

    expect(replySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        installationScenario: "NEW_BUILDING_INSTALLATION",
        currentRequirement: current.fields,
      }),
    );
    expect(mocks.finishAdvisorRequirementTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRequirementId: "requirement-v6",
        expectedRequirementVersion: 6,
        installationScenario: "NEW_BUILDING_INSTALLATION",
      }),
    );
  });
});

describe("sendAdvisorMessage provider source", () => {
  const current = {
    id: "requirement-v7",
    projectId: "project-1",
    conversationId: "conversation-1",
    installationScenario: "OLD_BUILDING_ADDITION" as const,
    status: "DRAFT" as const,
    version: 7,
    fields: {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      missingFields: [
        "buildingUse",
        "floorCount",
        "buildingHeightOrFloorHeight",
        "budgetMax",
        "externalInstallationAllowed",
      ],
      professionalReviewRequired: true,
    },
    missingFields: [
      "buildingUse",
      "floorCount",
      "buildingHeightOrFloorHeight",
      "budgetMax",
      "externalInstallationAllowed",
    ],
    professionalReviewRequired: true,
    updatedAt: new Date("2026-12-24T00:00:00.000Z"),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.conversationBelongsToProject.mockResolvedValue(true);
    mocks.getLatestRequirement.mockResolvedValue(current);
    mocks.finishAdvisorRequirementTurn.mockResolvedValue({
      assistantMessage: { id: "assistant-1" },
      requirement: current,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function lastAssistantMessage() {
    const call = mocks.finishAdvisorRequirementTurn.mock.calls.at(-1)?.[0] as
      | {
          assistantMessage: {
            provider: "MOCK" | "REAL_PROVIDER";
            structuredPayload: { providerSource?: string };
          };
        }
      | undefined;
    expect(call).toBeDefined();
    return call!.assistantMessage;
  }

  it("labels the deterministic path as MOCK and never calls fetch when disabled", async () => {
    const previousKey = process.env.DEEPSEEK_PREVIEW_API_KEY;
    delete process.env.DEEPSEEK_PREVIEW_API_KEY;
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      await sendAdvisorMessage({
        projectId: "project-1",
        conversationId: "conversation-1",
        userId: "customer-1",
        content: "住宅旧楼加装，预算 35–36 万。",
      });
      const message = lastAssistantMessage();
      expect(message.provider).toBe("MOCK");
      expect(message.structuredPayload.providerSource).toBe("MOCK");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      if (previousKey !== undefined) {
        process.env.DEEPSEEK_PREVIEW_API_KEY = previousKey;
      }
    }
  });

  it("labels a failed gated DeepSeek call as MOCK_FALLBACK", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("DEEPSEEK_PREVIEW_API_KEY", "test-key");
    vi.stubEnv("DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("busy", { status: 429 })),
    );
    await sendAdvisorMessage({
      projectId: "project-1",
      conversationId: "conversation-1",
      userId: "customer-1",
      content: "住宅旧楼加装，预算 35–36 万。",
    });
    const message = lastAssistantMessage();
    expect(message.provider).toBe("MOCK");
    expect(message.structuredPayload.providerSource).toBe(
      "MOCK_FALLBACK",
    );
  });
});

describe("guided advisor choices", () => {
  const input = {
    projectId: "project-1",
    conversationId: "conversation-1",
    userId: "customer-1",
    content: "ignored client label",
    expectedRequirementVersion: 4,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.conversationBelongsToProject.mockResolvedValue(true);
    mocks.getLatestRequirement.mockResolvedValue({
      id: "requirement-v4",
      version: 4,
      status: "DRAFT",
      installationScenario: "OLD_BUILDING_ADDITION",
      fields: { floorCount: 8, budgetMin: 350_000, budgetMax: 360_000 },
    });
    mocks.finishAdvisorRequirementTurn.mockImplementation(async (turn) => turn);
  });

  it("saves an actual customer choice without model parsing and leaves all other answers intact", async () => {
    const provider = vi.spyOn(MockAIProvider.prototype, "reply");
    await sendAdvisorMessage({ ...input, guidedChoiceId: "use-0" });
    expect(provider).not.toHaveBeenCalled();
    expect(mocks.finishAdvisorRequirementTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRequirementVersion: 4,
        source: "USER_EDIT",
        userMessage: expect.objectContaining({ content: "住宅" }),
        assistantMessage: expect.objectContaining({
          content: "明白，这栋楼主要用作住宅。",
          structuredPayload: { guidedChoiceId: "use-0", providerSource: "GUIDED_CHOICE" },
        }),
        fields: expect.objectContaining({
          buildingUse: "住宅",
          floorCount: 8,
          budgetMin: 350_000,
          budgetMax: 360_000,
          fieldProvenance: expect.objectContaining({
            buildingUse: expect.objectContaining({ kind: "MANUAL_ENTRY", value: "住宅" }),
          }),
        }),
      }),
    );
  });

  it("summarizes recorded values when the last required answer is supplied", async () => {
    mocks.getLatestRequirement.mockResolvedValue({
      id: "requirement-v4",
      version: 4,
      status: "DRAFT",
      installationScenario: "OLD_BUILDING_ADDITION",
      fields: {
        buildingUse: "住宅",
        floorCount: 8,
        stopCount: 7,
        floorHeight: 3,
        externalInstallationAllowed: false,
      },
    });

    await sendAdvisorMessage({ ...input, guidedChoiceId: "budget-36" });
    const turn = mocks.finishAdvisorRequirementTurn.mock.calls[0]?.[0];
    expect(turn.missingFields).toEqual([]);
    expect(turn.assistantMessage.content).toContain("建筑共 8 层、预计停 7 站");
    expect(turn.assistantMessage.content).toContain("预算上限 36 万元");
    expect(turn.assistantMessage.content).toContain("现场勘察");
    expect(turn.assistantMessage.content).not.toContain("？");
  });

  it("acknowledges the budget without repeating the next question or guessing stops", async () => {
    mocks.getLatestRequirement.mockResolvedValue({
      id: "requirement-v4",
      version: 4,
      status: "DRAFT",
      installationScenario: "OLD_BUILDING_ADDITION",
      fields: { buildingUse: "住宅", floorCount: 8, floorHeight: 3 },
    });

    await sendAdvisorMessage({ ...input, guidedChoiceId: "budget-36" });
    const turn = mocks.finishAdvisorRequirementTurn.mock.calls[0]?.[0];
    expect(turn.missingFields).toContain("externalInstallationAllowed");
    expect(turn.fields.stopCount).toBeUndefined();
    expect(turn.assistantMessage.content).toBe("我会按预算上限 36 万元来做初步比较。");
  });

  it("rejects stale and unavailable selections without persisting a turn", async () => {
    await expect(sendAdvisorMessage({ ...input, guidedChoiceId: "use-0", expectedRequirementVersion: 3 }))
      .rejects.toMatchObject({ code: "REQUIREMENT_VERSION_CONFLICT" });
    await expect(sendAdvisorMessage({ ...input, guidedChoiceId: "floors-6" }))
      .rejects.toMatchObject({ code: "ADVISOR_CHOICE_UNAVAILABLE" });
    expect(mocks.finishAdvisorRequirementTurn).not.toHaveBeenCalled();
  });
});
