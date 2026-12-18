import { quoteResponseLabels } from "@/modules/mvp/quote-response-labels";
import type {
  CustomerPublishedQuote,
  SurveyAttendanceReadState,
  SurveyChecklistReadState,
} from "@/modules/mvp/sales-command-claim";
import type { CustomerQuotePublicationReadState } from "@/modules/mvp/quote-draft-service";
import type { SurveyAppointmentReadState } from "@/modules/mvp/survey-appointment-service";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";

export type ProjectTimelineEventKind =
  | "QUOTE_PUBLISHED"
  | "QUOTE_RESPONDED"
  | "QUOTE_RESPONSE_HANDLED"
  | "APPOINTMENT_PROPOSED"
  | "APPOINTMENT_RESPONDED"
  | "SURVEY_ATTENDANCE"
  | "CHECKLIST_RECEIVED";

export interface ProjectTimelineEvent {
  id: string;
  kind: ProjectTimelineEventKind;
  eventAt: Date;
  title: string;
  description: string;
  href: string;
}

export interface ProjectTimelineView {
  events: ProjectTimelineEvent[];
  unavailableSources: string[];
  emptyState: "NO_EVENTS" | "PARTIAL_UNAVAILABLE" | null;
}

export interface CustomerProjectTimelineInput {
  quoteState: CustomerQuotePublicationReadState | null;
  appointmentState: SurveyAppointmentReadState | null;
  attendanceState: SurveyAttendanceReadState | null;
  checklistState: SurveyChecklistReadState | null;
}

function isReliableDate(value: Date | null | undefined): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function quoteEvent(quote: CustomerPublishedQuote): ProjectTimelineEvent | null {
  if (!isReliableDate(quote.publishedAt)) {
    return null;
  }
  return {
    id: `quote-published:${quote.publicationId}`,
    kind: "QUOTE_PUBLISHED",
    eventAt: quote.publishedAt,
    title: "报价已发布",
    description: `报价版本 v${quote.version} · 有效期至 ${
      isReliableDate(quote.validUntil)
        ? formatBusinessDateTimeLabel(quote.validUntil)
        : "待确认"
    }`,
    href: "#published-quote",
  };
}

function appendQuoteResponseEvents(
  events: ProjectTimelineEvent[],
  quote: CustomerPublishedQuote,
): void {
  const response = quote.response;
  if (
    !response ||
    response.publicationId !== quote.publicationId ||
    !isReliableDate(response.createdAt)
  ) {
    return;
  }
  events.push({
    id: `quote-responded:${response.id}`,
    kind: "QUOTE_RESPONDED",
    eventAt: response.createdAt,
    title: quoteResponseLabels[response.responseType].summary,
    description: `报价版本 v${quote.version}`,
    href: "#published-quote",
  });

  if (
    response.handlingState === "HANDLED" &&
    isReliableDate(response.handledAt) &&
    response.handledAt.getTime() >= response.createdAt.getTime()
  ) {
    events.push({
      id: `quote-response-handled:${response.id}`,
      kind: "QUOTE_RESPONSE_HANDLED",
      eventAt: response.handledAt,
      title: "销售已登记报价跟进",
      description: `报价版本 v${quote.version}`,
      href: "#published-quote",
    });
  }
}

function appendAppointmentEvents(
  events: ProjectTimelineEvent[],
  appointmentState: SurveyAppointmentReadState,
): void {
  if (appointmentState.state !== "AVAILABLE") {
    return;
  }
  for (const appointment of appointmentState.appointments) {
    if (isReliableDate(appointment.createdAt)) {
      events.push({
        id: `appointment-proposed:${appointment.id}`,
        kind: "APPOINTMENT_PROPOSED",
        eventAt: appointment.createdAt,
        title: "销售提出勘察预约",
        description: `预约安排：${
          isReliableDate(appointment.proposedAt)
            ? formatBusinessDateTimeLabel(appointment.proposedAt)
            : "待确认"
        }`,
        href: "#survey-appointment",
      });
    }
    if (
      appointment.responseAction &&
      isReliableDate(appointment.respondedAt)
    ) {
      events.push({
        id: `appointment-responded:${appointment.id}`,
        kind: "APPOINTMENT_RESPONDED",
        eventAt: appointment.respondedAt,
        title:
          appointment.responseAction === "CONFIRM"
            ? "客户确认勘察预约"
            : "客户请求改期",
        description: `预约安排：${
          isReliableDate(appointment.proposedAt)
            ? formatBusinessDateTimeLabel(appointment.proposedAt)
            : "待确认"
        }`,
        href: "#survey-appointment",
      });
    }
  }
}

function appendAttendanceEvent(
  events: ProjectTimelineEvent[],
  attendanceState: SurveyAttendanceReadState | null,
): void {
  if (
    attendanceState?.state !== "AVAILABLE" ||
    !attendanceState.record ||
    !isReliableDate(attendanceState.record.arrivedAt)
  ) {
    return;
  }
  events.push({
    id: `survey-attendance:${attendanceState.record.id}`,
    kind: "SURVEY_ATTENDANCE",
    eventAt: attendanceState.record.arrivedAt,
    title: "销售登记到场记录",
    description: `实际到场：${formatBusinessDateTimeLabel(
      attendanceState.record.arrivedAt,
    )}`,
    href: "#survey-attendance",
  });
}

function appendChecklistEvents(
  events: ProjectTimelineEvent[],
  checklistState: SurveyChecklistReadState | null,
): void {
  if (checklistState?.state !== "AVAILABLE") {
    return;
  }
  for (const item of checklistState.items) {
    if (
      item.status !== "RECEIVED" ||
      !isReliableDate(item.receivedAt)
    ) {
      continue;
    }
    events.push({
      id: `checklist-received:${item.id}`,
      kind: "CHECKLIST_RECEIVED",
      eventAt: item.receivedAt,
      title: "销售登记资料已收到",
      description: `资料项：${item.label}`,
      href: "#survey-checklist",
    });
  }
}

export function buildCustomerProjectTimeline(
  input: CustomerProjectTimelineInput,
): ProjectTimelineView {
  const events: ProjectTimelineEvent[] = [];
  const unavailableSources = new Set<string>();

  if (!input.quoteState || input.quoteState.state === "UNAVAILABLE") {
    unavailableSources.add("报价进展");
  } else if (input.quoteState.state === "PUBLISHED") {
    const published = quoteEvent(input.quoteState.quote);
    if (published) {
      events.push(published);
    }
    appendQuoteResponseEvents(events, input.quoteState.quote);
  }

  if (
    !input.appointmentState ||
    input.appointmentState.state === "UNAVAILABLE"
  ) {
    unavailableSources.add("勘察预约、到场记录和资料收件");
  } else {
    appendAppointmentEvents(events, input.appointmentState);

    const latestAppointment =
      input.appointmentState.appointments[0] ?? null;
    if (latestAppointment?.status === "CONFIRMED") {
      if (
        !input.attendanceState ||
        input.attendanceState.state === "UNAVAILABLE"
      ) {
        unavailableSources.add("到场记录和资料收件");
      } else if (input.attendanceState.record) {
        appendAttendanceEvent(events, input.attendanceState);
        if (
          !input.checklistState ||
          input.checklistState.state === "UNAVAILABLE"
        ) {
          unavailableSources.add("资料收件");
        }
      }
    }
  }

  if (input.checklistState?.state === "AVAILABLE") {
    appendChecklistEvents(events, input.checklistState);
  }

  events.sort(
    (left, right) => right.eventAt.getTime() - left.eventAt.getTime(),
  );

  return {
    events,
    unavailableSources: [...unavailableSources],
    emptyState:
      events.length === 0
        ? unavailableSources.size > 0
          ? "PARTIAL_UNAVAILABLE"
          : "NO_EVENTS"
        : null,
  };
}
