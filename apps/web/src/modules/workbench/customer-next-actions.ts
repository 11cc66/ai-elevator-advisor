import type { CustomerQuoteResponse } from "@/modules/mvp/sales-command-claim";

import {
  getCustomerSalesProgressPresentation,
  type WorkbenchNextAction,
} from "./presentation";
import {
  resolveSalesHandoffSelection,
  type SelectionRunCandidate,
} from "./selection-consistency";

interface CustomerRequirement {
  id: string;
  status: string;
  missingFields: readonly string[];
}

interface CustomerHandoffProgress {
  progressState: string;
}

type CustomerQuoteState =
  | {
      state: "PUBLISHED";
      quote: {
        validUntil: Date;
        response: Pick<CustomerQuoteResponse, "handlingState"> | null;
      };
    }
  | {
      state: "NOT_PUBLISHED" | "UNAVAILABLE";
    };

interface CustomerAppointment {
  status: string;
  proposedAt: Date;
}

type CustomerChecklistState =
  | {
      state: "AVAILABLE";
      items: readonly { status: string }[];
    }
  | {
      state: "UNAVAILABLE";
    };

export interface CustomerProjectNextAction extends WorkbenchNextAction {
  href: string | null;
}

export function isCustomerAppointmentRespondable(input: {
  status: string | null | undefined;
  canRespond: boolean;
  handoffProgressState: string | null | undefined;
}): boolean {
  return (
    input.canRespond &&
    input.status === "PROPOSED" &&
    input.handoffProgressState !== "CLOSED"
  );
}

function waitingAction(
  id: string,
  label: string,
  description: string,
): CustomerProjectNextAction {
  return {
    id,
    label,
    description,
    target: "project",
    actionLabel: null,
    href: null,
  };
}

function advisorAction(input: {
  projectId: string;
  hasRequirement: boolean;
  hasMissingFields: boolean;
  selectionState: string;
}): CustomerProjectNextAction {
  let id = "customer-requirement-selection";
  let label = "继续完成需求与初步方案";
  let description =
    "请通过需求顾问补齐信息、确认当前需求并生成初步方案。";
  let actionLabel = "继续需求顾问";

  if (!input.hasRequirement) {
    id = "customer-start-requirement";
    label = "开始需求对话";
    description = "先通过需求顾问建立项目需求，再生成初步方案。";
    actionLabel = "开始需求对话";
  } else if (input.hasMissingFields) {
    id = "customer-complete-requirement";
    label = "补充需求信息";
    description = "补齐当前需求中的缺失项后，再提交客户确认。";
    actionLabel = "补充需求信息";
  } else if (input.selectionState === "REQUIREMENT_NOT_CONFIRMED") {
    id = "customer-confirm-requirement";
    label = "确认需求信息";
    description = "请确认当前需求版本，之后才能生成初步方案。";
    actionLabel = "确认需求信息";
  } else if (
    input.selectionState === "STALE" ||
    input.selectionState === "NOT_GENERATED"
  ) {
    id = "customer-generate-selection";
    label = "生成当前需求的初步方案";
    description = "当前需求还没有可继续使用的初步方案。";
    actionLabel = "生成初步方案";
  } else {
    id = "customer-recheck-selection";
    label = "核对需求与匹配条件";
    description =
      "当前选型记录尚未满足继续交接的条件，请重新核对。";
    actionLabel = "核对匹配条件";
  }

  return {
    id,
    label,
    description,
    target: "advisor",
    actionLabel,
    href: `/projects/${encodeURIComponent(input.projectId)}/advisor`,
  };
}

export function resolveCustomerProjectNextAction(input: {
  projectId: string;
  projectStatus: string;
  requirement: CustomerRequirement | null;
  selectionRuns: readonly SelectionRunCandidate[];
  currentHandoff: CustomerHandoffProgress | null;
  handoffProgressLoaded: boolean;
  quote: CustomerQuoteState;
  latestAppointment: CustomerAppointment | null;
  checklist: CustomerChecklistState | null;
  canUseAdvisor: boolean;
  canCreateHandoff: boolean;
  canRespondToQuote: boolean;
  canRespondToAppointment: boolean;
  now?: Date;
}): CustomerProjectNextAction {
  if (input.projectStatus === "ARCHIVED") {
    return waitingAction(
      "customer-archived",
      "项目已归档",
      "当前没有可执行操作；如需继续处理，请由工作人员核实恢复方式。",
    );
  }

  const selection = resolveSalesHandoffSelection(
    input.requirement,
    input.selectionRuns,
  );
  const hasMissingFields = Boolean(input.requirement?.missingFields.length);
  const selectionReady =
    Boolean(input.requirement) &&
    !hasMissingFields &&
    selection.isActionable;

  if (!selectionReady) {
    if (!input.canUseAdvisor) {
      return waitingAction(
        "customer-requirement-read-only",
        "等待工作人员继续处理",
        "当前需求或初步方案尚未完成；您的项目权限为只读。",
      );
    }
    return advisorAction({
      projectId: input.projectId,
      hasRequirement: Boolean(input.requirement),
      hasMissingFields,
      selectionState: selection.state,
    });
  }

  const now = input.now ?? new Date();
  const quoteActionable =
    input.quote.state === "PUBLISHED" &&
    Number.isFinite(input.quote.quote.validUntil.getTime()) &&
    input.quote.quote.validUntil.getTime() > now.getTime() &&
    input.quote.quote.response === null;

  const hasPendingChecklist =
    input.checklist?.state === "AVAILABLE" &&
    input.checklist.items.some((item) => item.status === "PENDING");

  if (!input.handoffProgressLoaded) {
    if (quoteActionable && input.canRespondToQuote) {
      return {
        id: "customer-respond-quote",
        label: "查看并回应报价",
        description: "当前已发布报价等待您的回应。",
        target: "project",
        actionLabel: "查看当前报价",
        href: "#published-quote",
      };
    }
    if (hasPendingChecklist) {
      return {
        id: "customer-review-checklist",
        label: "查看待补资料",
        description: "勘察资料清单中仍有待补项目。",
        target: "project",
        actionLabel: "查看待补资料",
        href: "#survey-checklist",
      };
    }
    return waitingAction(
      "customer-handoff-read-only",
      "等待工作人员继续处理",
      "销售交接进度未在当前权限内加载；当前没有可由您独立完成的报价或资料操作。",
    );
  }

  const hasCurrentHandoff =
    input.currentHandoff !== null &&
    input.currentHandoff.progressState !== "NONE";
  if (!hasCurrentHandoff) {
    if (!input.canCreateHandoff) {
      return waitingAction(
        "customer-handoff-read-only",
        "等待工作人员继续处理",
        "当前需求与初步方案已就绪，您的项目权限为只读。",
      );
    }
    return {
      id: "customer-submit-handoff",
      label: "提交销售交接",
      description:
        "当前需求与初步方案已就绪，可提交销售团队继续跟进。",
      target: "project",
      actionLabel: "填写销售交接",
      href: "#sales-handoff",
    };
  }

  if (
    isCustomerAppointmentRespondable({
      status: input.latestAppointment?.status,
      canRespond: input.canRespondToAppointment,
      handoffProgressState: input.currentHandoff?.progressState,
    })
  ) {
    return {
      id: "customer-confirm-appointment",
      label: "确认勘察预约",
      description: "销售已提出勘察时间，请确认或请求改期。",
      target: "project",
      actionLabel: "查看并回应预约",
      href: "#survey-appointment",
    };
  }

  if (quoteActionable && input.canRespondToQuote) {
    return {
      id: "customer-respond-quote",
      label: "查看并回应报价",
      description: "当前已发布报价等待您的回应。",
      target: "project",
      actionLabel: "查看当前报价",
      href: "#published-quote",
    };
  }

  if (hasPendingChecklist) {
    return {
      id: "customer-review-checklist",
      label: "查看待补资料",
      description: "勘察资料清单中仍有待补项目。",
      target: "project",
      actionLabel: "查看待补资料",
      href: "#survey-checklist",
    };
  }

  const quoteResponse =
    input.quote.state === "PUBLISHED" ? input.quote.quote.response : null;
  if (quoteResponse && input.currentHandoff?.progressState !== "CLOSED") {
    const handled = quoteResponse.handlingState === "HANDLED";
    return {
      id: handled
        ? "customer-quote-response-handled"
        : "customer-quote-response-pending",
      label: handled ? "销售已登记报价跟进" : "报价回应已提交",
      description: handled
        ? "销售已登记本次报价回应的跟进结果。"
        : "已收到您对当前报价的回应，正在等待销售跟进。",
      target: "project",
      actionLabel: "查看当前报价",
      href: "#published-quote",
    };
  }

  const progress = input.currentHandoff
    ? getCustomerSalesProgressPresentation(
        input.currentHandoff.progressState,
      )
    : null;
  return waitingAction(
    "customer-waiting",
    progress?.label ?? "暂无需要您处理的事项",
    progress?.description ??
      "当前没有需要您操作的事项，销售团队会继续处理后续步骤。",
  );
}
