import type { QuoteResponseType } from "@elevator/contracts";

export const quoteResponseLabels = {
  INTERESTED: {
    label: "有意向",
    description: "希望继续了解当前报价",
    summary: "客户表示有意向",
    pending: "待处理",
  },
  CONTACT_REQUESTED: {
    label: "请销售联系",
    description: "请销售负责人联系我",
    summary: "客户请求销售联系",
    pending: "待联系",
  },
  ADJUSTMENT_REQUESTED: {
    label: "需要调整",
    description: "请销售核对当前报价并跟进调整需求",
    summary: "客户请求调整报价",
    pending: "待处理",
  },
} satisfies Record<QuoteResponseType, {
  label: string;
  description: string;
  summary: string;
  pending: string;
}>;
