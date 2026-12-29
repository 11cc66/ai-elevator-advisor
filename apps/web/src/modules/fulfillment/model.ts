import { z } from "zod";
import { AppError } from "@/server/http/errors";

export const stages = ["待开工", "施工准备", "土建及井道施工", "设备到场", "安装施工", "调试", "资料核对"] as const;
const id = z.string().min(1).max(128);
const day = z.iso.date();
const info = z.string().trim().min(1).max(2000);
export const duties = ["ENGINEER", "REVIEWER", "MAINTAINER"] as const;
const files = z.array(id).max(12);
const task = z.object({ engineerId: id, completedOn: day.nullable() });
const ticket = z.object({
  id, requesterId: id, type: z.enum(["维修", "维保"]), description: info,
  assigneeId: id.nullable(), status: z.enum(["待受理", "已派单", "处理中", "待客户确认", "已关闭"]),
  arrivedOn: day.nullable(), nextDate: day.nullable(),
  result: info.nullable().default(null),
});
export const stateSchema = z.object({
  stage: z.number().int().min(0).max(stages.length - 1),
  status: z.enum(["施工中", "暂停", "待验收", "退回整改", "待交付", "已交付"]),
  plan: z.object({ start: day, end: day, description: info }).nullable(),
  qualifications: z.array(z.object({ userId: id, duty: z.enum(duties) })),
  tasks: z.record(z.string(), task),
  reportVersion: z.number().int().nonnegative(),
  submittedBy: id.nullable(), reviewerId: id.nullable(),
  equipment: z.object({ serial: id, deliveredOn: day, maintainerId: id, deliverySequence: z.number().int() }).nullable(),
  tickets: z.array(ticket),
  basis: z.object({ confirmationId: id, publicationId: id, quoteVersionId: id, selectionRunId: id, contractFileVersionId: id, configuration: z.string() }),
});
export type State = z.infer<typeof stateSchema>;

export const actionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start"), archiveId: id }),
  z.object({ kind: z.literal("qualify"), person: id, duty: z.enum(duties) }),
  z.object({ kind: z.literal("plan"), start: day, end: day, description: info }),
  z.object({ kind: z.literal("assign"), person: id }),
  z.object({ kind: z.literal("work"), note: info, completedOn: day.optional(), files }),
  z.object({ kind: z.literal("advance") }),
  z.object({ kind: z.literal("pause"), note: info }),
  z.object({ kind: z.literal("resume"), note: info }),
  z.object({ kind: z.literal("delay"), end: day, note: info }),
  z.object({ kind: z.literal("submit"), note: info, files }),
  z.object({ kind: z.literal("reviewer"), person: id }),
  z.object({ kind: z.literal("review"), approve: z.boolean(), note: info, files }),
  z.object({ kind: z.literal("deliver"), person: id, serial: id, date: day, note: info, files }),
  z.object({ kind: z.literal("request"), type: ticket.shape.type, note: info, files }),
  z.object({ kind: z.literal("dispatch"), ticketId: id, person: id }),
  z.object({ kind: z.literal("accept"), ticketId: id }),
  z.object({ kind: z.literal("arrive"), ticketId: id, date: day, note: info }),
  z.object({ kind: z.literal("resolve"), ticketId: id, nextDate: day, note: info, files }),
  z.object({ kind: z.literal("close"), ticketId: id }),
  z.object({ kind: z.literal("publish"), sequence: z.number().int().positive(), text: info, attachmentVersionId: id.optional() }),
  z.object({ kind: z.literal("withdrawAttachment"), attachmentVersionId: id }),
]);
export const commandSchema = z.object({ expectedVersion: z.number().int().nonnegative(), requestId: z.uuid(), action: actionSchema });
export type Action = z.infer<typeof actionSchema>;

function requireState(ok: unknown, message = "当前阶段不能执行此操作。"): asserts ok {
  if (!ok) throw new AppError("FULFILLMENT_CONFLICT", message, 409);
}
export function qualified(state: State, userId: string, duty: typeof duties[number]) {
  return state.qualifications.some((entry) => entry.userId === userId && entry.duty === duty);
}
export function applyAction(s: State, action: Exclude<Action, { kind: "start" }>, sequence: number, actor: string, today: string) {
  const taskKey = String(s.stage);
  const current = s.tasks[taskKey];
  const active = s.status === "施工中";
  switch (action.kind) {
    case "qualify":
      requireState(!qualified(s, action.person, action.duty), "该资格已登记。");
      s.qualifications.push({ userId: action.person, duty: action.duty });
      break;
    case "plan":
      requireState(active && s.stage === 0 && action.start <= action.end);
      s.plan = { start: action.start, end: action.end, description: action.description };
      break;
    case "assign":
      requireState(active && s.stage > 0 && !current?.completedOn && qualified(s, action.person, "ENGINEER"));
      s.tasks[taskKey] = { engineerId: action.person, completedOn: null };
      break;
    case "work":
      requireState((active || s.status === "退回整改") && current?.engineerId === actor && (!current.completedOn || s.status === "退回整改"));
      if (action.completedOn) {
        requireState(action.completedOn <= today);
        current.completedOn = action.completedOn;
      }
      break;
    case "advance":
      requireState(active && s.plan && s.stage < stages.length - 1 && (s.stage === 0 || current?.completedOn));
      s.stage++;
      break;
    case "pause":
      requireState(active);
      s.status = "暂停";
      break;
    case "resume":
      requireState(s.status === "暂停");
      s.status = "施工中";
      break;
    case "delay":
      requireState((active || s.status === "暂停") && s.plan && action.end > s.plan.end);
      s.plan.end = action.end;
      break;
    case "submit":
      requireState((active || s.status === "退回整改") && s.stage === stages.length - 1 &&
        current?.engineerId === actor && current.completedOn && s.reviewerId && s.reviewerId !== actor);
      s.status = "待验收";
      s.submittedBy = actor;
      s.reportVersion++;
      break;
    case "reviewer":
      requireState((active || s.status === "退回整改") && qualified(s, action.person, "REVIEWER") &&
        !Object.values(s.tasks).some((entry) => entry.engineerId === action.person));
      s.reviewerId = action.person;
      break;
    case "review":
      requireState(s.status === "待验收" && s.reviewerId === actor && s.submittedBy !== actor &&
        !Object.values(s.tasks).some((entry) => entry.engineerId === actor));
      s.status = action.approve ? "待交付" : "退回整改";
      if (!action.approve && current) current.completedOn = null;
      break;
    case "deliver":
      requireState(s.status === "待交付" && qualified(s, action.person, "MAINTAINER") && action.date <= today);
      s.equipment = { serial: action.serial, deliveredOn: action.date, maintainerId: action.person, deliverySequence: sequence };
      s.status = "已交付";
      break;
    case "request":
      requireState(s.status === "已交付");
      s.tickets.push({ id: String(sequence), requesterId: actor, type: action.type, description: action.note,
        assigneeId: null, status: "待受理", arrivedOn: null, nextDate: null, result: null });
      break;
    case "publish":
    case "withdrawAttachment":
      break;
    default: {
      const item = s.tickets.find((ticket) => ticket.id === action.ticketId);
      requireState(item, "工单不存在。");
      switch (action.kind) {
        case "dispatch":
          requireState(item.status === "待受理" && qualified(s, action.person, "MAINTAINER"));
          item.assigneeId = action.person;
          item.status = "已派单";
          break;
        case "accept":
          requireState(item.status === "已派单" && item.assigneeId === actor);
          item.status = "处理中";
          break;
        case "arrive":
          requireState(item.status === "处理中" && item.assigneeId === actor && !item.arrivedOn && action.date <= today);
          item.arrivedOn = action.date;
          break;
        case "resolve":
          requireState(item.status === "处理中" && item.assigneeId === actor && item.arrivedOn && action.nextDate >= today);
          item.nextDate = action.nextDate;
          item.result = action.note;
          item.status = "待客户确认";
          break;
        case "close":
          requireState(item.status === "待客户确认" && item.requesterId === actor);
          item.status = "已关闭";
          break;
      }
    }
  }
}
