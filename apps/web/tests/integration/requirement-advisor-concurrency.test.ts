import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import {
  afterAll,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { TEST_FIXTURE_IDS } from "../../scripts/test-db/seed";
import { MockAIProvider } from "../../src/modules/advisor/mock-provider";
import { sendAdvisorMessage } from "../../src/modules/advisor/service";
import { confirmRequirement } from "../../src/modules/mvp/store";
import { prisma } from "../../src/server/prisma";

const secondConnection = new PrismaClient();

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await secondConnection.$disconnect();
});

describe.sequential("advisor requirement transaction concurrency", () => {
  async function createBudgetOnlyProject(label: string) {
    const suffix = randomUUID().slice(0, 12).toUpperCase();
    const customerUser = await prisma.user.findUniqueOrThrow({
      where: {
        username: process.env.TEST_CUSTOMER_USERNAME?.toLowerCase(),
      },
      select: { id: true },
    });
    const customerUserId = customerUser.id;
    const customer =
      (await prisma.customer.findUnique({
        where: { userId: customerUserId },
        select: { id: true },
      })) ??
      (await prisma.customer.create({
        data: {
          id: randomUUID(),
          userId: customerUserId,
          organizationName: "DEMO_MOCK DeepSeek 集成测试",
          contactName: "DeepSeek 集成测试客户",
          dataClassification: "DEMO_MOCK",
          createdById: customerUserId,
        },
        select: { id: true },
      }));
    const project = await prisma.project.create({
      data: {
        projectCode: `DEMO-DEEPSEEK-${label}-${suffix}`,
        customerId: customer.id,
        name: `DEMO_MOCK DeepSeek ${label} ${suffix}`,
        address: "中国广东省广州市 DEMO_MOCK DeepSeek 合成地址",
        projectType: "OLD_BUILDING_ADDITION",
        createdById: customerUserId,
      },
    });
    const conversation = await prisma.advisorConversation.create({
      data: {
        projectId: project.id,
        createdById: customerUserId,
      },
    });
    const fields = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3,
      externalInstallationAllowed: true,
      missingFields: ["budgetMax"],
      professionalReviewRequired: true,
    };
    const requirement = await prisma.buildingRequirement.create({
      data: {
        projectId: project.id,
        conversationId: conversation.id,
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "DRAFT",
        version: 1,
        fields,
        missingFields: ["budgetMax"],
        professionalReviewRequired: true,
        createdById: customerUserId,
        updatedById: customerUserId,
      },
    });
    await prisma.requirementRevision.create({
      data: {
        requirementId: requirement.id,
        version: 1,
        source: "MOCK_AI",
        snapshot: fields,
        missingFields: ["budgetMax"],
        status: "DRAFT",
        createdById: customerUserId,
      },
    });
    return { customerUserId, project, conversation, requirement };
  }

  function naturalConfirmationCompletion() {
    const reply =
      "已收到你的预算上限。请核对页面上单独显示的识别结果。";
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify({ reply }),
          },
        },
      ],
    });
  }

  it("persists a validated DeepSeek short budget answer atomically", async () => {
    const { customerUserId, project, conversation } =
      await createBudgetOnlyProject("ATOMIC");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEEPSEEK_ADVISOR_DEMO_PROJECT_ID", project.id);
    vi.stubEnv("DEEPSEEK_PREVIEW_API_KEY", "unit-test-key");
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(naturalConfirmationCompletion());
    vi.stubGlobal("fetch", request);

    const result = await sendAdvisorMessage({
      projectId: project.id,
      conversationId: conversation.id,
      userId: customerUserId,
      content: "是350000",
      expectedRequirementVersion: 1,
    });

    expect(request).toHaveBeenCalledOnce();
    expect(result.requirement).toMatchObject({
      version: 2,
      status: "DRAFT",
      missingFields: [],
      fields: {
        budgetMax: 350_000,
        missingFields: [],
      },
    });
    const budgetProvenance =
      result.requirement.fields.fieldProvenance?.budgetMax;
    expect(budgetProvenance?.kind).toBe("ADVISOR_MESSAGE");
    if (budgetProvenance?.kind === "ADVISOR_MESSAGE") {
      expect(budgetProvenance.provider).toBe("MOCK");
    }

    const messages = await prisma.advisorMessage.findMany({
      where: { conversationId: conversation.id },
      orderBy: { sequence: "asc" },
    });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      role: "USER",
      content: "是350000",
      provider: "MOCK",
    });
    expect(messages[1]).toMatchObject({
      role: "ASSISTANT",
      provider: "REAL_PROVIDER",
    });
    expect(messages[1]?.content).toContain(
      "已收到你的预算上限。请核对页面上单独显示的识别结果。",
    );
    expect(messages[1]?.content).not.toContain("请告知您的最高预算");
    expect(
      await prisma.buildingRequirement.count({
        where: { projectId: project.id },
      }),
    ).toBe(2);
    expect(
      await prisma.requirementRevision.count({
        where: {
          requirement: { projectId: project.id },
        },
      }),
    ).toBe(2);
  });

  it("preserves budget and requirement state when an extra model budget request falls back locally", async () => {
    const { customerUserId, project, conversation } =
      await createBudgetOnlyProject("FALLBACK");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEEPSEEK_ADVISOR_DEMO_PROJECT_ID", project.id);
    vi.stubEnv("DEEPSEEK_PREVIEW_API_KEY", "unit-test-key");
    const invalidReply =
      "已收到你的预算上限，请核对页面显示的识别结果。请把预算再告诉我。";
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: JSON.stringify({ reply: invalidReply }),
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", request);

    const result = await sendAdvisorMessage({
      projectId: project.id,
      conversationId: conversation.id,
      userId: customerUserId,
      content: "是350000",
      expectedRequirementVersion: 1,
    });

    expect(request).toHaveBeenCalledOnce();
    expect(result.requirement).toMatchObject({
      version: 2,
      status: "DRAFT",
      missingFields: [],
      fields: {
        budgetMax: 350_000,
        missingFields: [],
      },
    });
    const messages = await prisma.advisorMessage.findMany({
      where: { conversationId: conversation.id },
      orderBy: { sequence: "asc" },
    });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      role: "USER",
      content: "是350000",
      provider: "MOCK",
    });
    expect(messages[1]?.role).toBe("ASSISTANT");
    expect(messages[1]?.provider).toBe("MOCK");
    expect(messages[1]?.content).toContain("Mock AI");
    expect(messages[1]?.content).not.toContain(
      "请把预算再告诉我",
    );
    expect(
      await prisma.buildingRequirement.count({
        where: { projectId: project.id },
      }),
    ).toBe(2);
    expect(
      await prisma.requirementRevision.count({
        where: {
          requirement: { projectId: project.id },
        },
      }),
    ).toBe(2);

    const confirmed = await confirmRequirement({
      projectId: project.id,
      expectedVersion: 2,
      actorUserId: customerUserId,
    });
    expect(confirmed).toMatchObject({
      version: 3,
      status: "CUSTOMER_CONFIRMED",
      missingFields: [],
      fields: {
        budgetMax: 350_000,
        missingFields: [],
      },
    });
    expect(
      await prisma.advisorMessage.count({
        where: { conversationId: conversation.id },
      }),
    ).toBe(2);
    expect(
      await prisma.buildingRequirement.count({
        where: { projectId: project.id },
      }),
    ).toBe(3);
    expect(
      await prisma.requirementRevision.count({
        where: {
          requirement: { projectId: project.id },
        },
      }),
    ).toBe(3);
  });

  it("rejects a stale DeepSeek turn without partial writes", async () => {
    const { customerUserId, project, conversation } =
      await createBudgetOnlyProject("STALE");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEEPSEEK_ADVISOR_DEMO_PROJECT_ID", project.id);
    vi.stubEnv("DEEPSEEK_PREVIEW_API_KEY", "unit-test-key");

    let releaseFetch: (() => void) | undefined;
    const fetchBarrier = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    let markFetchEntered: (() => void) | undefined;
    const fetchEntered = new Promise<void>((resolve) => {
      markFetchEntered = resolve;
    });
    const request = vi.fn<typeof fetch>().mockImplementation(async () => {
      markFetchEntered?.();
      await fetchBarrier;
      return naturalConfirmationCompletion();
    });
    vi.stubGlobal("fetch", request);

    const pendingTurn = sendAdvisorMessage({
      projectId: project.id,
      conversationId: conversation.id,
      userId: customerUserId,
      content: "是350000",
      expectedRequirementVersion: 1,
    });
    await fetchEntered;

    const switchedFields = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3,
      budgetMax: 500_000,
      externalInstallationAllowed: true,
      missingFields: [],
      professionalReviewRequired: true,
    };
    const switchedRequirement =
      await secondConnection.buildingRequirement.create({
        data: {
          projectId: project.id,
          conversationId: conversation.id,
          installationScenario: "OLD_BUILDING_ADDITION",
          status: "DRAFT",
          version: 2,
          fields: switchedFields,
          missingFields: [],
          professionalReviewRequired: true,
          createdById: customerUserId,
          updatedById: customerUserId,
        },
      });
    await secondConnection.requirementRevision.create({
      data: {
        requirementId: switchedRequirement.id,
        version: 2,
        source: "USER_EDIT",
        snapshot: switchedFields,
        missingFields: [],
        status: "DRAFT",
        createdById: customerUserId,
      },
    });

    const beforeConflict = {
      messages: await secondConnection.advisorMessage.count({
        where: { conversationId: conversation.id },
      }),
      requirements: await secondConnection.buildingRequirement.count({
        where: { projectId: project.id },
      }),
      revisions: await secondConnection.requirementRevision.count({
        where: {
          requirement: { projectId: project.id },
        },
      }),
    };
    releaseFetch?.();

    await expect(pendingTurn).rejects.toMatchObject({
      code: "REQUIREMENT_VERSION_CONFLICT",
      status: 409,
    });
    expect(request).toHaveBeenCalledOnce();
    expect({
      messages: await secondConnection.advisorMessage.count({
        where: { conversationId: conversation.id },
      }),
      requirements: await secondConnection.buildingRequirement.count({
        where: { projectId: project.id },
      }),
      revisions: await secondConnection.requirementRevision.count({
        where: {
          requirement: { projectId: project.id },
        },
      }),
    }).toEqual(beforeConflict);
    const latest = await secondConnection.buildingRequirement.findFirstOrThrow(
      {
        where: { projectId: project.id },
        orderBy: [{ version: "desc" }, { id: "desc" }],
      },
    );
    expect(latest).toMatchObject({
      id: switchedRequirement.id,
      version: 2,
      fields: switchedFields,
    });
  });

  it("rejects a stale scenario switch without adding messages, requirements, or revisions", async () => {
    const suffix = randomUUID().slice(0, 12).toUpperCase();
    const customerUser = await prisma.user.findUniqueOrThrow({
      where: {
        username: process.env.TEST_CUSTOMER_USERNAME?.toLowerCase(),
      },
      select: { id: true },
    });
    const customerUserId = customerUser.id;

    const project = await prisma.project.create({
      data: {
        projectCode: `DEMO-R4-CONCURRENCY-${suffix}`,
        customerId: TEST_FIXTURE_IDS.customer,
        name: `DEMO_MOCK R4 双连接并发 ${suffix}`,
        address: "中国广东省广州市 DEMO_MOCK R4 合成地址",
        projectType: "OLD_BUILDING_ADDITION",
        createdById: customerUserId,
      },
    });
    const conversation = await prisma.advisorConversation.create({
      data: {
        projectId: project.id,
        createdById: customerUserId,
      },
    });
    const initialFields = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 8,
      buildingHeight: 24,
      budgetMax: 500_000,
      externalInstallationAllowed: false,
      missingFields: [],
      professionalReviewRequired: true,
    };
    const initialRequirement = await prisma.buildingRequirement.create({
      data: {
        projectId: project.id,
        conversationId: conversation.id,
        installationScenario: "OLD_BUILDING_ADDITION",
        status: "CUSTOMER_CONFIRMED",
        version: 1,
        fields: initialFields,
        missingFields: [],
        professionalReviewRequired: true,
        createdById: customerUserId,
        updatedById: customerUserId,
      },
    });
    await prisma.requirementRevision.create({
      data: {
        requirementId: initialRequirement.id,
        version: 1,
        source: "MOCK_AI",
        snapshot: initialFields,
        missingFields: [],
        status: "CUSTOMER_CONFIRMED",
        createdById: customerUserId,
      },
    });

    let releaseProvider: (() => void) | undefined;
    const providerBarrier = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    let markProviderEntered: (() => void) | undefined;
    const providerEntered = new Promise<void>((resolve) => {
      markProviderEntered = resolve;
    });
    const observedScenarios: string[] = [];
    vi.spyOn(MockAIProvider.prototype, "reply").mockImplementation(
      async (input) => {
        observedScenarios.push(input.installationScenario);
        markProviderEntered?.();
        await providerBarrier;
        return {
          answerText: "DEMO_MOCK R4 并发补答。",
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

    const pendingTurn = sendAdvisorMessage({
      projectId: project.id,
      conversationId: conversation.id,
      userId: customerUserId,
      content: "共9层。",
    });
    await providerEntered;

    const switchedFields = {
      installationScenario: "NEW_BUILDING_INSTALLATION" as const,
      buildingUse: "办公",
      floorCount: 12,
      buildingHeight: 36,
      budgetMax: 800_000,
      drawingStatus: "AVAILABLE_NOT_ANALYZED",
      missingFields: [],
      professionalReviewRequired: true,
    };
    const switchedRequirement = await secondConnection.buildingRequirement.create({
      data: {
        projectId: project.id,
        conversationId: conversation.id,
        installationScenario: "NEW_BUILDING_INSTALLATION",
        status: "DRAFT",
        version: 2,
        fields: switchedFields,
        missingFields: [],
        professionalReviewRequired: true,
        createdById: customerUserId,
        updatedById: customerUserId,
      },
    });
    await secondConnection.requirementRevision.create({
      data: {
        requirementId: switchedRequirement.id,
        version: 2,
        source: "USER_EDIT",
        snapshot: switchedFields,
        missingFields: [],
        status: "DRAFT",
        createdById: customerUserId,
      },
    });

    const beforeConflict = {
      messages: await secondConnection.advisorMessage.count({
        where: { conversationId: conversation.id },
      }),
      requirements: await secondConnection.buildingRequirement.count({
        where: { projectId: project.id },
      }),
      revisions: await secondConnection.requirementRevision.count({
        where: {
          requirement: {
            projectId: project.id,
          },
        },
      }),
    };
    releaseProvider?.();

    await expect(pendingTurn).rejects.toMatchObject({
      code: "REQUIREMENT_VERSION_CONFLICT",
      status: 409,
    });

    expect(observedScenarios).toEqual(["OLD_BUILDING_ADDITION"]);
    expect({
      messages: await secondConnection.advisorMessage.count({
        where: { conversationId: conversation.id },
      }),
      requirements: await secondConnection.buildingRequirement.count({
        where: { projectId: project.id },
      }),
      revisions: await secondConnection.requirementRevision.count({
        where: {
          requirement: {
            projectId: project.id,
          },
        },
      }),
    }).toEqual(beforeConflict);
    const latest = await secondConnection.buildingRequirement.findFirstOrThrow({
      where: { projectId: project.id },
      orderBy: [{ version: "desc" }, { id: "desc" }],
      select: {
        id: true,
        version: true,
        installationScenario: true,
        fields: true,
      },
    });
    expect(latest).toMatchObject({
      id: switchedRequirement.id,
      version: 2,
      installationScenario: "NEW_BUILDING_INSTALLATION",
      fields: switchedFields,
    });
  });
});
