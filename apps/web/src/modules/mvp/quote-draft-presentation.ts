export type QuoteVersionStatus =
  | "DRAFT"
  | "INTERNAL_REVIEW_PENDING"
  | "INTERNAL_REVIEW_REJECTED"
  | "INTERNAL_REVIEW_APPROVED"
  | "SUPERSEDED";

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

export function formatMinorAsSignedYuan(value: number): string {
  if (value === 0) {
    return formatMinorAsYuan(0);
  }
  const amount = formatMinorAsYuan(Math.abs(value));
  return value > 0 ? `+${amount}` : `-${amount}`;
}

export function getQuoteDraftStatusPresentation(status: QuoteVersionStatus): {
  label: string;
  description: string;
  tone: "info" | "warning" | "neutral" | "success" | "danger";
} {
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
  if (status === "INTERNAL_REVIEW_REJECTED") {
    return {
      label: "内部审核退回",
      description: "审核原因已记录；销售可基于退回版本创建新草稿。",
      tone: "danger",
    };
  }
  if (status === "INTERNAL_REVIEW_APPROVED") {
    return {
      label: "内部审核通过",
      description: "版本已通过内部审核并锁定；客户仍不可见。",
      tone: "success",
    };
  }
  return {
    label: "草稿",
    description: "可继续修改；保存后会生成新版本。",
    tone: "info",
  };
}

export function isQuoteDraftEditable(status: QuoteVersionStatus): boolean {
  return status === "DRAFT" || status === "INTERNAL_REVIEW_REJECTED";
}

export function isQuoteDraftSubmittable(status: QuoteVersionStatus): boolean {
  return status === "DRAFT";
}
