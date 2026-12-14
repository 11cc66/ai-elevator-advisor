import {
  requirementDraftSchema,
  type InstallationScenario,
} from "@elevator/contracts";
import { z } from "zod";

import { deriveMissingRequirementFields } from "./missing-fields";

const syntheticScenario: InstallationScenario = "OLD_BUILDING_ADDITION";
const syntheticRequirement = {
  buildingUse: "住宅",
  floorCount: 8,
  floorHeight: 3,
  externalInstallationAllowed: true,
};
const syntheticMissingFields = deriveMissingRequirementFields(
  syntheticScenario,
  syntheticRequirement,
);
const syntheticBudgetMaxSchema = requirementDraftSchema.shape.budgetMax
  .unwrap()
  .positive();

const uncertainBudgetPattern =
  /(?:不确定|不一定|待定|还没(?:有)?定|没(?:有)?定下来|没定|还没想好|没想好|不知道|暂未确定|未确定|不能确定|无法确定|说不准|不好说|拿不准|可能|也许|或许|大概|大约|左右|差不多)/;
const questionPattern =
  /[?？]|(?:吗|呢|么)\s*$|能不能|有没有|是否|能否|可不可以|可否/;
const conditionalPattern =
  /(?:如果|假如|假设|要是|万一|一旦|倘若|若是|前提是|条件是)/;
const alternativePattern = /(?:还是|或者|或是|抑或)/;
const negatedBudgetPattern =
  /(?:不是|不要|不接受|不按|不采用|取消|撤回|清除|没有预算|不设预算)/;
const negatedAmountPattern =
  /(?:不可以|不能(?!超过|高于|超出)|不可(?!超过|高于|超出)|不要|不是|别)\s*(?:按|接受|采用|要|是)?\s*(?=\d|[一二两三四五六七八九十百千万])/;

export function isBudgetAnswerUndecided(answer: string): boolean {
  const normalized = answer.normalize("NFKC");
  return /(?:不确定|待定|还没(?:有)?定|没(?:有)?定下来|没定|还没想好|没想好|不知道|暂未确定|未确定|不能确定|无法确定)/.test(
    normalized,
  );
}

function isBudgetStatementUnsafe(answer: string): boolean {
  const normalized = answer.normalize("NFKC").trim();
  return (
    normalized.length === 0 ||
    uncertainBudgetPattern.test(normalized) ||
    questionPattern.test(normalized) ||
    conditionalPattern.test(normalized) ||
    alternativePattern.test(normalized) ||
    negatedBudgetPattern.test(normalized) ||
    negatedAmountPattern.test(normalized)
  );
}

function parseBudgetAmount(
  amount: string,
  unit?: string,
): number | undefined {
  const digits = "一二三四五六七八九";
  let value = Number(amount.replaceAll(",", ""));
  if (!unit) {
    return Number.isInteger(value) && value >= 10_000 ? value : undefined;
  }
  if (Number.isNaN(value)) {
    const [tens = "", ones] = amount.replaceAll("两", "二").split("十");
    const digit = (character: string) => digits.indexOf(character) + 1;
    value =
      ones === undefined
        ? digit(tens)
        : (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0);
  }
  const parsed = unit.startsWith("万")
    ? Math.round(value * 10_000)
    : value;
  return syntheticBudgetMaxSchema.safeParse(parsed).success
    ? parsed
    : undefined;
}

export function readShortBudgetMax(answer: string): number | undefined {
  const normalized = answer
    .normalize("NFKC")
    .trim()
    .replace(/[。.!！]+$/u, "")
    .trim();
  if (!normalized || isBudgetStatementUnsafe(normalized)) {
    return undefined;
  }
  const match = normalized.match(
    /^(?:(?:(?:设备和安装|设备与安装)(?:的)?总?预算|总预算|最高预算|预算(?:上限|最高)?)\s*)?(?:(?:可以|可|能)?\s*(?:按|控制在|不超过|不能超过|不超|不高于|最高|最多|上限(?:为|是)?)?\s*)?(?:就是|是|为|[:：])?\s*(?:人民币\s*)?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*(万元|万|元)?(?:人民币)?$/u,
  );
  const [, amount, unit] = match ?? [];
  return amount ? parseBudgetAmount(amount, unit) : undefined;
}

type BudgetAnswerStatus =
  | "provided"
  | "undecided"
  | "needs_clarification";

const replyInstructions = {
  provided:
    "用户已经明确提供预算上限。自然地确认已收到，并请用户核对页面单独显示的识别结果。用陈述句，不要继续追问。不要给出金额、型号、工程判断或建议。只用中文返回 JSON，形如 {\"reply\":\"你的回复\"}。",
  undecided:
    "用户明确表示预算还没定。回应这个情况，告知可以先保留待确认、确定后再补充。用陈述句，不要继续追问金额。不要给出金额、型号、工程判断或建议。只用中文返回 JSON，形如 {\"reply\":\"你的回复\"}。",
  needs_clarification:
    "答复里没有可确认的预算上限。请用一句中文礼貌问清设备加安装的最高预算，避免猜测。不要给出金额、型号、工程判断或建议。只用中文返回 JSON，形如 {\"reply\":\"你的回复\"}。",
} satisfies Record<BudgetAnswerStatus, string>;

const fallbackReplies = {
  provided: "收到，预算上限已识别。请核对页面显示的金额。",
  undecided: "明白，预算可以先留待确认，等确定后再补充。",
  needs_clarification:
    "目前还无法确定预算上限。方便明确一下设备和安装的最高预算吗？",
} satisfies Record<BudgetAnswerStatus, string>;

const completionSchema = z.object({
  choices: z.tuple([
    z.object({
      finish_reason: z.literal("stop"),
      message: z.object({
        role: z.literal("assistant"),
        content: z.string().trim().min(1).max(500),
      }),
    }),
  ]),
});
const contextualReplySchema = z.strictObject({
  reply: z
    .string()
    .trim()
    .min(4)
    .max(120)
    .regex(/^[\p{Script=Han}，、。；：？！ ?]+$/u)
    .refine(
      (text) => !/[零〇一二两三四五六七八九十百千]+[万亿元块]/.test(text),
    ),
});

const budgetAcknowledgementPattern =
  /(?:收到|记录|识别|明白|了解|好的|谢谢|确认)/;
const budgetDisplayReferencePattern =
  /(?:页面|显示|识别结果|金额|预算)/;
const unsafeCompletedReplyPattern =
  /(?:不确定|不准确|错误|无法|不清楚|不知道|不符|建议|型号|载重|速度|报价|价格)/;
const budgetSolicitationPattern =
  /(?:告知|提供|补充|说明|填写|输入|告诉我|报一下|再说|再告诉|再说明|再补充|请把|还需要|仍需|多少|几|什么)/;
const budgetClauseDelimiterPattern = /[，,。；;！!：:\n]+/u;
const standaloneAcknowledgementPattern =
  /^(?:好的|好|收到|明白|明白了|了解|知道了|谢谢|确认)$/u;
const budgetPageCheckPrefixPattern =
  /^(?:请|麻烦|建议)(?:您|你)?\s*(?:核对|查看|确认)/u;
const undecidedReplyPattern =
  /(?:待确认|未确定|不确定|先留|保留|确定后|之后再|稍后|不着急|不急)/;
const clarificationReplyPattern = /(?:预算|费用|成本|金额)/;

function normalizeBudgetReplyClause(clause: string): string {
  return clause.trim().replace(/^(?:并|同时|也|然后)\s*/u, "");
}

function isBudgetConfirmationClause(clause: string): boolean {
  return (
    clause.length <= 32 &&
    /预算/.test(clause) &&
    budgetAcknowledgementPattern.test(clause) &&
    !budgetSolicitationPattern.test(clause) &&
    !unsafeCompletedReplyPattern.test(clause)
  );
}

function isBudgetPageCheckClause(clause: string): boolean {
  const normalized = normalizeBudgetReplyClause(clause);
  return (
    normalized.length <= 36 &&
    budgetPageCheckPrefixPattern.test(normalized) &&
    budgetDisplayReferencePattern.test(normalized) &&
    !budgetSolicitationPattern.test(normalized) &&
    !unsafeCompletedReplyPattern.test(normalized)
  );
}

function isCompletedBudgetReply(text: string): boolean {
  if (/[?？]/.test(text) || text.length > 80) {
    return false;
  }
  const clauses = text
    .split(budgetClauseDelimiterPattern)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0);
  if (clauses.length < 2 || clauses.length > 3) {
    return false;
  }
  const finalClause = clauses.at(-1);
  if (!finalClause || !isBudgetPageCheckClause(finalClause)) {
    return false;
  }
  const preceding = clauses.slice(0, -1);
  const confirmations = preceding.filter(
    (clause) =>
      !standaloneAcknowledgementPattern.test(clause) &&
      isBudgetConfirmationClause(clause),
  );
  const acknowledgements = preceding.filter((clause) =>
    standaloneAcknowledgementPattern.test(clause),
  );
  return (
    confirmations.length === 1 &&
    acknowledgements.length <= 1 &&
    preceding.every(
      (clause) =>
        standaloneAcknowledgementPattern.test(clause) ||
        isBudgetConfirmationClause(clause),
    )
  );
}

type FallbackReason =
  | "disabled"
  | "missing_key"
  | "rate_limited"
  | "provider_error"
  | "invalid_response"
  | "unexpected_missing_fields"
  | "timeout";

export async function previewSyntheticAdvisorQuestion(
  config: {
    live: boolean;
    apiKey?: string;
    budgetStatus: BudgetAnswerStatus;
  },
  request: typeof fetch = fetch,
) {
  const { budgetStatus } = config;
  const contextMissingFields =
    budgetStatus === "provided" ? [] : syntheticMissingFields;
  function mockResult(reason: FallbackReason) {
    return {
      dataClassification: "DEMO_MOCK" as const,
      scenario: syntheticScenario,
      requirement: syntheticRequirement,
      missingFields: contextMissingFields,
      source: "MOCK" as const,
      reason,
      question: fallbackReplies[budgetStatus],
    };
  }

  if (!config.live) return mockResult("disabled");

  const apiKey = config.apiKey?.trim();
  if (!apiKey) return mockResult("missing_key");

  if (
    syntheticMissingFields.length !== 1 ||
    syntheticMissingFields[0] !== "budgetMax"
  ) {
    return mockResult("unexpected_missing_fields");
  }

  const signal = AbortSignal.timeout(8_000);
  try {
    const response = await request(
      "https://api.deepseek.com/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        redirect: "error",
        signal,
        body: JSON.stringify({
          model: "deepseek-flash",
          thinking: { type: "disabled" },
          response_format: { type: "json_object" },
          max_tokens: 128,
          messages: [
            { role: "system", content: replyInstructions[budgetStatus] },
            {
              role: "user",
              content: JSON.stringify({
                dataClassification: "DEMO_MOCK",
                scenario: syntheticScenario,
                missingFields: contextMissingFields,
                budgetStatus,
              }),
            },
          ],
        }),
      },
    );
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return mockResult(
        response.status === 429 ? "rate_limited" : "provider_error",
      );
    }

    const completion = completionSchema.safeParse(await response.json());
    if (!completion.success) return mockResult("invalid_response");

    let payload: unknown;
    try {
      payload = JSON.parse(completion.data.choices[0].message.content);
    } catch {
      return mockResult("invalid_response");
    }
    const result = contextualReplySchema.safeParse(payload);
    if (!result.success) return mockResult("invalid_response");

    const text = result.data.reply;
    const asksQuestion = /[？?]/.test(text);
    if (
      asksQuestion !== (budgetStatus === "needs_clarification") ||
      (budgetStatus === "provided" && !isCompletedBudgetReply(text)) ||
      (budgetStatus === "undecided" &&
        !undecidedReplyPattern.test(text)) ||
      (budgetStatus === "needs_clarification" &&
        !clarificationReplyPattern.test(text))
    ) {
      return mockResult("invalid_response");
    }

    return {
      dataClassification: "DEMO_MOCK" as const,
      scenario: syntheticScenario,
      requirement: syntheticRequirement,
      missingFields: contextMissingFields,
      source: "DEEPSEEK" as const,
      question: text,
    };
  } catch (error) {
    if (signal.aborted) return mockResult("timeout");
    return mockResult(
      error instanceof SyntaxError ? "invalid_response" : "provider_error",
    );
  }
}
