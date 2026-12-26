export type AdvisorChatAttachmentStatus =
  | "UPLOADING"
  | "RECOGNIZING"
  | "PENDING_REVIEW"
  | "REVIEWED"
  | "PROFESSIONAL_PENDING"
  | "NEEDS_MANUAL"
  | "FAILED";

export interface AdvisorChatAttachment {
  fileId: string;
  displayName: string;
  createdAt: string;
  status: Exclude<AdvisorChatAttachmentStatus, "UPLOADING">;
  extractionHref: string | null;
  detailHref: string;
  pendingFieldCount: number;
}

export interface AdvisorChatAttachmentStatusPresentation {
  label: string;
  badgeClass: string;
  hint: string | null;
}

const STATUS_PRESENTATION: Record<
  AdvisorChatAttachmentStatus,
  AdvisorChatAttachmentStatusPresentation
> = {
  UPLOADING: {
    label: "上传中",
    badgeClass: "bg-slate-100 text-slate-600",
    hint: null,
  },
  RECOGNIZING: {
    label: "识别中",
    badgeClass: "bg-cyan-50 text-cyan-800",
    hint: "后台识别中，你可以继续和顾问对话。",
  },
  PENDING_REVIEW: {
    label: "待核对",
    badgeClass: "bg-cyan-100 text-cyan-900",
    hint: "识别完成，请打开识别结果逐项确认或修正。",
  },
  REVIEWED: {
    label: "已核对",
    badgeClass: "bg-slate-100 text-slate-700",
    hint: null,
  },
  PROFESSIONAL_PENDING: {
    label: "待专业核实",
    badgeClass: "bg-slate-100 text-slate-700",
    hint: "普通字段无需确认，专业尺寸仍待专业人员现场核实。",
  },
  NEEDS_MANUAL: {
    label: "需手动补充",
    badgeClass: "bg-slate-100 text-slate-700",
    hint: "没有识别到可用字段，请在下方补充说明，或重新上传更清晰的资料。",
  },
  FAILED: {
    label: "失败",
    badgeClass: "bg-red-50 text-red-700",
    hint: "上传或识别失败，请在下方手动补充说明，或重新上传。",
  },
};

export function getAdvisorChatAttachmentStatusPresentation(
  status: AdvisorChatAttachmentStatus,
): AdvisorChatAttachmentStatusPresentation {
  return STATUS_PRESENTATION[status];
}
