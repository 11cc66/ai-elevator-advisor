import { randomUUID } from "node:crypto";

import { requirementDraftSchema } from "@elevator/contracts";
import { describe, expect, it } from "vitest";

import { TEST_FIXTURE_IDS } from "../../scripts/test-db/seed";
import { sendAdvisorMessage } from "../../src/modules/advisor/service";
import { confirmRequirement } from "../../src/modules/mvp/store";
import { prisma } from "../../src/server/prisma";

async function createCompleteQuestionFixture(label: string) {
  const suffix = randomUUID().slice(0, 12).toUpperCase();
  const customerUser = await prisma.user.findUniqueOrThrow({
    where: {
      username: process.env.TEST_CUSTOMER_USERNAME?.toLowerCase(),
    },
    select: { id: true },
  });
  const project = await prisma.project.create({
    data: {
      projectCode: `DEMO-R8-${suffix}`,
      customerId: TEST_FIXTURE_IDS.customer,
      name: `DEMO_MOCK R8 ${label} ${suffix}`,
      address: "中国广东省广州市 DEMO_MOCK R8 合成地址",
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
    budgetMin: 400_000,
    budgetMax: 600_000,
    externalInstallationAllowed: false,
    drawingStatus: "AVAILABLE_NOT_ANALYZED" as const,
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
  return {
    projectId: project.id,
    conversationId: conversation.id,
    userId: customerUser.id,
  };
}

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

  it.each([
    {
      label: "EXTERNAL",
      message: "外装能不能做",
      field: "externalInstallationAllowed",
      expected: false,
    },
    {
      label: "BUDGET",
      message: "预算能不能控制在50万",
      field: "budgetMax",
      expected: 600_000,
    },
    {
      label: "DRAWING",
      message: "有没有图纸",
      field: "drawingStatus",
      expected: "AVAILABLE_NOT_ANALYZED",
    },
    {
      label: "EXTERNAL_CAN",
      message: "外装可不可以做",
      field: "externalInstallationAllowed",
      expected: false,
    },
    {
      label: "DRAWING_CAN",
      message: "图纸可否提供",
      field: "drawingStatus",
      expected: "AVAILABLE_NOT_ANALYZED",
    },
    {
      label: "BUDGET_CAN",
      message: "预算可不可以控制在50万",
      field: "budgetMax",
      expected: 600_000,
    },
    {
      label: "BUDGET_CANDIDATE_UNCERTAIN",
      message: "预算是否能控制在50万还不确定",
      field: "budgetMax",
      expected: 600_000,
    },
  ] as const)(
    "keeps the original $field value for unpunctuated question $message",
    async ({ label, message, field, expected }) => {
      const fixture = await createCompleteQuestionFixture(label);
      const reply = await sendAdvisorMessage({
        projectId: fixture.projectId,
        conversationId: fixture.conversationId,
        userId: fixture.userId,
        content: message,
      });

      expect(reply.requirement).toMatchObject({
        version: 2,
        status: "DRAFT",
        missingFields: [],
      });
      expect(reply.requirement.fields[field]).toBe(expected);
      const persistedDraft =
        await prisma.buildingRequirement.findUniqueOrThrow({
          where: { id: reply.requirement.id },
          select: {
            fields: true,
            missingFields: true,
          },
        });
      expect(persistedDraft.fields).toMatchObject({
        [field]: expected,
      });
      expect(persistedDraft.missingFields).toEqual([]);

      const confirmed = await confirmRequirement({
        projectId: fixture.projectId,
        expectedVersion: reply.requirement.version,
        actorUserId: fixture.userId,
      });
      expect(confirmed).toMatchObject({
        version: 3,
        status: "CUSTOMER_CONFIRMED",
        missingFields: [],
      });
      expect(confirmed.fields[field]).toBe(expected);
    },
  );

  it.each([
    {
      label: "NO_BUDGET_WITHDRAWAL",
      message: "不撤回预算",
      expectedMin: 400_000,
      expectedMax: 600_000,
      expectedMissing: [],
      canConfirm: true,
    },
    {
      label: "WITHDRAW_BUDGET_MIN",
      message: "撤回预算下限",
      expectedMin: undefined,
      expectedMax: 600_000,
      expectedMissing: [],
      canConfirm: true,
    },
    {
      label: "WITHDRAW_BUDGET_MAX",
      message: "撤回预算上限",
      expectedMin: 400_000,
      expectedMax: undefined,
      expectedMissing: ["budgetMax"],
      canConfirm: false,
    },
    {
      label: "WITHDRAW_BUDGET_MIN_AND_SET_MAX",
      message: "撤回预算下限。预算上限55万。",
      expectedMin: undefined,
      expectedMax: 550_000,
      expectedMissing: [],
      canConfirm: true,
    },
    {
      label: "MIXED_WITHDRAW_MIN_KEEP_MAX",
      message: "只撤回预算下限并保留预算上限",
      expectedMin: undefined,
      expectedMax: 600_000,
      expectedMissing: [],
      canConfirm: true,
    },
    {
      label: "MIXED_WITHDRAW_MAX_KEEP_MIN",
      message: "只撤回预算上限并保留预算下限",
      expectedMin: 400_000,
      expectedMax: undefined,
      expectedMissing: ["budgetMax"],
      canConfirm: false,
    },
    {
      label: "MIXED_WITHDRAW_MIN_NOT_MAX",
      message: "只撤回预算下限不撤回预算上限",
      expectedMin: undefined,
      expectedMax: 600_000,
      expectedMissing: [],
      canConfirm: true,
    },
    {
      label: "MIXED_KEEP_MAX_ALTERNATIVE",
      message: "不撤回预算上限（50万只是备选）",
      expectedMin: 400_000,
      expectedMax: 600_000,
      expectedMissing: [],
      canConfirm: true,
    },
    {
      label: "KEEP_MIN_SET_MAX",
      message: "保留下限，上限改为50万",
      expectedMin: 400_000,
      expectedMax: 500_000,
      expectedMissing: [],
      canConfirm: true,
    },
  ] as const)(
    "binds budget withdrawal to the requested boundary: $message",
    async ({
      label,
      message,
      expectedMin,
      expectedMax,
      expectedMissing,
      canConfirm,
    }) => {
      const fixture = await createCompleteQuestionFixture(label);
      const reply = await sendAdvisorMessage({
        projectId: fixture.projectId,
        conversationId: fixture.conversationId,
        userId: fixture.userId,
        content: message,
      });

      expect(reply.requirement).toMatchObject({
        version: 2,
        status: "DRAFT",
        missingFields: expectedMissing,
      });
      expect(reply.requirement.fields.budgetMin).toBe(expectedMin);
      expect(reply.requirement.fields.budgetMax).toBe(expectedMax);
      const persistedDraft =
        await prisma.buildingRequirement.findUniqueOrThrow({
          where: { id: reply.requirement.id },
          select: {
            fields: true,
            missingFields: true,
          },
        });
      const persistedFields = requirementDraftSchema.parse(
        persistedDraft.fields,
      );
      expect(persistedFields.budgetMin).toBe(expectedMin);
      expect(persistedFields.budgetMax).toBe(expectedMax);
      expect(persistedDraft.missingFields).toEqual(expectedMissing);

      if (canConfirm) {
        const confirmed = await confirmRequirement({
          projectId: fixture.projectId,
          expectedVersion: reply.requirement.version,
          actorUserId: fixture.userId,
        });
        expect(confirmed).toMatchObject({
          version: 3,
          status: "CUSTOMER_CONFIRMED",
          missingFields: [],
        });
        expect(confirmed.fields.budgetMin).toBe(expectedMin);
        expect(confirmed.fields.budgetMax).toBe(expectedMax);
      } else {
        await expect(
          confirmRequirement({
            projectId: fixture.projectId,
            expectedVersion: reply.requirement.version,
            actorUserId: fixture.userId,
          }),
        ).rejects.toMatchObject({
          code: "REQUIREMENT_INCOMPLETE",
        });
      }
    },
  );

  it.each([
    {
      label: "SAME_FIELD_KEEP_THEN_SET_MAX",
      message: "保留预算上限，预算上限改为50万",
    },
    {
      label: "SAME_FIELD_SET_THEN_KEEP_MAX",
      message: "预算上限改为50万，保留预算上限",
    },
  ] as const)(
    "keeps the prior value and clarifies when the same budget field is both retained and changed: $message",
    async ({ label, message }) => {
      const fixture = await createCompleteQuestionFixture(label);
      const reply = await sendAdvisorMessage({
        projectId: fixture.projectId,
        conversationId: fixture.conversationId,
        userId: fixture.userId,
        content: message,
      });

      expect(reply.requirement).toMatchObject({
        version: 2,
        status: "DRAFT",
        missingFields: [],
      });
      expect(reply.requirement.fields.budgetMin).toBe(400_000);
      expect(reply.requirement.fields.budgetMax).toBe(600_000);
      expect(reply.assistantMessage.content).toContain("预算上限");
      expect(reply.assistantMessage.content).toContain(
        "无法可靠判断陈述意图",
      );
      const persistedDraft =
        await prisma.buildingRequirement.findUniqueOrThrow({
          where: { id: reply.requirement.id },
          select: {
            fields: true,
            missingFields: true,
          },
        });
      const persistedFields = requirementDraftSchema.parse(
        persistedDraft.fields,
      );
      expect(persistedFields.budgetMin).toBe(400_000);
      expect(persistedFields.budgetMax).toBe(600_000);
      expect(persistedDraft.missingFields).toEqual([]);

      const confirmed = await confirmRequirement({
        projectId: fixture.projectId,
        expectedVersion: reply.requirement.version,
        actorUserId: fixture.userId,
      });
      expect(confirmed).toMatchObject({
        version: 3,
        status: "CUSTOMER_CONFIRMED",
        missingFields: [],
      });
      expect(confirmed.fields.budgetMin).toBe(400_000);
      expect(confirmed.fields.budgetMax).toBe(600_000);
    },
  );
});
