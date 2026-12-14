import { randomUUID } from "node:crypto";

import {
  requirementDraftSchema,
  type InstallationScenario,
  type RequirementDraft,
} from "@elevator/contracts";

import { AppError } from "@/server/http/errors";

import {
  appendMessage,
  conversationBelongsToProject,
  createConversation,
  createRequirementVersion,
  finishAdvisorRequirementTurn,
  getLatestRequirement,
  listConversations,
  listMessages,
} from "../mvp/store";
import {
  applyAdvisorRequirementFieldSources,
  clearRequirementFields,
} from "@/modules/files/document-requirement-fields";
import {
  isBudgetAnswerUndecided,
  previewSyntheticAdvisorQuestion,
  readShortBudgetMax,
} from "./deepseek-synthetic-preview";
import { deriveMissingRequirementFields } from "./missing-fields";
import {
  getMissingFieldQuestions,
  MockAIProvider,
} from "./mock-provider";

const provider = new MockAIProvider();

export async function startAdvisorConversation(input: {
  projectId: string;
  userId: string;
  installationScenario: InstallationScenario;
}) {
  const current = await getLatestRequirement(input.projectId);
  const conversation = await createConversation({
    projectId: input.projectId,
    userId: input.userId,
  });
  if (!current) {
    const missingFields = deriveMissingRequirementFields(
      input.installationScenario,
      {},
    );
    const initialFields = requirementDraftSchema.parse({
      installationScenario: input.installationScenario,
      missingFields,
      professionalReviewRequired: true,
      fieldSources: {},
    });
    await createRequirementVersion({
      projectId: input.projectId,
      conversationId: conversation.id,
      installationScenario: input.installationScenario,
      fields: initialFields,
      missingFields: initialFields.missingFields,
      createdById: input.userId,
      source: "MOCK_AI",
    });
    const initialQuestions = getMissingFieldQuestions(
      missingFields,
      missingFields.length,
    );
    await appendMessage({
      conversationId: conversation.id,
      role: "ASSISTANT",
      provider: "MOCK",
      content:
        "您好，我是 Mock AI 电梯顾问。当前还需要确认：\n" +
        initialQuestions.map((question) => `· ${question}`).join("\n") +
        "\n以上信息仅用于初步沟通，最终方案仍需专业现场勘察。",
    });
  } else {
    await appendMessage({
      conversationId: conversation.id,
      role: "ASSISTANT",
      provider: "MOCK",
      content:
        "顾问会话已建立。现有需求仍会保留，您可以继续补充或更正。\n" +
        "以上信息仅用于初步沟通，最终方案仍需专业现场勘察。",
    });
  }
  return conversation;
}

export async function sendAdvisorMessage(input: {
  projectId: string;
  conversationId: string;
  userId: string;
  content: string;
  expectedRequirementVersion?: number;
}) {
  const belongs = await conversationBelongsToProject(
    input.conversationId,
    input.projectId,
  );
  if (!belongs) {
    throw new AppError(
      "CONVERSATION_NOT_FOUND",
      "顾问会话不存在或不属于当前项目。",
      404,
    );
  }

  const current = await getLatestRequirement(input.projectId);
  if (!current) {
    throw new AppError(
      "REQUIREMENT_NOT_FOUND",
      "需求草稿不存在。",
      404,
    );
  }
  if (
    input.expectedRequirementVersion !== undefined &&
    input.expectedRequirementVersion !== current.version
  ) {
    throw new AppError(
      "REQUIREMENT_VERSION_CONFLICT",
      "需求已在其他页面更新，请刷新后重新发送本次补答；页面中的未保存内容不会被清除。",
      409,
    );
  }
  const currentFields: RequirementDraft =
    current.fields;
  const demoProjectId =
    process.env.DEEPSEEK_ADVISOR_DEMO_PROJECT_ID?.trim();
  const isLiveDemoProject =
    process.env.NODE_ENV === "development" &&
    demoProjectId !== undefined &&
    demoProjectId.length > 0 &&
    demoProjectId === input.projectId &&
    current.installationScenario === "OLD_BUILDING_ADDITION";
  const missingBeforeTurn = isLiveDemoProject
    ? deriveMissingRequirementFields(
        current.installationScenario,
        currentFields,
      )
    : [];
  const wasWaitingForBudgetOnly =
    isLiveDemoProject &&
    missingBeforeTurn.length === 1 &&
    missingBeforeTurn[0] === "budgetMax";
  const shortBudgetMax = wasWaitingForBudgetOnly
    ? readShortBudgetMax(input.content)
    : undefined;
  const occurredAt = new Date();
  const userMessageId = randomUUID();
  const reply = await provider.reply({
    installationScenario: current.installationScenario,
    currentRequirement: currentFields,
    // Interpret a standalone amount only while this allowlisted demo is
    // waiting for the budget. The stored user message remains unchanged.
    userMessage:
      shortBudgetMax !== undefined
        ? `预算上限${shortBudgetMax / 10_000}万元`
        : input.content,
  });

  const sourceAdjusted = applyAdvisorRequirementFieldSources({
    current: currentFields,
    fieldUpdates: reply.requirementPatch,
    messageId: userMessageId,
    conversationId: input.conversationId,
    provider: reply.provider,
    actorUserId: input.userId,
    updatedAt: occurredAt,
  });
  const afterClears = clearRequirementFields({
    current: sourceAdjusted.fields,
    fieldsToClear: reply.requirementClears,
  });
  const fields = requirementDraftSchema.parse({
    ...afterClears,
    installationScenario: current.installationScenario,
    missingFields: reply.missingFields,
    professionalReviewRequired: true,
  });
  let answerText = reply.answerText;
  let messageProvider: "MOCK" | "REAL_PROVIDER" = "MOCK";
  if (wasWaitingForBudgetOnly) {
    const isBudgetStillMissing =
      reply.missingFields.length === 1 &&
      reply.missingFields[0] === "budgetMax";
    const isBudgetNowProvided =
      reply.missingFields.length === 0 &&
      typeof fields.budgetMax === "number" &&
      fields.budgetMax > 0;
    if (isBudgetStillMissing || isBudgetNowProvided) {
      const modelReply = await previewSyntheticAdvisorQuestion({
        live: true,
        apiKey: process.env.DEEPSEEK_PREVIEW_API_KEY,
        budgetStatus: isBudgetNowProvided
          ? "provided"
          : isBudgetAnswerUndecided(input.content)
            ? "undecided"
            : "needs_clarification",
      });
      if (modelReply.source === "DEEPSEEK") {
        answerText = isBudgetNowProvided
          ? `${modelReply.question}\n请在需求面板核对预算并确认需求，随后可运行初步选型。`
          : modelReply.question;
        messageProvider = "REAL_PROVIDER";
      }
    }
  }
  const assistantMessageId = randomUUID();
  return finishAdvisorRequirementTurn({
    projectId: input.projectId,
    conversationId: input.conversationId,
    expectedRequirementId: current.id,
    expectedRequirementVersion: current.version,
    installationScenario: current.installationScenario,
    fields,
    missingFields: reply.missingFields,
    createdById: input.userId,
    source: "MOCK_AI",
    occurredAt,
    userMessage: {
      id: userMessageId,
      content: input.content,
    },
    assistantMessage: {
      id: assistantMessageId,
      content: answerText,
      provider: messageProvider,
      structuredPayload: { ...reply, answerText },
    },
  });
}

export async function getAdvisorConversation(input: {
  projectId: string;
  conversationId: string;
}) {
  const belongs = await conversationBelongsToProject(
    input.conversationId,
    input.projectId,
  );
  if (!belongs) {
    throw new AppError(
      "CONVERSATION_NOT_FOUND",
      "顾问会话不存在或不属于当前项目。",
      404,
    );
  }
  return {
    messages: await listMessages(input.conversationId),
    requirement: await getLatestRequirement(input.projectId),
  };
}

export { listConversations };
