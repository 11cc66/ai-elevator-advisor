import type { CustomerProjectNextAction } from "./customer-next-actions";

export function selectionMatchesSurvey(
  run: { requirementId: string; status: string; inputSnapshot?: unknown } | null,
  requirement: { id: string; version: number } | null,
  report: { reportId: string | null; reportVersion: number | null; reportStatus: string | null } | null,
) {
  const snapshot = run?.inputSnapshot;
  return Boolean(run && requirement && run.requirementId === requirement.id &&
    run.status === "COMPLETED" && report?.reportId && report.reportStatus === "CONFIRMED" &&
    snapshot && typeof snapshot === "object" &&
    "selectionBasis" in snapshot && snapshot.selectionBasis === "POST_SURVEY" &&
    "requirementVersion" in snapshot && snapshot.requirementVersion === requirement.version &&
    "surveyReportId" in snapshot && snapshot.surveyReportId === report.reportId &&
    "surveyReportVersion" in snapshot && snapshot.surveyReportVersion === report.reportVersion);
}

export function resolveCustomerJourney(input: {
  projectId: string;
  archived: boolean;
  fallback: CustomerProjectNextAction;
  appointmentStatus?: string;
  hasCurrentHandoff: boolean;
  canArrangeAppointment?: boolean;
  survey: { reportStatus: string | null; verifiedMeasurements: readonly unknown[] } | null;
  postSurveySelection: boolean;
  quote: { validUntil: Date; confirmed: boolean; responsePending: boolean } | null;
  canConfirmQuote: boolean;
  currentContract: boolean;
  fulfillment: { stage: string; owner: string; next: string } | null;
  now?: Date;
}) {
  const create = (id: string, stage: string, owner: string, label: string, description: string,
    href: string | null = null, actionLabel: string | null = null) => ({
    stage, owner, action: { id, label, description, target: "project" as const, actionLabel, href },
  });
  const quoteHref = "#published-quote";
  if (input.archived) return { stage: "项目已归档", owner: "工作人员", action: input.fallback };
  if (input.currentContract) {
    const fulfillment = input.fulfillment;
    return create("customer-fulfillment", fulfillment?.stage ?? "合同已归档 · 待启动履约",
      fulfillment?.owner ?? "履约负责人", fulfillment?.next ?? "等待负责人启动工程履约",
      "当前报价对应的已签合同已发布。可查看工程进度、交付和售后记录。",
      `/projects/${encodeURIComponent(input.projectId)}/fulfillment`, "进入工程履约与售后");
  }
  if (input.quote) {
    if (input.quote.responsePending) return create("customer-quote-response-pending", "报价调整处理中", "销售", "跟进报价调整", "已收到您的回应，等待销售处理。", quoteHref, "查看当前报价");
    if (input.quote.confirmed) return create("customer-contract-pending", "等待合同归档", "销售", "归档当前报价对应的合同", "本版报价已确认，等待销售发布已签合同。", quoteHref, "查看已确认报价");
    if (!(input.quote.validUntil.getTime() > (input.now ?? new Date()).getTime())) {
      return create("customer-quote-expired", "报价已过期", "销售", "等待更新报价", "当前报价不可再确认。", quoteHref, "查看报价");
    }
    return input.canConfirmQuote
      ? create("customer-respond-quote", "报价待确认", "客户", "查看并确认已发布的报价", "确认后由销售归档当前报价对应的已签合同。", quoteHref, "查看当前报价")
      : create("customer-quote-read-only", "报价待确认", "项目客户", "查看已发布报价", "当前账号可查看报价，确认由有权限的客户办理。", quoteHref, "查看当前报价");
  }
  if (input.fallback.target === "advisor") return { stage: "需求与初步方案", owner: "客户", action: input.fallback };
  if (input.survey) {
    if (!input.survey.reportStatus) return create("customer-survey-assigned", "现场勘察", "勘察人员", "执行现场勘察", "已安排勘察人员，等待上传现场记录。", "#field-survey", "查看勘察进度");
    if (input.survey.reportStatus === "RETURNED") return create("customer-survey-rework", "勘察补录", "勘察人员", "补测并重新提交现场记录", "当前现场记录已退回补充。", "#field-survey", "查看勘察进度");
    if (input.survey.reportStatus !== "CONFIRMED") return create("customer-survey-review", "资料核对", "审核员", "核对现场资料", "等待独立审核员审核当前现场报告。", "#field-survey", "查看勘察进度");
    if (!input.survey.verifiedMeasurements.length) return create("customer-survey-verification", "专业复核", "审核员", "复核现场测量值", "现场资料已核对，等待登记专业复核结果。", "#field-survey", "查看勘察进度");
    return input.postSurveySelection
      ? create("customer-quote-pending", "等待发布报价", "销售", "发布当前勘察后方案的报价", "已为本版现场报告生成勘察后方案。")
      : create("customer-selection-pending", "等待勘察后选型", "销售", "基于复核数据重新选型", "已有专业复核数据，等待生成对应版本的方案。");
  }
  if (input.appointmentStatus === "RESCHEDULE_REQUESTED") {
    return create("customer-survey-reschedule", "等待重新预约", "销售", "重新安排勘察时间", "已收到改期请求。", "#survey-appointment", "查看预约");
  }
  if (input.appointmentStatus === "CONFIRMED") return create("customer-survey-dispatch", "等待勘察派工", "销售", "安排勘察人员", "预约已确认。", "#survey-appointment", "查看预约");
  if (input.appointmentStatus === "PROPOSED") return { stage: "勘察预约", owner: input.fallback.id === "customer-confirm-appointment" ? "客户" : "销售", action: input.fallback };
  if (input.canArrangeAppointment && !input.appointmentStatus) {
    return create("customer-survey-arrange", "等待勘察预约", "销售", "安排勘察预约", "尚未提出勘察预约，等待销售安排上门时间。");
  }
  return { stage: input.hasCurrentHandoff ? "销售跟进" : "需求与初步方案",
    owner: input.hasCurrentHandoff ? "销售" : "客户", action: input.fallback };
}
