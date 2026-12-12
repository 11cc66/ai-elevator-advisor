import type {
  CustomerSurveyDocumentReviewStatus,
  SurveyDocumentReviewStatus,
} from "./sales-command-claim";

type PresentationTone = "neutral" | "info" | "warning" | "success" | "danger";

export function getSurveyDocumentReviewStatusPresentation(
  status: SurveyDocumentReviewStatus,
): { label: string; tone: PresentationTone; description: string } {
  if (status === "PENDING_REVIEW") {
    return {
      label: "待审核",
      tone: "warning",
      description: "销售已提交资料完整性审核，审核人员尚未作出决定。",
    };
  }
  if (status === "RETURNED") {
    return {
      label: "待补充",
      tone: "danger",
      description: "审核人员要求补充资料，销售补充后可重新送审。",
    };
  }
  return {
    label: "资料齐全",
    tone: "success",
    description: "审核人员已确认本次送审资料齐全。",
  };
}

export function getCustomerSurveyDocumentReviewPresentation(
  status: CustomerSurveyDocumentReviewStatus,
): { label: string; tone: PresentationTone; description: string } {
  if (status === "PENDING_REVIEW") {
    return {
      label: "待审核",
      tone: "warning",
      description: "资料已提交完整性审核，尚未形成审核结论。",
    };
  }
  if (status === "SUPPLEMENT_REQUIRED") {
    return {
      label: "待补充",
      tone: "danger",
      description: "审核人员要求补充资料，请按公开要求继续准备。",
    };
  }
  if (status === "COMPLETE") {
    return {
      label: "资料齐全",
      tone: "success",
      description: "审核人员已确认本次送审资料齐全。",
    };
  }
  return {
    label: "尚未送审",
    tone: "neutral",
    description: "销售尚未提交资料完整性审核。",
  };
}
