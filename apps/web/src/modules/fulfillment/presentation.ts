import { stages, type State } from "./model";

export function describeFulfillment(state: State, tickets: State["tickets"] = []) {
  const task = state.tasks[String(state.stage)];
  if (state.status === "已交付") {
    const next = tickets.find((ticket) => ticket.status === "待客户确认") ??
      tickets.find((ticket) => ticket.status !== "已关闭");
    switch (next?.status) {
      case "待受理": return { stage: "售后待派单", owner: "履约负责人", next: "分配维保人员" };
      case "已派单": return { stage: "售后待受理", owner: "维保人员", next: "受理工单后登记到场" };
      case "处理中": return { stage: "售后处理中", owner: "维保人员", next: next.arrivedOn ? "登记处理结果和下次维保日期" : "登记实际到场" };
      case "待客户确认": return { stage: "售后待确认", owner: "客户", next: "核对处理结果并确认关单" };
      default: return { stage: "已交付 · 售后服务开放", owner: "客户或维保团队", next: "查看设备档案，按需提交维修或维保请求" };
    }
  }
  if (state.status === "待交付") return { stage: "待交付", owner: "履约负责人", next: "核对外部交付凭证并登记交付" };
  if (state.status === "待验收") return { stage: `待验收 · 报告 v${state.reportVersion}`, owner: "独立审核员", next: "核对该版报告与附件，登记决定" };
  if (state.status === "暂停") return { stage: "施工暂停", owner: "履约负责人", next: "核实暂停原因和复工条件" };
  if (state.status === "退回整改") return { stage: "验收退回整改", owner: "工程人员", next: task?.completedOn ? "提交整改后的新版验收资料" : "完成整改并登记实际完成日期" };
  if (state.stage === 0) return { stage: stages[0], owner: "履约负责人", next: state.plan ? "推进到施工准备" : "登记施工计划" };
  const stage = stages[state.stage] ?? "施工中";
  if (!task) return { stage, owner: "履约负责人", next: "分配当前工序" };
  if (!task.completedOn) return { stage, owner: "工程人员", next: "登记现场记录与实际进度" };
  if (state.stage < stages.length - 1) return { stage, owner: "履约负责人", next: `确认已完成记录，推进到${stages[state.stage + 1]}` };
  return state.reviewerId
    ? { stage, owner: "工程人员", next: "提交验收资料" }
    : { stage, owner: "履约负责人", next: "指定独立审核员" };
}

const eventLabels: Record<string, string> = {
  start: "启动履约", qualify: "登记人员资格", plan: "登记施工计划", assign: "分配工序",
  work: "现场记录", advance: "推进工序", pause: "暂停施工", resume: "恢复施工", delay: "登记延期",
  reviewer: "指定独立审核员", submit: "提交验收报告", review: "验收决定", deliver: "登记交付",
  request: "提交售后请求", dispatch: "分配维保工单", accept: "受理工单", arrive: "维保到场",
  resolve: "登记处理结果", close: "确认关单", publish: "公开说明", withdrawAttachment: "撤回附件公开",
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

export function presentFulfillmentEvent(action: string, detail: unknown) {
  const record = asRecord(detail);
  const command = asRecord(record.command);
  const title = eventLabels[action] ?? "履约记录";
  const report = (action === "submit" || action === "review") && typeof record.reportVersion === "number"
    ? `报告 v${record.reportVersion}` : null;
  const result = action === "review" && typeof command.approve === "boolean"
    ? command.approve ? "内部验收通过" : "退回整改" : null;
  const workStage = action === "work" && typeof record.taskStage === "number" ? stages[record.taskStage] : null;
  const notes = [command.note, command.description, command.text].filter((item): item is string => typeof item === "string");
  const dates = Object.entries({ completedOn: "完成日", start: "计划开工", end: "计划完工", date: "登记日期", nextDate: "下次维保" })
    .flatMap(([key, label]) => typeof command[key] === "string" ? [`${label} ${command[key]}`] : []);
  return { title: [title, workStage, report, result].filter(Boolean).join(" · "), notes, dates };
}
