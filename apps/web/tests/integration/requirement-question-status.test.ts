import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { TEST_FIXTURE_IDS } from "../../scripts/test-db/seed";
import { sendAdvisorMessage } from "../../src/modules/advisor/service";
import { confirmRequirement } from "../../src/modules/mvp/store";
import { prisma } from "../../src/server/prisma";

describe.sequential("advisor question requirement status", () => {
  it("persists a clarifying question without making a complete requirement incomplete", async () => {
    const suffix = randomUUID().slice(0, 12).toUpperCase();
    const customerUser = await prisma.user.findUniqueOrThrow({
      where: {
        username: process.env.TEST_CUSTOMER_USERNAME?.toLowerCase(),
      },
      select: { id: true },
    });
    const project = await prisma.project.create({
      data: {
        projectCode: `DEMO-R7-QUESTION-${suffix}`,
        customerId: TEST_FIXTURE_IDS.customer,
        name: `DEMO_MOCK R7 问句状态 ${suffix}`,
        address: "中国广东省广州市 DEMO_MOCK R7 合成地址",
        projectType: "OLD_BUILDING_ADDITION",
        createdById: customerUser.id,
      },
    });
    const conversation = await prisma.advisorConversation.create({
      data: {
        projectId: project.id,
        createdById: customerUser.id,
      },
    });
    const fields = {
      installationScenario: "OLD_BUILDING_ADDITION" as const,
      buildingUse: "住宅",
      floorCount: 8,
      floorHeight: 3,
      budgetMax: 600_000,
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
        fields,
        missingFields: [],
        professionalReviewRequired: true,
        createdById: customerUser.id,
        updatedById: customerUser.id,
      },
    });
    await prisma.requirementRevision.create({
      data: {
        requirementId: initialRequirement.id,
        version: 1,
        source: "MOCK_AI",
        snapshot: fields,
        missingFields: [],
        status: "CUSTOMER_CONFIRMED",
        createdById: customerUser.id,
      },
    });

    const reply = await sendAdvisorMessage({
      projectId: project.id,
      conversationId: conversation.id,
      userId: customerUser.id,
      content: "预算能控制在50万吗？",
    });

    expect(reply.requirement).toMatchObject({
      version: 2,
      status: "DRAFT",
      missingFields: [],
      fields: {
        budgetMax: 600_000,
      },
    });
    const persistedDraft =
      await prisma.buildingRequirement.findUniqueOrThrow({
        where: { id: reply.requirement.id },
        select: {
          fields: true,
          missingFields: true,
        },
      });
    expect(persistedDraft.fields).toMatchObject({
      budgetMax: 600_000,
    });
    expect(persistedDraft.missingFields).toEqual([]);

    const confirmed = await confirmRequirement({
      projectId: project.id,
      expectedVersion: reply.requirement.version,
      actorUserId: customerUser.id,
    });
    expect(confirmed).toMatchObject({
      version: 3,
      status: "CUSTOMER_CONFIRMED",
      missingFields: [],
      fields: {
        budgetMax: 600_000,
      },
    });
  });
});
