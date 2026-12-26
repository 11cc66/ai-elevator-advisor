import { z } from "zod";

import type {
  InstallationScenario,
  RequirementDraft,
  RequirementMissingFieldKey,
} from "@elevator/contracts";
import pino from "pino";

import { getMissingFieldLabels } from "@/modules/workbench/presentation";

import { deriveMissingRequirementFields } from "./missing-fields";
import {
  getMissingFieldQuestions,
  type AdvisorReply,
} from "./mock-provider";

export const DEEPSEEK_ADVISOR_ENDPOINT =
  "https://api.deepseek.com/chat/completions";
export const DEEPSEEK_ADVISOR_DEFAULT_MODEL = "deepseek-chat";
const REQUEST_TIMEOUT_MS = 20_000;
const LOOPBACK_HOSTNAMES = new Set([
  "127.0.0.1",
  "localhost",
  "::1",
  "[::1]",
]);

export type DeepSeekAdvisorFailureStage =
  | "SKIPPED_DISABLED"
  | "SKIPPED_MISSING_KEY"
  | "SKIPPED_SCENARIO_UNSUPPORTED"
  | "ENDPOINT_REJECTED"
  | "LOOPBACK_KEY_REJECTED"
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "UPSTREAM_HTTP_ERROR"
  | "RESPONSE_PARSE_ERROR"
  | "COMPLETION_SCHEMA_REJECTED"
  | "PAYLOAD_PARSE_ERROR"
  | "PAYLOAD_SCHEMA_REJECTED"
  | "SEMANTIC_VALIDATION_REJECTED"
  | "PASSED";

export interface DeepSeekAdvisorDiagnostic {
  event: "advisor.deepseek.diagnostic";
  model: string;
  endpointKind: "OFFICIAL" | "LOOPBACK" | "REJECTED";
  triggered: boolean;
  upstreamResponded: boolean;
  httpStatus: number | null;
  durationMs: number;
  structurePassed: boolean;
  failureStage: DeepSeekAdvisorFailureStage;
}

export interface DeepSeekAdvisorTurnInput {
  /** 官方 DeepSeek API Key（只用于官方 HTTPS 端点）。 */
  apiKey: string | undefined;
  /** 本机回环替身专用占位凭据（不得与官方 Key 相同）。 */
  loopbackApiKey?: string;
  /** 只有显式开启时才允许使用本机回环替身地址。 */
  allowLoopback?: boolean;
  model?: string;
  scenario: InstallationScenario;
  currentRequirement: RequirementDraft;
  userMessage: string;
  request?: typeof fetch;
  endpoint?: string;
}

export interface DeepSeekAdvisorTurnResult {
  reply: AdvisorReply | null;
  diagnostic: DeepSeekAdvisorDiagnostic;
}

export type DeepSeekEndpointResolution =
  | { kind: "OFFICIAL"; endpoint: string; apiKey: string }
  | { kind: "LOOPBACK"; endpoint: string; apiKey: string }
  | { kind: "REJECTED"; reason: string };

/**
 * 只允许两种目标：官方 HTTPS 端点，或显式开启的本机回环测试地址。
 * 回环必须使用独立的占位凭据，绝不读取或发送官方 Key。
 */
export function resolveDeepSeekAdvisorTarget(input: {
  endpoint?: string;
  officialApiKey?: string;
  loopbackApiKey?: string;
  allowLoopback?: boolean;
}): DeepSeekEndpointResolution {
  const rawEndpoint =
    input.endpoint?.trim() || DEEPSEEK_ADVISOR_ENDPOINT;
  const officialKey = input.officialApiKey?.trim() ?? "";
  if (rawEndpoint === DEEPSEEK_ADVISOR_ENDPOINT) {
    return officialKey
      ? {
          kind: "OFFICIAL",
          endpoint: DEEPSEEK_ADVISOR_ENDPOINT,
          apiKey: officialKey,
        }
      : { kind: "REJECTED", reason: "OFFICIAL_KEY_MISSING" };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint);
  } catch {
    return { kind: "REJECTED", reason: "ENDPOINT_INVALID" };
  }
  if (
    parsed.protocol !== "http:" ||
    !LOOPBACK_HOSTNAMES.has(parsed.hostname)
  ) {
    return { kind: "REJECTED", reason: "ENDPOINT_NOT_ALLOWED" };
  }
  if (input.allowLoopback !== true) {
    return { kind: "REJECTED", reason: "LOOPBACK_NOT_ENABLED" };
  }
  const loopbackKey = input.loopbackApiKey?.trim() ?? "";
  if (!loopbackKey) {
    return { kind: "REJECTED", reason: "LOOPBACK_KEY_MISSING" };
  }
  if (officialKey && loopbackKey === officialKey) {
    return {
      kind: "REJECTED",
      reason: "LOOPBACK_KEY_REUSES_OFFICIAL_KEY",
    };
  }
  return {
    kind: "LOOPBACK",
    endpoint: rawEndpoint,
    apiKey: loopbackKey,
  };
}

const ordinaryFieldKeys = [
  "buildingUse",
  "buildingType",
  "floorCount",
  "stopCount",
  "floorHeight",
  "buildingHeight",
  "budgetMin",
  "budgetMax",
  "externalInstallationAllowed",
  "wheelchairAccessRequired",
  "buildingDescription",
  "siteConditions",
  "existingElevatorDescription",
  "renovationGoal",
] as const;

type OrdinaryFieldKey = (typeof ordinaryFieldKeys)[number];

const ordinaryFieldKeySchema = z.enum(ordinaryFieldKeys);
const clarificationFieldKeySchema = z.union([
  ordinaryFieldKeySchema,
  z.literal("buildingHeightOrFloorHeight"),
]);

const patchSchema = z
  .object({
    buildingUse: z.string().trim().min(1).max(80).optional(),
    buildingType: z.string().trim().min(1).max(80).optional(),
    floorCount: z.number().int().min(1).max(200).optional(),
    stopCount: z.number().int().min(1).max(200).optional(),
    floorHeight: z.number().positive().max(20).optional(),
    buildingHeight: z.number().positive().max(1000).optional(),
    budgetMin: z.number().int().min(0).max(1_000_000_000).optional(),
    budgetMax: z.number().int().min(0).max(1_000_000_000).optional(),
    externalInstallationAllowed: z.boolean().optional(),
    wheelchairAccessRequired: z.boolean().optional(),
    buildingDescription: z.string().trim().min(1).max(4_000).optional(),
    siteConditions: z.string().trim().min(1).max(4_000).optional(),
    existingElevatorDescription: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .optional(),
    renovationGoal: z.string().trim().min(1).max(2_000).optional(),
  })
  .strict();

const envelopeSchema = z
  .object({
    patch: patchSchema.default({}),
    clears: z.array(ordinaryFieldKeySchema).max(20).default([]),
    clarifications: z.array(clarificationFieldKeySchema).max(20).default([]),
    assistantMessage: z.string().trim().min(1).max(200),
  })
  .strict();

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string() }),
      }),
    )
    .min(1),
});

const SYSTEM_PROMPT = [
  "你是“AI 电梯选型顾问（DEMO_MOCK 合成演示）”的需求采集助手，只做一件事：把客户本轮中文陈述整理成结构化需求补丁。",
  "只输出一个 JSON 对象，不要输出 Markdown、解释或额外字段。JSON 形状：",
  '{"patch":{...},"clears":[],"clarifications":[],"assistantMessage":"..."}',
  "字段含义与单位：",
  "- buildingUse：建筑用途，只能是 住宅、办公、商业、酒店、医院、学校 之一。",
  "- buildingType：建筑或结构类型，仅当客户明确说出时填写。",
  "- floorCount：楼层数量（整数，1–200）。",
  "- stopCount：实际停靠站数（整数，1–200），与楼层数量分开记录。",
  "- floorHeight：层高（米，数字，0 < 值 ≤ 20）。",
  "- buildingHeight：建筑总高（米，数字，0 < 值 ≤ 1000）。",
  "- budgetMin / budgetMax：预算下限与上限（人民币元，整数）。例如“预算 35–36 万” → budgetMin=350000、budgetMax=360000；“预算 40 万” → budgetMax=400000。",
  "- externalInstallationAllowed：是否允许外装（true/false）。",
  "- wheelchairAccessRequired：是否需要轮椅通行（true/false）。",
  "- buildingDescription / siteConditions：建筑情况、现场条件的中文摘要，最多 200 字。",
  "硬性规则：",
  "1. 只填写客户本轮明确说出或可直接确定的字段，绝不猜测。",
  "2. 绝不输出井道尺寸、底坑深度、顶层高度、载重、速度等工程参数；这些只能来自现场勘察与专业资料。",
  "3. 客户同一字段给出多个矛盾值、说法含糊（如“大概”“不确定”“可能”）、或与本轮之前的已记录需求冲突且无法确定取值时：不要写入 patch，把该字段名放入 clarifications，并在 assistantMessage 说明需要澄清。",
  "4. assistantMessage 用一句简短中文回执（不超过 60 字），不要提问、不要带问号、不要给金额建议、产品推荐或工程结论。追问由系统按缺失字段补充，你不要自己提问。",
  "5. clears 仅在客户明确撤回或清除某字段时列出对应字段名，否则为空数组。",
].join("\n");

const diagnosticLogger = pino({
  level: "info",
  base: null,
});

function buildDiagnostic(input: {
  model: string;
  endpointKind: "OFFICIAL" | "LOOPBACK" | "REJECTED";
  triggered: boolean;
  upstreamResponded: boolean;
  httpStatus: number | null;
  durationMs: number;
  structurePassed: boolean;
  failureStage: DeepSeekAdvisorFailureStage;
}): DeepSeekAdvisorDiagnostic {
  return {
    event: "advisor.deepseek.diagnostic",
    model: input.model,
    endpointKind: input.endpointKind,
    triggered: input.triggered,
    upstreamResponded: input.upstreamResponded,
    httpStatus: input.httpStatus,
    durationMs: Number.isFinite(input.durationMs)
      ? Math.round(Math.max(0, input.durationMs))
      : 0,
    structurePassed: input.structurePassed,
    failureStage: input.failureStage,
  };
}

export function logDeepSeekAdvisorDiagnostic(
  diagnostic: DeepSeekAdvisorDiagnostic,
): void {
  try {
    diagnosticLogger.info(diagnostic);
  } catch {
    // Diagnostics must never change advisor behavior.
  }
}

export function isDeepSeekAdvisorEnabled(input: {
  projectId: string;
  scenario: InstallationScenario;
  env?: NodeJS.ProcessEnv;
}): boolean {
  const env = input.env ?? process.env;
  // 本地开发与隔离预览 runner（Next dev + FILE_ACCESS_MODE=test）都使用
  // 非生产环境；生产构建/启动固定为 production，一律拒绝。
  if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test") {
    return false;
  }
  if (input.scenario !== "OLD_BUILDING_ADDITION") {
    return false;
  }
  const target = resolveDeepSeekAdvisorTarget({
    endpoint: env.DEEPSEEK_ADVISOR_ENDPOINT,
    officialApiKey: env.DEEPSEEK_PREVIEW_API_KEY,
    loopbackApiKey: env.DEEPSEEK_ADVISOR_LOOPBACK_API_KEY,
    allowLoopback: env.DEEPSEEK_ADVISOR_ALLOW_LOOPBACK === "true",
  });
  if (target.kind === "REJECTED") {
    return false;
  }
  if (env.DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING === "true") {
    return true;
  }
  const allowlist = (env.DEEPSEEK_ADVISOR_DEMO_PROJECT_ID ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  return allowlist.includes(input.projectId);
}

function ordinaryFieldSnapshot(
  requirement: RequirementDraft,
): Record<string, unknown> {
  const snapshot: Record<string, unknown> = {};
  for (const key of ordinaryFieldKeys) {
    const value = requirement[key];
    if (value !== undefined) {
      snapshot[key] = value;
    }
  }
  return snapshot;
}

function buildAnswerText(input: {
  assistantMessage: string;
  clarifications: RequirementMissingFieldKey[];
  missingFields: RequirementMissingFieldKey[];
}): string {
  const lines = [input.assistantMessage];
  if (input.clarifications.length > 0) {
    lines.push(
      `以下字段需要你核对：${getMissingFieldLabels(input.clarifications).join("、")}。请使用明确陈述或在表单中补充。`,
    );
  }
  const nextField = input.missingFields[0];
  if (nextField) {
    lines.push(
      `为了继续，请补充：${getMissingFieldQuestions([nextField])[0] ?? nextField}`,
    );
  } else if (input.clarifications.length === 0) {
    lines.push("需求信息已基本齐全，请核对结构化需求并确认。");
  }
  lines.push(
    "以上内容由真实模型（DeepSeek）按 DEMO_MOCK 合成对话整理，仅用于初步沟通，不替代现场勘察、专业审核或正式报价。",
  );
  return lines.join("\n");
}

export async function requestDeepSeekAdvisorTurn(
  input: DeepSeekAdvisorTurnInput,
): Promise<DeepSeekAdvisorTurnResult> {
  const model = input.model?.trim() || DEEPSEEK_ADVISOR_DEFAULT_MODEL;
  const target = resolveDeepSeekAdvisorTarget({
    endpoint: input.endpoint,
    officialApiKey: input.apiKey,
    loopbackApiKey: input.loopbackApiKey,
    allowLoopback: input.allowLoopback,
  });
  const endpointKind: "OFFICIAL" | "LOOPBACK" | "REJECTED" =
    target.kind === "REJECTED" ? "REJECTED" : target.kind;
  const endpoint = target.kind === "REJECTED" ? "" : target.endpoint;
  const startedAt = performance.now();
  const finish = (
    reply: AdvisorReply | null,
    failureStage: DeepSeekAdvisorFailureStage,
    extra?: { upstreamResponded?: boolean; httpStatus?: number | null },
  ): DeepSeekAdvisorTurnResult => {
    const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
    const diagnostic = buildDiagnostic({
      model,
      endpointKind,
      triggered: true,
      upstreamResponded: extra?.upstreamResponded === true,
      httpStatus:
        typeof extra?.httpStatus === "number" ? extra.httpStatus : null,
      durationMs,
      structurePassed: reply !== null,
      failureStage,
    });
    logDeepSeekAdvisorDiagnostic(diagnostic);
    return { reply, diagnostic };
  };

  if (target.kind === "REJECTED") {
    const stage: DeepSeekAdvisorFailureStage =
      target.reason === "OFFICIAL_KEY_MISSING"
        ? "SKIPPED_MISSING_KEY"
        : target.reason.startsWith("LOOPBACK_")
          ? "LOOPBACK_KEY_REJECTED"
          : "ENDPOINT_REJECTED";
    return finish(null, stage);
  }
  const apiKey = target.apiKey;
  if (input.scenario !== "OLD_BUILDING_ADDITION") {
    return finish(null, "SKIPPED_SCENARIO_UNSUPPORTED");
  }

  const missingBeforeTurn = deriveMissingRequirementFields(
    input.scenario,
    input.currentRequirement,
  );
  const request = input.request ?? fetch;
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let upstreamResponded = false;
  let httpStatus: number | null = null;
  try {
    const response = await request(
      endpoint,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        redirect: "error",
        signal,
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: "json_object" },
          max_tokens: 600,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            {
              role: "user",
              content: JSON.stringify({
                dataClassification: "DEMO_MOCK",
                scenario: input.scenario,
                missingFields: missingBeforeTurn,
                currentRequirement: ordinaryFieldSnapshot(
                  input.currentRequirement,
                ),
                userMessage: input.userMessage,
              }),
            },
          ],
        }),
      },
    );
    upstreamResponded = true;
    httpStatus = response.status;
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return finish(null, "UPSTREAM_HTTP_ERROR", {
        upstreamResponded,
        httpStatus,
      });
    }

    let responseJson: unknown;
    try {
      responseJson = await response.json();
    } catch (error) {
      if (signal.aborted) {
        return finish(null, "TIMEOUT", { upstreamResponded, httpStatus });
      }
      return finish(
        null,
        error instanceof SyntaxError
          ? "RESPONSE_PARSE_ERROR"
          : "NETWORK_ERROR",
        { upstreamResponded, httpStatus },
      );
    }
    const completion = completionSchema.safeParse(responseJson);
    if (!completion.success) {
      return finish(null, "COMPLETION_SCHEMA_REJECTED", {
        upstreamResponded,
        httpStatus,
      });
    }
    const choice = completion.data.choices[0];
    if (!choice) {
      return finish(null, "COMPLETION_SCHEMA_REJECTED", {
        upstreamResponded,
        httpStatus,
      });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(choice.message.content);
    } catch {
      return finish(null, "PAYLOAD_PARSE_ERROR", {
        upstreamResponded,
        httpStatus,
      });
    }
    const envelope = envelopeSchema.safeParse(payload);
    if (!envelope.success) {
      return finish(null, "PAYLOAD_SCHEMA_REJECTED", {
        upstreamResponded,
        httpStatus,
      });
    }
    if (/[?？]/.test(envelope.data.assistantMessage)) {
      return finish(null, "SEMANTIC_VALIDATION_REJECTED", {
        upstreamResponded,
        httpStatus,
      });
    }

    const clarificationSet = new Set<RequirementMissingFieldKey>(
      envelope.data.clarifications,
    );
    const patch: Partial<RequirementDraft> = {
      ...envelope.data.patch,
    };
    for (const field of clarificationSet) {
      delete patch[field as OrdinaryFieldKey];
    }
    if (
      patch.budgetMin !== undefined &&
      patch.budgetMax !== undefined &&
      patch.budgetMin > patch.budgetMax
    ) {
      clarificationSet.add("budgetMin");
      clarificationSet.add("budgetMax");
      delete patch.budgetMin;
      delete patch.budgetMax;
    }
    const clears = [
      ...new Set(
        envelope.data.clears.filter(
          (field) => !clarificationSet.has(field),
        ),
      ),
    ];
    for (const field of clears) {
      delete patch[field];
    }

    const merged: RequirementDraft = {
      ...input.currentRequirement,
      ...patch,
    };
    for (const field of clears) {
      delete merged[field];
    }
    const missingFields = deriveMissingRequirementFields(
      input.scenario,
      merged,
    );
    const clarifications = [...clarificationSet];
    const reply: AdvisorReply = {
      answerText: buildAnswerText({
        assistantMessage: envelope.data.assistantMessage,
        clarifications,
        missingFields,
      }),
      requirementPatch: patch,
      requirementClears: clears,
      clarificationFields: clarifications,
      missingFields,
      nextQuestions: getMissingFieldQuestions(missingFields),
      provider: "REAL_PROVIDER",
      providerSource:
        endpointKind === "OFFICIAL"
          ? "DEEPSEEK_OFFICIAL"
          : "DEEPSEEK_LOOPBACK",
      requiresProfessionalReview: true,
    };
    return finish(reply, "PASSED", { upstreamResponded, httpStatus });
  } catch (error) {
    if (signal.aborted) {
      return finish(null, "TIMEOUT", { upstreamResponded, httpStatus });
    }
    return finish(
      null,
      error instanceof SyntaxError ? "RESPONSE_PARSE_ERROR" : "NETWORK_ERROR",
      { upstreamResponded, httpStatus },
    );
  }
}
