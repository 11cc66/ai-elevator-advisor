import { describe, expect, it } from "vitest";

import type {
  CustomerPublishedQuote,
  CustomerQuoteResponse,
  SurveyAppointmentRecord,
  SurveyAttendanceRecord,
  SurveyChecklistItemRecord,
} from "../src/modules/mvp/sales-command-claim";
import {
  formatBusinessDateTime,
  formatBusinessDateTimeLabel,
} from "../src/modules/time/business-time";
import { buildCustomerProjectTimeline } from "../src/modules/workbench/customer-project-timeline";

const at = (iso: string) => new Date(iso);

function quoteWithResponse(
  publishedAt: Date,
  responseCreatedAt: Date,
): CustomerPublishedQuote {
  const response: CustomerQuoteResponse = {
    id: "response-1",
    publicationId: "publication-1",
    responseType: "INTERESTED",
    adjustmentNote: null,
    createdAt: responseCreatedAt,
    handlingState: "PENDING",
    handledAt: null,
  };
  return {
    projectId: "project-1",
    publicationId: "publication-1",
    version: 3,
    scope: "DEMO_MOCK 公开报价范围",
    customerFacingNote: null,
    currency: "CNY",
    subtotalAmountMinor: 500_000_00,
    taxAmountMinor: 20_000_00,
    totalAmountMinor: 520_000_00,
    dataClassification: "DEMO_MOCK",
    validUntil: at("2026-12-31T09:00:00.000Z"),
    publishedAt,
    response,
    selectedConfiguration: null,
    revisionSourceVersion: null,
    lines: [],
  };
}

function appointment(input: {
  id: string;
  createdAt: Date;
  proposedAt: Date;
  status: SurveyAppointmentRecord["status"];
  respondedAt?: Date;
  responseAction?: SurveyAppointmentRecord["responseAction"];
}): SurveyAppointmentRecord {
  return {
    id: input.id,
    createdAt: input.createdAt,
    proposedAt: input.proposedAt,
    status: input.status,
    responseAction: input.responseAction ?? null,
    note: null,
    respondedAt: input.respondedAt ?? null,
  };
}

describe("customer project timeline", () => {
  it("orders events by business time and keeps appointment schedule as detail", () => {
    const quotePublishedAt = at("2026-12-01T14:00:00.000Z");
    const quoteRespondedAt = at("2026-12-01T15:00:00.000Z");
    const attendance: SurveyAttendanceRecord = {
      id: "attendance-1",
      appointmentId: "appointment-1",
      arrivedAt: at("2026-12-01T10:00:00.000Z"),
      pendingMaterials: "DEMO_MOCK 结构图",
      nextStep: "DEMO_MOCK 待补资料",
      requirementId: "requirement-1",
      selectionRunId: "selection-1",
      recordedAt: at("2026-12-01T17:00:00.000Z"),
    };
    const checklistItem: SurveyChecklistItemRecord = {
      id: "checklist-1",
      label: "结构图",
      status: "RECEIVED",
      createdAt: at("2026-12-01T16:00:00.000Z"),
      receivedAt: at("2026-12-01T16:30:00.000Z"),
      requirementId: "requirement-1",
      selectionRunId: "selection-1",
    };

    const timeline = buildCustomerProjectTimeline({
      quoteState: {
        state: "PUBLISHED",
        quote: quoteWithResponse(quotePublishedAt, quoteRespondedAt),
      },
      appointmentState: {
        state: "AVAILABLE",
        appointments: [
          appointment({
            id: "appointment-1",
            createdAt: at("2026-12-01T11:00:00.000Z"),
            proposedAt: at("2026-12-10T09:00:00.000Z"),
            status: "CONFIRMED",
            respondedAt: at("2026-12-01T13:00:00.000Z"),
            responseAction: "CONFIRM",
          }),
          appointment({
            id: "appointment-2",
            createdAt: at("2026-12-01T12:00:00.000Z"),
            proposedAt: at("2026-12-11T09:00:00.000Z"),
            status: "PROPOSED",
          }),
        ],
      },
      attendanceState: { state: "AVAILABLE", record: attendance },
      checklistState: { state: "AVAILABLE", items: [checklistItem] },
    });

    expect(timeline.unavailableSources).toEqual([]);
    expect(timeline.emptyState).toBeNull();
    expect(timeline.events.map((event) => event.kind)).toEqual([
      "CHECKLIST_RECEIVED",
      "QUOTE_RESPONDED",
      "QUOTE_PUBLISHED",
      "APPOINTMENT_RESPONDED",
      "APPOINTMENT_PROPOSED",
      "APPOINTMENT_PROPOSED",
      "SURVEY_ATTENDANCE",
    ]);
    expect(timeline.events.map((event) => event.eventAt.toISOString())).toEqual([
      "2026-12-01T16:30:00.000Z",
      "2026-12-01T15:00:00.000Z",
      "2026-12-01T14:00:00.000Z",
      "2026-12-01T13:00:00.000Z",
      "2026-12-01T12:00:00.000Z",
      "2026-12-01T11:00:00.000Z",
      "2026-12-01T10:00:00.000Z",
    ]);
    expect(timeline.events[3]?.description).toContain(
      "北京时间 2026/12/10 17:00:00",
    );
    expect(timeline.events[3]?.href).toBe("#survey-appointment");
    expect(timeline.events[6]?.href).toBe("#survey-attendance");
  });

  it.each([
    ["recorded follow-up", "publication-1", "HANDLED", "2026-12-01T16:00:00Z", true],
    ["pending follow-up", "publication-1", "PENDING", null, false],
    ["missing follow-up time", "publication-1", "HANDLED", null, false],
    ["invalid follow-up time", "publication-1", "HANDLED", "invalid", false],
    ["follow-up predates response", "publication-1", "HANDLED", "2026-12-01T14:00:00Z", false],
    ["historical publication", "publication-old", "HANDLED", "2026-12-01T16:00:00Z", false],
  ] as const)(
    "shows only a recorded current quote follow-up with reliable timing (%s)",
    (_case, publicationId, handlingState, handledAt, visible) => {
      const quote = quoteWithResponse(
        at("2026-12-01T14:00:00Z"),
        at("2026-12-01T15:00:00Z"),
      );
      const timeline = buildCustomerProjectTimeline({
        quoteState: {
          state: "PUBLISHED",
          quote: {
            ...quote,
            response: {
              ...quote.response!,
              publicationId,
              handlingState,
              handledAt: handledAt ? at(handledAt) : null,
            },
          },
        },
        appointmentState: { state: "AVAILABLE", appointments: [] },
        attendanceState: null,
        checklistState: null,
      });

      const followUp = timeline.events.find(
        (event) => event.kind === "QUOTE_RESPONSE_HANDLED",
      );
      if (visible) {
        expect(timeline.events[0]).toBe(followUp);
        expect(followUp).toMatchObject({
          title: "销售已登记报价跟进",
          eventAt: at("2026-12-01T16:00:00Z"),
          description: "报价版本 v3",
          href: "#published-quote",
        });
      } else {
        expect(followUp).toBeUndefined();
      }
    },
  );

  it("formats the same UTC instant in Asia/Shanghai", () => {
    const instant = at("2026-12-08T19:05:20.000Z");

    expect(formatBusinessDateTime(instant)).toBe(
      "2026/12/09 03:05:20",
    );
    expect(formatBusinessDateTimeLabel(instant)).toBe(
      "北京时间 2026/12/09 03:05:20",
    );
    expect(formatBusinessDateTimeLabel("invalid")).toBe("时间不可用");
  });

  it("omits events without a reliable business time", () => {
    const timeline = buildCustomerProjectTimeline({
      quoteState: {
        state: "PUBLISHED",
        quote: quoteWithResponse(
          new Date(Number.NaN),
          new Date(Number.NaN),
        ),
      },
      appointmentState: { state: "AVAILABLE", appointments: [] },
      attendanceState: { state: "AVAILABLE", record: null },
      checklistState: { state: "AVAILABLE", items: [] },
    });

    expect(timeline.events).toEqual([]);
    expect(timeline.unavailableSources).toEqual([]);
    expect(timeline.emptyState).toBe("NO_EVENTS");
  });

  it("keeps confirmed events while identifying unavailable sources", () => {
    const timeline = buildCustomerProjectTimeline({
      quoteState: { state: "UNAVAILABLE", quote: null },
      appointmentState: {
        state: "AVAILABLE",
        appointments: [
          appointment({
            id: "appointment-1",
            createdAt: at("2026-12-01T11:00:00.000Z"),
            proposedAt: at("2026-12-10T09:00:00.000Z"),
            status: "CONFIRMED",
            respondedAt: at("2026-12-01T13:00:00.000Z"),
            responseAction: "CONFIRM",
          }),
        ],
      },
      attendanceState: null,
      checklistState: null,
    });

    expect(timeline.events.map((event) => event.kind)).toEqual([
      "APPOINTMENT_RESPONDED",
      "APPOINTMENT_PROPOSED",
    ]);
    expect(timeline.unavailableSources).toEqual([
      "报价进展",
      "到场记录和资料收件",
    ]);
  });

  it("distinguishes no records from an unavailable-only view", () => {
    expect(
      buildCustomerProjectTimeline({
        quoteState: { state: "NOT_PUBLISHED", quote: null },
        appointmentState: { state: "AVAILABLE", appointments: [] },
        attendanceState: { state: "AVAILABLE", record: null },
        checklistState: { state: "AVAILABLE", items: [] },
      }).emptyState,
    ).toBe("NO_EVENTS");

    expect(
      buildCustomerProjectTimeline({
        quoteState: { state: "UNAVAILABLE", quote: null },
        appointmentState: { state: "UNAVAILABLE", appointments: [] },
        attendanceState: null,
        checklistState: null,
      }).emptyState,
    ).toBe("PARTIAL_UNAVAILABLE");
  });
});
