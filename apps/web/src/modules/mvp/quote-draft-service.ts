import type { QuoteDraftSaveInput } from "@elevator/contracts";

import { AppError } from "@/server/http/errors";

import {
  executeQuoteDraftReadCommand,
  executeQuoteDraftSaveCommand,
  executeQuoteDraftSubmitCommand,
  type QuoteDraftSaveCommandResult,
  type QuoteDraftSubmitCommandResult,
  type QuoteDraftView,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "./sales-command-claim";
import { QuoteDraftValidationError } from "./quote-draft";

function mapQuoteValidationError(error: unknown): never {
  if (error instanceof QuoteDraftValidationError) {
    throw new AppError("QUOTE_DRAFT_INVALID", error.message, 400);
  }
  throw error;
}

export async function loadSalesQuoteDraft(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  config: SalesCommandSigningConfig;
}): Promise<QuoteDraftView | null> {
  return executeQuoteDraftReadCommand(input);
}

export async function saveSalesQuoteDraft(input: {
  identity: SalesCommandIdentity;
  data: QuoteDraftSaveInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteDraftSaveCommandResult> {
  try {
    return await executeQuoteDraftSaveCommand({
      ...input,
      projectId: input.data.projectId,
      handoffId: input.data.handoffId,
    });
  } catch (error) {
    mapQuoteValidationError(error);
  }
}

export async function submitSalesQuoteDraft(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  versionId: string;
  config: SalesCommandSigningConfig;
}): Promise<QuoteDraftSubmitCommandResult> {
  return executeQuoteDraftSubmitCommand(input);
}

export function formatMinorAsYuanInput(value: number): string {
  return (value / 100).toFixed(2);
}

export function formatMinorAsYuan(value: number): string {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency: "CNY",
    minimumFractionDigits: 2,
  }).format(value / 100);
}

export function getQuoteDraftStatusPresentation(
  status: "DRAFT" | "INTERNAL_REVIEW_PENDING" | "SUPERSEDED",
): { label: string; description: string; tone: "info" | "warning" | "neutral" } {
  if (status === "INTERNAL_REVIEW_PENDING") {
    return {
      label: "内部审核中",
      description: "草稿已锁定并提交内部审核；客户不可见。",
      tone: "warning",
    };
  }
  if (status === "SUPERSEDED") {
    return {
      label: "历史版本",
      description: "该版本已被后续草稿替代。",
      tone: "neutral",
    };
  }
  return {
    label: "草稿",
    description: "可继续修改；保存后会生成新版本。",
    tone: "info",
  };
}

