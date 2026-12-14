import type {
  InstallationScenario,
  RequirementDraft,
  RequirementMissingFieldKey,
} from "@elevator/contracts";

import { deriveMissingRequirementFields } from "./missing-fields";

export interface AdvisorReply {
  answerText: string;
  requirementPatch: Partial<RequirementDraft>;
  requirementClears: RequirementMissingFieldKey[];
  clarificationFields: RequirementMissingFieldKey[];
  missingFields: RequirementMissingFieldKey[];
  nextQuestions: string[];
  provider: "MOCK";
  requiresProfessionalReview: true;
}

export interface MockAdvisorInput {
  installationScenario: InstallationScenario;
  currentRequirement: Partial<RequirementDraft>;
  userMessage: string;
}

function parseChineseNumber(value: string): number | undefined {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : undefined;
}

interface Observation<T> {
  value?: T;
  clear?: boolean;
  conflict?: boolean;
}

type ClauseIntent =
  | "STATEMENT"
  | "WITHDRAWAL"
  | "QUESTION"
  | "UNCERTAIN";

interface ParsedClause {
  text: string;
  intent: ClauseIntent;
  isConditional: boolean;
}

const negativePattern =
  /(?:不允许|不可以|不可行|不支持|不能|无法|禁止|没有|暂无)/;
const positivePattern =
  /(?:允许|可以|可行|支持|能够|已有|有)/;
const questionPattern =
  /[?？]|(?:吗|呢|么)\s*$/;
const interrogativePattern =
  /(?:能不能|有没有|是否|能否|可不可以|可否)/;
const explicitUncertaintyPattern =
  /(?:不确定|待确认|不清楚|不知道|未确认|还说不好|暂未确定)/;
const explicitWithdrawalPattern =
  /(?:不确定了|改回待确认|改为待确认|撤回(?:该|此)?(?:答案|信息)?|清除(?:该|此)?(?:答案|信息))/;
const negatedWithdrawalPattern =
  /(?:不|不能|无法|不可|不得|不要|别|无需|不必|没有|未|并未|暂不)\s*(?:再|需要|要|打算|准备|进行)?\s*(?:撤回|清除)/;
const budgetSubjectPattern =
  /(?:预算|费用|价格|成本|金额)/;
const conditionalPattern =
  /(?:如果|若|假如|假设|要是|万一|一旦|倘若|若是|前提是|条件是|的话)/;
const choiceQuestionPattern = /(?:还是|或者|或是|抑或)/;
const clauseDelimiterPattern =
  /([，,。；;！!\n?？]|但|并且|而且|同时|另外)/;
const sentenceBoundaryPattern = /^[。；;！!\n?？]$/;

function classifyClauseIntent(
  text: string,
  endsWithQuestion: boolean,
): ClauseIntent {
  const hasQuestionForm =
    endsWithQuestion ||
    questionPattern.test(text) ||
    interrogativePattern.test(text);
  const hasExplicitUncertainty =
    explicitUncertaintyPattern.test(text);
  const hasExplicitWithdrawal =
    explicitWithdrawalPattern.test(text) &&
    !negatedWithdrawalPattern.test(text);
  const hasCandidateValue =
    /\d+(?:\.\d+)?\s*(?:万|万元|元)/.test(text);
  if (hasQuestionForm) {
    return hasExplicitUncertainty && hasCandidateValue
      ? "UNCERTAIN"
      : "QUESTION";
  }
  if (hasExplicitWithdrawal) {
    return "WITHDRAWAL";
  }
  if (hasExplicitUncertainty) {
    return "UNCERTAIN";
  }
  return "STATEMENT";
}

function splitClauses(message: string): ParsedClause[] {
  const parts = message.split(clauseDelimiterPattern);
  const clauses: ParsedClause[] = [];
  let buffer = "";
  let sentenceIsConditional = false;
  let sentenceStartIndex = 0;

  const flush = (endsWithQuestion: boolean): void => {
    const text = buffer.trim();
    buffer = "";
    if (!text) {
      return;
    }
    const clauseIsConditional = conditionalPattern.test(text);
    const intent = classifyClauseIntent(
      text,
      endsWithQuestion,
    );
    clauses.push({
      text,
      intent,
      isConditional:
        sentenceIsConditional || clauseIsConditional,
    });
    sentenceIsConditional =
      sentenceIsConditional || clauseIsConditional;
    const previousIndex = clauses.length - 2;
    if (
      (intent === "QUESTION" || intent === "UNCERTAIN") &&
      choiceQuestionPattern.test(text) &&
      previousIndex >= sentenceStartIndex
    ) {
      const previousClause = clauses[previousIndex];
      if (previousClause) {
        previousClause.intent = "QUESTION";
      }
    }
  };

  for (const part of parts) {
    if (!part) {
      continue;
    }
    if (clauseDelimiterPattern.test(part)) {
      const isQuestion = part === "?" || part === "？";
      flush(isQuestion);
      if (sentenceBoundaryPattern.test(part)) {
        sentenceIsConditional = false;
        sentenceStartIndex = clauses.length;
      }
      continue;
    }
    buffer += part;
  }
  flush(false);
  return clauses;
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function isBareShortAnswer(message: string): boolean {
  if (questionPattern.test(message)) {
    return false;
  }
  const normalized = message
    .replace(/[。.!！?？\s]/g, "")
    .trim();
  return /^(?:可以|不可以|允许|不允许|不可行|可行|是|不是|没有|有|暂无|不确定|待确认|不清楚|不知道|支持|不支持|不行|行)$/.test(
    normalized,
  );
}

function observeExternal(
  clauses: readonly ParsedClause[],
  current: Partial<RequirementDraft>,
  wholeMessage: string,
): Observation<boolean> {
  const externalPermissionStatement =
    /(?:外装(?:是否|能不能|可不可以)?\s*(?:允许|可以|可行|支持|不允许|不可以|不可行|不支持|不能|无法|禁止)|(?:不允许|禁止|不能|无法|不支持)(?:设置|采用)?外装)/;
  let externalClauses = clauses
    .filter(
      (clause) =>
        !clause.isConditional &&
        /外装/.test(clause.text) &&
        (clause.intent === "STATEMENT" ||
          clause.intent === "WITHDRAWAL"),
    )
    .filter(
      (clause) =>
        !(
          budgetSubjectPattern.test(clause.text) &&
          !externalPermissionStatement.test(clause.text)
        ),
    );
  if (
    externalClauses.length === 0 &&
    current.missingFields?.length === 1 &&
    current.missingFields[0] === "externalInstallationAllowed" &&
    isBareShortAnswer(wholeMessage)
  ) {
    externalClauses = [
      {
        text: wholeMessage,
        intent: classifyClauseIntent(wholeMessage, false),
        isConditional: false,
      },
    ];
  }
  if (externalClauses.length === 0) {
    return {};
  }

  const values: boolean[] = [];
  for (const clause of externalClauses) {
    if (clause.intent === "WITHDRAWAL") {
      continue;
    }
    const negative = negativePattern.test(clause.text);
    const positive = positivePattern.test(
      clause.text.replace(negativePattern, ""),
    );
    if (negative && positive) {
      return { conflict: true, clear: true };
    }
    if (negative) {
      values.push(false);
    } else if (positive) {
      values.push(true);
    }
  }
  if (new Set(values).size > 1) {
    return { conflict: true, clear: true };
  }
  if (
    externalClauses.some(
      (clause) => clause.intent === "WITHDRAWAL",
    )
  ) {
    return values.length > 0
      ? { conflict: true, clear: true }
      : { clear: true };
  }
  return values.length > 0 ? { value: values[0] } : {};
}

function observeBudget(
  clauses: readonly ParsedClause[],
): {
  budgetMin?: Observation<number>;
  budgetMax?: Observation<number>;
} {
  const budgetClauses = clauses
    .filter(
      (clause) =>
        !clause.isConditional &&
        /预算/.test(clause.text) &&
        (clause.intent === "STATEMENT" ||
          clause.intent === "WITHDRAWAL"),
    );
  if (budgetClauses.length === 0) {
    return {};
  }

  const minimumValues: number[] = [];
  const maximumValues: number[] = [];
  let withdrawMinimum = false;
  let withdrawMaximum = false;
  for (const clause of budgetClauses) {
    if (clause.intent === "WITHDRAWAL") {
      const mentionsMinimum = /(?:下限|最低|最小)/.test(
        clause.text,
      );
      const mentionsMaximum = /(?:上限|最高|最大)/.test(
        clause.text,
      );
      if (mentionsMinimum || mentionsMaximum) {
        withdrawMinimum ||= mentionsMinimum;
        withdrawMaximum ||= mentionsMaximum;
      } else {
        withdrawMinimum = true;
        withdrawMaximum = true;
      }
      continue;
    }
    const range = clause.text.match(
      /(\d+(?:\.\d+)?)\s*[-至到]\s*(\d+(?:\.\d+)?)\s*万/,
    );
    if (range?.[1] && range[2]) {
      const minimum = parseChineseNumber(range[1]);
      const maximum = parseChineseNumber(range[2]);
      if (minimum !== undefined) {
        minimumValues.push(Math.round(minimum * 10_000));
      }
      if (maximum !== undefined) {
        maximumValues.push(Math.round(maximum * 10_000));
      }
      continue;
    }

    const amount = clause.text.match(
      /(?:预算[^0-9]{0,8})?(\d+(?:\.\d+)?)\s*万/,
    );
    const parsed = amount?.[1]
      ? parseChineseNumber(amount[1])
      : undefined;
    if (parsed === undefined) {
      continue;
    }
    const amountInYuan = Math.round(parsed * 10_000);
    if (/(?:至少|不低于|起|下限)/.test(clause.text)) {
      minimumValues.push(amountInYuan);
    } else {
      maximumValues.push(amountInYuan);
    }
  }

  const minimumConflict = new Set(minimumValues).size > 1;
  const maximumConflict = new Set(maximumValues).size > 1;
  const budgetMin = withdrawMinimum
    ? minimumValues.length > 0
      ? { conflict: true, clear: true }
      : { clear: true }
    : minimumConflict
      ? { conflict: true, clear: true }
      : minimumValues[0] !== undefined
        ? { value: minimumValues[0] }
        : undefined;
  const budgetMax = withdrawMaximum
    ? maximumValues.length > 0
      ? { conflict: true, clear: true }
      : { clear: true }
    : maximumConflict
      ? { conflict: true, clear: true }
      : maximumValues[0] !== undefined
        ? { value: maximumValues[0] }
        : undefined;
  return {
    budgetMin,
    budgetMax,
  };
}

type DrawingStatus =
  | "NONE"
  | "AVAILABLE_NOT_ANALYZED"
  | "ANALYSIS_UNAVAILABLE";

function observeDrawing(
  clauses: readonly ParsedClause[],
  current: Partial<RequirementDraft>,
  wholeMessage: string,
): Observation<DrawingStatus> {
  const usesUniqueDrawingContext =
    !clauses.some((clause) => /图纸/.test(clause.text)) &&
    current.missingFields?.length === 1 &&
    current.missingFields[0] === "drawingStatus" &&
    isBareShortAnswer(wholeMessage);
  let drawingClauses = clauses
    .filter(
      (clause) =>
        /图纸/.test(clause.text) &&
        (clause.intent === "STATEMENT" ||
          clause.intent === "WITHDRAWAL"),
    );
  if (
    drawingClauses.length === 0 &&
    usesUniqueDrawingContext
  ) {
    drawingClauses = [
      {
        text: wholeMessage,
        intent: classifyClauseIntent(wholeMessage, false),
        isConditional: false,
      },
    ];
  }
  if (drawingClauses.length === 0) {
    return {};
  }

  const statuses: DrawingStatus[] = [];
  for (const clause of drawingClauses) {
    if (clause.intent === "WITHDRAWAL") {
      continue;
    }
    if (/(?:解析暂不可用|解析不可用)/.test(clause.text)) {
      statuses.push("ANALYSIS_UNAVAILABLE");
    } else if (
      /(?:没有图纸|暂无图纸|无图纸|图纸没有)/.test(
        clause.text,
      ) ||
      (usesUniqueDrawingContext &&
        /^(?:没有|暂无|无|无图纸)$/.test(clause.text.trim()))
    ) {
      statuses.push("NONE");
    } else if (
      /(?:有图纸|已有图纸)/.test(clause.text) ||
      (usesUniqueDrawingContext &&
        /^(?:有|已有)$/.test(clause.text.trim()))
    ) {
      statuses.push("AVAILABLE_NOT_ANALYZED");
    }
  }
  if (new Set(statuses).size > 1) {
    return { conflict: true, clear: true };
  }
  if (
    drawingClauses.some(
      (clause) => clause.intent === "WITHDRAWAL",
    )
  ) {
    return statuses.length > 0
      ? { conflict: true, clear: true }
      : { clear: true };
  }
  return statuses.length > 0 ? { value: statuses[0] } : {};
}

function observeNumber(
  message: string,
  pattern: RegExp,
): Observation<number> {
  const values = [...message.matchAll(pattern)]
    .map((match) => parseChineseNumber(match[1] ?? ""))
    .filter((value): value is number => value !== undefined);
  const distinct = unique(values);
  if (distinct.length > 1) {
    return { conflict: true, clear: true };
  }
  return distinct[0] !== undefined ? { value: distinct[0] } : {};
}

function applyObservation<T>(
  field: RequirementMissingFieldKey,
  observation: Observation<T>,
  patch: Partial<RequirementDraft>,
  clears: RequirementMissingFieldKey[],
  clarifications: RequirementMissingFieldKey[],
) {
  if (observation.conflict) {
    clears.push(field);
    clarifications.push(field);
  } else if (observation.clear) {
    clears.push(field);
  } else if (observation.value !== undefined) {
    (patch as Record<string, unknown>)[field] = observation.value;
  }
}

function extractRequirementObservations(input: MockAdvisorInput): {
  patch: Partial<RequirementDraft>;
  clears: RequirementMissingFieldKey[];
  clarifications: RequirementMissingFieldKey[];
  ambiguousQuestion: boolean;
} {
  const message = input.userMessage;
  const clauses = splitClauses(message);
  const statementClauses = clauses.filter(
    (clause) => clause.intent === "STATEMENT",
  );
  const actionableClauses = clauses.filter(
    (clause) =>
      clause.intent === "STATEMENT" ||
      clause.intent === "WITHDRAWAL",
  );
  const clarificationClauses = clauses.filter(
    (clause) =>
      clause.intent === "QUESTION" ||
      clause.intent === "UNCERTAIN",
  );
  const declarativeMessage = statementClauses
    .map((clause) => clause.text)
    .join("；");
  const patch: Partial<RequirementDraft> = {
    installationScenario: input.installationScenario,
  };
  const clears: RequirementMissingFieldKey[] = [];
  const clarifications: RequirementMissingFieldKey[] = [];
  if (
    clarificationClauses.some((clause) =>
      /外装/.test(clause.text),
    )
  ) {
    clarifications.push("externalInstallationAllowed");
  }
  if (
    clarificationClauses.some((clause) =>
      /预算/.test(clause.text),
    )
  ) {
    clarifications.push("budgetMax");
  }
  if (
    clarificationClauses.some((clause) =>
      /图纸/.test(clause.text),
    )
  ) {
    clarifications.push("drawingStatus");
  }
  const usage = statementClauses
    .map((clause) =>
      clause.text.match(/(住宅|办公|商业|酒店|医院|学校)/)?.[1],
    )
    .filter((value): value is string => value !== undefined);
  const distinctUsage = unique(usage);
  if (distinctUsage.length > 1) {
    clarifications.push("buildingUse");
    clears.push("buildingUse");
  } else if (distinctUsage[0]) {
    patch.buildingUse = distinctUsage[0];
  }

  applyObservation(
    "floorCount",
    observeNumber(declarativeMessage, /(\d+)\s*层/g),
    patch,
    clears,
    clarifications,
  );
  applyObservation(
    "floorHeight",
    observeNumber(
      declarativeMessage,
      /层高(?:约|大约)?\s*(\d+(?:\.\d+)?)\s*米/g,
    ),
    patch,
    clears,
    clarifications,
  );
  applyObservation(
    "buildingHeight",
    observeNumber(
      declarativeMessage,
      /(?:建筑高度|总高)(?:约|大约)?\s*(\d+(?:\.\d+)?)\s*米/g,
    ),
    patch,
    clears,
    clarifications,
  );
  const budget = observeBudget(actionableClauses);
  if (budget.budgetMin) {
    applyObservation(
      "budgetMin",
      budget.budgetMin,
      patch,
      clears,
      clarifications,
    );
  }
  if (budget.budgetMax) {
    applyObservation(
      "budgetMax",
      budget.budgetMax,
      patch,
      clears,
      clarifications,
    );
  }
  applyObservation(
    "externalInstallationAllowed",
    observeExternal(
      actionableClauses,
      input.currentRequirement,
      message,
    ),
    patch,
    clears,
    clarifications,
  );
  applyObservation(
    "drawingStatus",
    observeDrawing(
      actionableClauses,
      input.currentRequirement,
      message,
    ),
    patch,
    clears,
    clarifications,
  );

  if (input.installationScenario === "EXISTING_ELEVATOR_RENOVATION") {
    if (/(?:旧梯|原有电梯|现电梯)/.test(message)) {
      patch.existingElevatorDescription = message.slice(0, 2_000);
    }
    if (/(?:改造|更新|更换)/.test(message)) {
      patch.renovationGoal = message.slice(0, 2_000);
    }
  }

  return {
    patch,
    clears: unique(clears),
    clarifications: unique(clarifications),
    ambiguousQuestion: clarificationClauses.length > 0,
  };
}

const questions: Partial<Record<RequirementMissingFieldKey, string>> = {
  buildingUse: "这栋建筑主要用于住宅、办公、商业还是其他用途？",
  floorCount: "建筑大约有多少层？",
  buildingHeightOrFloorHeight: "每层层高或建筑总高度大约是多少？",
  budgetMax: "客户期望的设备与安装总预算范围大约是多少？",
  externalInstallationAllowed: "建筑外部是否允许设置井道或相关外装结构？",
  existingElevatorDescription: "现有电梯的载重、速度和已使用年限大概是什么情况？",
  drawingStatus: "是否有可用于初步分析的建筑或电梯图纸？",
};

const fieldLabels: Partial<
  Record<RequirementMissingFieldKey, string>
> = {
  buildingUse: "建筑用途",
  floorCount: "楼层数量",
  floorHeight: "层高",
  buildingHeight: "建筑总高",
  buildingHeightOrFloorHeight: "层高或建筑总高",
  budgetMin: "预算下限",
  budgetMax: "预算上限",
  externalInstallationAllowed: "是否允许外装",
  drawingStatus: "图纸状态",
};

export function getMissingFieldQuestions(
  missingFields: readonly RequirementMissingFieldKey[],
  limit = 3,
): string[] {
  return missingFields
    .slice(0, limit)
    .map((field) => questions[field] ?? field);
}

export class MockAIProvider {
  readonly kind = "MOCK" as const;

  async reply(input: MockAdvisorInput): Promise<AdvisorReply> {
    const extracted = extractRequirementObservations(input);
    const patch = extracted.patch;
    const currentAfterClears: Record<string, unknown> = {
      ...input.currentRequirement,
    };
    for (const field of extracted.clears) {
      delete currentAfterClears[field];
    }
    const merged = {
      ...currentAfterClears,
      ...patch,
      missingFields: [],
    };
    const detectedMissing = deriveMissingRequirementFields(
      input.installationScenario,
      merged,
    );
    const missing = unique(detectedMissing);
    const answeredCount =
      Object.keys(patch).length - 1 + extracted.clears.length;
    const acknowledgements =
      answeredCount > 0
        ? `已记录 ${answeredCount} 项需求信息。`
        : "我已收到，但还没有识别出新的结构化字段。";
    const limitation =
      "这是 Mock AI 的确定性演示回复，不代表真实模型判断。";
    const clarification =
      extracted.clarifications.length > 0
        ? `以下字段存在冲突、问题或无法可靠判断陈述意图：${extracted.clarifications
            .map((field) => fieldLabels[field] ?? field)
            .join("、")}。请使用明确陈述或在表单中补充。`
        : extracted.ambiguousQuestion
          ? "无法可靠判断陈述意图，请使用明确陈述或在表单中补充。"
          : "";
    const question = missing[0]
      ? `${clarification}为了继续，请补充：${questions[missing[0]] ?? missing[0]}`
      : `${clarification}需求信息已基本齐全，请核对结构化需求并确认。`;

    return {
      answerText: `${acknowledgements}${question}${limitation}`,
      requirementPatch: patch,
      requirementClears: extracted.clears,
      clarificationFields: extracted.clarifications,
      missingFields: missing,
      nextQuestions: getMissingFieldQuestions(missing),
      provider: "MOCK",
      requiresProfessionalReview: true,
    };
  }
}
