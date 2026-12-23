import { quoteResponseLabels } from "@/modules/mvp/quote-response-labels";
import type {
  SalesQuoteResponseRecord,
  SurveyAppointmentRecord,
} from "@/modules/mvp/sales-command-claim";
import type { SurveyAppointmentReadState } from "@/modules/mvp/survey-appointment-service";
import type { SalesHandoffRecord } from "@/modules/mvp/types";

type QuoteResponseState =
  | {
      state: "AVAILABLE";
      responses: readonly SalesQuoteResponseRecord[];
    }
  | {
      state: "UNAVAILABLE";
      responses: readonly [];
    };

export type SalesWorkbenchTodoType =
  | "APPOINTMENT_RESCHEDULE"
  | "QUOTE_RESPONSE"
  | "NEW_HANDOFF_FOLLOW_UP";

export interface SalesWorkbenchTodo {
  id: string;
  type: SalesWorkbenchTodoType;
  priority: number;
  handoffId: string;
  projectId: string;
  projectName: string;
  title: string;
  description: string;
  adjustmentNote: string | null;
  actionLabel: string;
  href: string;
  occurredAt: Date;
}

export interface SalesWorkbenchTodoResult {
  todos: SalesWorkbenchTodo[];
  quoteResponsesUnavailable: boolean;
  appointmentUnavailableHandoffIds: string[];
}

interface TodoCandidate extends SalesWorkbenchTodo {}

function eligibleHandoff(
  handoff: SalesHandoffRecord,
  currentUserId: string,
): boolean {
  return (
    handoff.assignedToId === currentUserId &&
    handoff.status !== "CLOSED" &&
    handoff.selectionActionable
  );
}

function latestAppointment(
  appointments: readonly SurveyAppointmentRecord[],
): SurveyAppointmentRecord | null {
  return appointments[0] ?? null;
}

export function buildSalesWorkbenchTodos(input: {
  currentUserId: string;
  handoffs: readonly SalesHandoffRecord[];
  quoteResponseState: QuoteResponseState;
  appointmentStateByHandoff: ReadonlyMap<
    string,
    SurveyAppointmentReadState
  >;
}): SalesWorkbenchTodoResult {
  const eligible = input.handoffs.filter((handoff) =>
    eligibleHandoff(handoff, input.currentUserId),
  );
  const eligibleById = new Map(
    eligible.map((handoff) => [handoff.id, handoff] as const),
  );
  const candidates: TodoCandidate[] = [];
  const appointmentUnavailableHandoffIds: string[] = [];

  for (const handoff of eligible) {
    const appointmentState = input.appointmentStateByHandoff.get(
      handoff.id,
    );
    if (appointmentState?.state === "UNAVAILABLE") {
      appointmentUnavailableHandoffIds.push(handoff.id);
      continue;
    }
    const appointment = latestAppointment(
      appointmentState?.appointments ?? [],
    );
    if (appointment?.status !== "RESCHEDULE_REQUESTED") {
      continue;
    }
    candidates.push({
      id: `appointment-reschedule:${handoff.id}`,
      type: "APPOINTMENT_RESCHEDULE",
      priority: 0,
      handoffId: handoff.id,
      projectId: handoff.projectId,
      projectName: handoff.projectName,
      title: "处理客户改期请求",
      description: `${handoff.projectName} · 客户已请求调整勘察时间`,
      adjustmentNote: null,
      actionLabel: "处理改期请求",
      href: `#sales-appointment-${encodeURIComponent(handoff.id)}`,
      occurredAt:
        appointment.respondedAt ?? appointment.createdAt,
    });
  }

  if (input.quoteResponseState.state === "AVAILABLE") {
    for (const response of input.quoteResponseState.responses) {
      const handoff = eligibleById.get(response.handoffId);
      if (
        !handoff ||
        response.contextState !== "CURRENT" ||
        response.handlingState !== "PENDING"
      ) {
        continue;
      }
      candidates.push({
        id: `quote-response:${response.responseId}`,
        type: "QUOTE_RESPONSE",
        priority: 1,
        handoffId: handoff.id,
        projectId: handoff.projectId,
        projectName: handoff.projectName,
        title: "处理客户报价回应",
        description: `${handoff.projectName} · ${
          quoteResponseLabels[response.responseType].summary
        } · 报价 v${response.version}`,
        adjustmentNote:
          response.responseType === "ADJUSTMENT_REQUESTED"
            ? response.adjustmentNote
            : null,
        actionLabel: "处理报价回应",
        href:
          `/admin/sales/${encodeURIComponent(handoff.id)}/quote` +
          `?projectId=${encodeURIComponent(handoff.projectId)}` +
          `&quoteResponseId=${encodeURIComponent(response.responseId)}` +
          "#customer-quote-response",
        occurredAt: response.createdAt,
      });
    }
  }

  for (const handoff of eligible) {
    if (handoff.status !== "PENDING_FOLLOW_UP") {
      continue;
    }
    candidates.push({
      id: `new-handoff:${handoff.id}`,
      type: "NEW_HANDOFF_FOLLOW_UP",
      priority: 2,
      handoffId: handoff.id,
      projectId: handoff.projectId,
      projectName: handoff.projectName,
      title: "继续待跟进的新交接",
      description: `${handoff.projectName} · 当前交接仍等待销售首次跟进`,
      adjustmentNote: null,
      actionLabel: "继续跟进交接",
      href: `#sales-handoff-${encodeURIComponent(handoff.id)}`,
      occurredAt: handoff.createdAt,
    });
  }

  candidates.sort(
    (left, right) =>
      left.priority - right.priority ||
      right.occurredAt.getTime() - left.occurredAt.getTime() ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
  const shownHandoffIds = new Set<string>();
  const todos = candidates.filter((candidate) => {
    if (shownHandoffIds.has(candidate.handoffId)) {
      return false;
    }
    shownHandoffIds.add(candidate.handoffId);
    return true;
  });

  return {
    todos,
    quoteResponsesUnavailable:
      input.quoteResponseState.state === "UNAVAILABLE",
    appointmentUnavailableHandoffIds,
  };
}
