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
  applyManualRequirementFieldSources,
  clearRequirementFields,
} from "@/modules/files/document-requirement-fields";
import { getGuidedQuestions } from "./guided-questions";
import { deriveMissingRequirementFields } from "./missing-fields";
import {
  isDeepSeekAdvisorEnabled,
  requestDeepSeekAdvisorTurn,
} from "./deepseek-advisor";
import {
  getMissingFieldQuestions,
  MockAIProvider,
  type AdvisorReply,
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
  guidedChoiceId?: string;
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
  const occurredAt = new Date();
  const userMessageId = randomUUID();
  if (input.guidedChoiceId !== undefined) {
    const missing = deriveMissingRequirementFields(current.installationScenario, currentFields);
    const choice = current.installationScenario === "OLD_BUILDING_ADDITION" && current.status === "DRAFT"
      ? getGuidedQuestions(currentFields, missing).flatMap((question) => question.choices)
        .find((option) => option.id === input.guidedChoiceId)
      : undefined;
    if (!choice) {
      throw new AppError("ADVISOR_CHOICE_UNAVAILABLE", "此选项已不适用，请查看当前问题。", 400);
    }
    const updated = applyManualRequirementFieldSources({
      current: { ...currentFields, installationScenario: current.installationScenario },
      fieldUpdates: choice.fields,
      requestId: userMessageId,
      actorUserId: input.userId,
      updatedAt: occurredAt,
    });
    const missingFields = deriveMissingRequirementFields(current.installationScenario, updated.fields);
    const answerText = "已记录你的选择。";
    return finishAdvisorRequirementTurn({
      projectId: input.projectId,
      conversationId: input.conversationId,
      expectedRequirementId: current.id,
      expectedRequirementVersion: current.version,
      installationScenario: current.installationScenario,
      fields: requirementDraftSchema.parse({
        ...updated.fields, missingFields, professionalReviewRequired: true,
      }),
      missingFields,
      createdById: input.userId,
      source: "USER_EDIT",
      occurredAt,
      userMessage: { id: userMessageId, content: choice.label },
      assistantMessage: {
        id: randomUUID(),
        content: answerText,
        structuredPayload: { guidedChoiceId: choice.id, providerSource: "GUIDED_CHOICE" },
      },
    });
  }
  const deepSeekEnabled = isDeepSeekAdvisorEnabled({
    projectId: input.projectId,
    scenario: current.installationScenario,
  });
  let reply: AdvisorReply | null = null;
  if (deepSeekEnabled) {
    const deepSeekTurn = await requestDeepSeekAdvisorTurn({
      apiKey: process.env.DEEPSEEK_PREVIEW_API_KEY,
      loopbackApiKey: process.env.DEEPSEEK_ADVISOR_LOOPBACK_API_KEY,
      allowLoopback:
        process.env.DEEPSEEK_ADVISOR_ALLOW_LOOPBACK === "true",
      model: process.env.DEEPSEEK_ADVISOR_MODEL,
      endpoint: process.env.DEEPSEEK_ADVISOR_ENDPOINT?.trim() || undefined,
      scenario: current.installationScenario,
      currentRequirement: currentFields,
      userMessage: input.content,
    });
    reply = deepSeekTurn.reply;
  }
  if (!reply) {
    reply = await provider.reply({
      installationScenario: current.installationScenario,
      currentRequirement: currentFields,
      userMessage: input.content,
    });
    reply.providerSource = deepSeekEnabled
      ? "MOCK_FALLBACK"
      : "MOCK";
  }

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
      content: reply.answerText,
      provider: reply.provider,
      structuredPayload: reply,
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
