import type { RequirementDraft } from "@elevator/contracts";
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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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
      if (specificField) {
        const questionFragment =
          specificField === "drawingStatus"
            ? "图纸"
            : "现有电梯";
        expect(mocks.appendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringContaining(questionFragment),
          }),
        );
      }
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

const naturalConfirmation =
  "已收到你的预算上限，请核对页面单独显示的识别结果。";

const budgetOnlyFields: RequirementDraft = {
  installationScenario: "OLD_BUILDING_ADDITION",
  buildingUse: "住宅",
  floorCount: 8,
  floorHeight: 3,
  externalInstallationAllowed: true,
  missingFields: ["budgetMax"],
  professionalReviewRequired: true,
  fieldSources: {},
};

const confirmedBudgetFields: RequirementDraft = {
  ...budgetOnlyFields,
  budgetMax: 350_000,
  missingFields: [],
};

function currentRequirement(input?: {
  id?: string;
  version?: number;
  fields?: RequirementDraft;
  missingFields?: string[];
  status?: "DRAFT" | "CUSTOMER_CONFIRMED";
}) {
  const fields = input?.fields ?? budgetOnlyFields;
  return {
    id: input?.id ?? "requirement-v4",
    projectId: "project-1",
    conversationId: "conversation-1",
    installationScenario: fields.installationScenario,
    status: input?.status ?? ("DRAFT" as const),
    version: input?.version ?? 4,
    fields,
    missingFields: input?.missingFields ?? fields.missingFields,
    professionalReviewRequired: true,
    updatedAt: new Date("2026-12-15T00:00:00.000Z"),
  };
}

function completion(content: string | null, finishReason = "stop") {
  return Response.json({
    choices: [
      {
        finish_reason: finishReason,
        message: { role: "assistant", content },
      },
    ],
  });
}

function turnInput() {
  return mocks.finishAdvisorRequirementTurn.mock.calls[0]?.[0] as {
    expectedRequirementId: string;
    expectedRequirementVersion: number;
    fields: RequirementDraft;
    missingFields: string[];
    source: string;
    userMessage: { content: string };
    assistantMessage: {
      content: string;
      provider: "MOCK" | "REAL_PROVIDER";
    };
  };
}

describe("DeepSeek project advisor integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEEPSEEK_ADVISOR_DEMO_PROJECT_ID", "project-1");
    vi.stubEnv("DEEPSEEK_PREVIEW_API_KEY", "unit-test-key");
    mocks.conversationBelongsToProject.mockResolvedValue(true);
    mocks.getLatestRequirement.mockResolvedValue(currentRequirement());
    mocks.finishAdvisorRequirementTurn.mockImplementation(
      async (input: unknown) => ({
        assistantMessage: {
          id: "assistant-1",
          role: "ASSISTANT",
          provider: "MOCK",
          content: "",
          structuredPayload: null,
          createdAt: new Date(),
        },
        requirement: input,
      }),
    );
  });

  it.each([
    ["是350000", 350_000],
    ["最高36万", 360_000],
  ] as const)(
    "parses short budget answer %s only in the allowlisted budget-only state",
    async (content, expectedBudget) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          completion(JSON.stringify({ reply: naturalConfirmation })),
        );
      vi.stubGlobal("fetch", request);

      await sendAdvisorMessage({
        projectId: "project-1",
        conversationId: "conversation-1",
        userId: "customer-1",
        content,
        expectedRequirementVersion: 4,
      });

      expect(request).toHaveBeenCalledOnce();
      const init = request.mock.calls[0]?.[1];
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      expect(JSON.parse(body.messages[1]?.content ?? "null")).toEqual({
        dataClassification: "DEMO_MOCK",
        scenario: "OLD_BUILDING_ADDITION",
        missingFields: [],
        budgetStatus: "provided",
      });
      expect(String(init?.body)).not.toContain("unit-test-key");
      expect(String(init?.body)).not.toContain("350000");
      expect(String(init?.body)).not.toContain("360000");

      const turn = turnInput();
      expect(turn.expectedRequirementId).toBe("requirement-v4");
      expect(turn.expectedRequirementVersion).toBe(4);
      expect(turn.fields).toMatchObject({
        budgetMax: expectedBudget,
        missingFields: [],
      });
      const budgetProvenance = turn.fields.fieldProvenance?.budgetMax;
      expect(budgetProvenance?.kind).toBe("ADVISOR_MESSAGE");
      if (budgetProvenance?.kind === "ADVISOR_MESSAGE") {
        expect(budgetProvenance.provider).toBe("MOCK");
      }
      expect(turn.userMessage.content).toBe(content);
      expect(turn.assistantMessage).toMatchObject({
        provider: "REAL_PROVIDER",
        content:
          `${naturalConfirmation}\n` +
          "请在需求面板核对预算并确认需求，随后可运行初步选型。",
      });
      expect(mocks.appendMessage).not.toHaveBeenCalled();
      expect(mocks.createRequirementVersion).not.toHaveBeenCalled();
    },
  );

  it.each(["400000", "是360000", "最高36万"])(
    "does not overwrite a confirmed budget with bare short answer %s",
    async (content) => {
      mocks.getLatestRequirement.mockResolvedValue(
        currentRequirement({
          id: "requirement-v8",
          version: 8,
          fields: confirmedBudgetFields,
          missingFields: [],
          status: "CUSTOMER_CONFIRMED",
        }),
      );
      const request = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", request);

      await sendAdvisorMessage({
        projectId: "project-1",
        conversationId: "conversation-1",
        userId: "customer-1",
        content,
        expectedRequirementVersion: 8,
      });

      expect(request).not.toHaveBeenCalled();
      const turn = turnInput();
      expect(turn.expectedRequirementVersion).toBe(8);
      expect(turn.fields.budgetMax).toBe(350_000);
      expect(turn.fields.missingFields).toEqual([]);
      expect(turn.assistantMessage.provider).toBe("MOCK");
    },
  );

  it("keeps an explicit budget change on the existing confirmation flow", async () => {
    mocks.getLatestRequirement.mockResolvedValue(
      currentRequirement({
        id: "requirement-v8",
        version: 8,
        fields: confirmedBudgetFields,
        missingFields: [],
        status: "CUSTOMER_CONFIRMED",
      }),
    );
    const request = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", request);

    await sendAdvisorMessage({
      projectId: "project-1",
      conversationId: "conversation-1",
      userId: "customer-1",
      content: "预算可以按40万",
      expectedRequirementVersion: 8,
    });

    expect(request).not.toHaveBeenCalled();
    const turn = turnInput();
    expect(turn.fields.budgetMax).toBe(400_000);
    expect(turn.fields.missingFields).toEqual([]);
    expect(turn.source).toBe("MOCK_AI");
    expect(turn.assistantMessage.provider).toBe("MOCK");
  });

  it.each([
    "已收到并确认预算上限。请告知您的最高预算。",
    "已收到你的预算上限，请核对页面显示的识别结果。请把预算再告诉我。",
    "已收到你的预算上限。请核对页面后报出预算。",
    "已收到你的预算上限。预算请再告诉我。",
  ])(
    "falls back to local confirmation for invalid reply %s without changing budget state",
    async (reply) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          completion(JSON.stringify({ reply })),
        );
      vi.stubGlobal("fetch", request);

      await sendAdvisorMessage({
        projectId: "project-1",
        conversationId: "conversation-1",
        userId: "customer-1",
        content: "是350000",
        expectedRequirementVersion: 4,
      });

      expect(request).toHaveBeenCalledOnce();
      const turn = turnInput();
      expect(turn.expectedRequirementVersion).toBe(4);
      expect(turn.fields.budgetMax).toBe(350_000);
      expect(turn.fields.missingFields).toEqual([]);
      expect(turn.assistantMessage.provider).toBe("MOCK");
      expect(turn.assistantMessage.content).toContain("Mock AI");
      expect(turn.assistantMessage.content).not.toBe(reply);
      expect(turn.assistantMessage.content).not.toContain(
        "请告知您的最高预算",
      );
      expect(turn.assistantMessage.content).not.toContain(
        "请把预算再告诉我",
      );
      expect(turn.assistantMessage.content).not.toContain(
        "预算请再告诉我",
      );
      expect(turn.assistantMessage.content).not.toContain(
        "报出预算",
      );
    },
  );

  it.each([
    [
      "different project",
      { DEEPSEEK_ADVISOR_DEMO_PROJECT_ID: "project-2" },
    ],
    ["production", { NODE_ENV: "production" }],
    ["missing allowlist", { DEEPSEEK_ADVISOR_DEMO_PROJECT_ID: "" }],
  ] as const)("does not call DeepSeek for %s", async (_label, env) => {
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value);
    }
    const request = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", request);

    await sendAdvisorMessage({
      projectId: "project-1",
      conversationId: "conversation-1",
      userId: "customer-1",
      content: "是350000",
      expectedRequirementVersion: 4,
    });

    expect(request).not.toHaveBeenCalled();
    const turn = turnInput();
    expect(turn.fields.budgetMax).toBeUndefined();
    expect(turn.fields.missingFields).toEqual(["budgetMax"]);
    expect(turn.assistantMessage.provider).toBe("MOCK");
  });

  it("does not parse a short budget answer when another field is still missing", async () => {
    const fields: RequirementDraft = {
      ...budgetOnlyFields,
      floorCount: undefined,
      missingFields: ["floorCount", "budgetMax"],
    };
    mocks.getLatestRequirement.mockResolvedValue(
      currentRequirement({
        fields,
        missingFields: ["floorCount", "budgetMax"],
      }),
    );
    const request = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", request);

    await sendAdvisorMessage({
      projectId: "project-1",
      conversationId: "conversation-1",
      userId: "customer-1",
      content: "最高36万",
      expectedRequirementVersion: 4,
    });

    expect(request).not.toHaveBeenCalled();
    const turn = turnInput();
    expect(turn.fields.budgetMax).toBeUndefined();
    expect(turn.fields.missingFields).toEqual([
      "floorCount",
      "budgetMax",
    ]);
  });

  it("rejects a stale expected version before any provider or model call", async () => {
    const request = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", request);
    const replySpy = vi.spyOn(
      MockAIProvider.prototype,
      "reply",
    );

    await expect(
      sendAdvisorMessage({
        projectId: "project-1",
        conversationId: "conversation-1",
        userId: "customer-1",
        content: "是350000",
        expectedRequirementVersion: 3,
      }),
    ).rejects.toMatchObject({
      code: "REQUIREMENT_VERSION_CONFLICT",
      status: 409,
    });

    expect(replySpy).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(mocks.finishAdvisorRequirementTurn).not.toHaveBeenCalled();
    expect(mocks.appendMessage).not.toHaveBeenCalled();
    expect(mocks.createRequirementVersion).not.toHaveBeenCalled();
  });

  it("leaves the atomic write to the version-checked turn when a stale commit races the model", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        completion(JSON.stringify({ reply: naturalConfirmation })),
      );
    vi.stubGlobal("fetch", request);
    mocks.finishAdvisorRequirementTurn.mockRejectedValueOnce(
      Object.assign(new Error("REQUIREMENT_VERSION_CONFLICT"), {
        code: "REQUIREMENT_VERSION_CONFLICT",
        status: 409,
      }),
    );

    await expect(
      sendAdvisorMessage({
        projectId: "project-1",
        conversationId: "conversation-1",
        userId: "customer-1",
        content: "是350000",
        expectedRequirementVersion: 4,
      }),
    ).rejects.toMatchObject({
      code: "REQUIREMENT_VERSION_CONFLICT",
      status: 409,
    });

    expect(request).toHaveBeenCalledOnce();
    expect(mocks.finishAdvisorRequirementTurn).toHaveBeenCalledOnce();
    expect(mocks.appendMessage).not.toHaveBeenCalled();
    expect(mocks.createRequirementVersion).not.toHaveBeenCalled();
  });
});
