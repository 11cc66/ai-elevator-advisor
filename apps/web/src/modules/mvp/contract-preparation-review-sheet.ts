import type { BadgeTone } from "@/modules/workbench/presentation";

import type {
  ContractPreparationReviewChecklistState,
  ContractPreparationReviewContextState,
  ContractPreparationReviewDecision,
} from "./sales-command-claim";

export type ContractPreparationReviewSheetStatusKey =
  | "USABLE"
  | "NEEDS_REREVIEW"
  | "PENDING_REVIEW"
  | "HISTORICAL"
  | "HISTORICAL_CLOSED";

export interface ContractPreparationReviewSheetStatus {
  key: ContractPreparationReviewSheetStatusKey;
  usable: boolean;
  label:
    | "可用于合同准备"
    | "需重新复核"
    | "待内部复核"
    | "历史记录";
  tone: BadgeTone;
  detail: string;
}

export function deriveContractPreparationReviewSheetStatus(input: {
  decision: ContractPreparationReviewDecision | null;
  checklistState: ContractPreparationReviewChecklistState;
  contextState: ContractPreparationReviewContextState;
}): ContractPreparationReviewSheetStatus {
  if (input.contextState === "CLOSED") {
    return {
      key: "HISTORICAL_CLOSED",
      usable: false,
      label: "历史记录",
      tone: "neutral",
      detail:
        "交接已关闭。本核对单仅用于追溯原提交、清单快照与复核记录，不能用于当前合同准备。",
    };
  }
  if (input.contextState === "HISTORICAL") {
    return {
      key: "HISTORICAL",
      usable: false,
      label: "历史记录",
      tone: "neutral",
      detail:
        "报价已换版或上下文已变化。本核对单仅用于追溯历史快照，当前报价需重新核对并完成复核。",
    };
  }
  if (
    input.decision === "APPROVED" &&
    input.checklistState === "MATCHED"
  ) {
    return {
      key: "USABLE",
      usable: true,
      label: "可用于合同准备",
      tone: "success",
      detail:
        "独立复核已通过，清单快照与当前记录一致，且报价仍为当前版本。可作为内部合同准备核对依据，不构成正式合同、工程适配结论、签约或付款依据。",
    };
  }
  if (input.checklistState === "CHANGED") {
    return {
      key: "NEEDS_REREVIEW",
      usable: false,
      label: "需重新复核",
      tone: "warning",
      detail:
        "清单状态或内部说明在提交后已变化，原复核结果不再适用于当前记录。请重新核对并提交内部复核。",
    };
  }
  if (input.decision === "RETURNED") {
    return {
      key: "NEEDS_REREVIEW",
      usable: false,
      label: "需重新复核",
      tone: "danger",
      detail:
        "独立复核已退回。请根据复核说明补充后重新提交复核；当前记录不能用于合同准备。",
    };
  }
  return {
    key: "PENDING_REVIEW",
    usable: false,
    label: "待内部复核",
    tone: "warning",
    detail:
      "独立复核尚未通过，本核对单仅用于查看提交内容，不能用于合同准备。",
  };
}
