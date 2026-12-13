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
import { prisma } from "../../src/server/prisma";

const secondConnection = new PrismaClient();

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await secondConnection.$disconnect();
});

describe.sequential("advisor requirement transaction concurrency", () => {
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
