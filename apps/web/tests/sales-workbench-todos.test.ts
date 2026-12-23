import { describe, expect, it } from "vitest";

import type {
  SalesQuoteResponseRecord,
  SurveyAppointmentRecord,
} from "../src/modules/mvp/sales-command-claim";
import type { SurveyAppointmentReadState } from "../src/modules/mvp/survey-appointment-service";
import type { SalesHandoffRecord } from "../src/modules/mvp/types";
import { buildSalesWorkbenchTodos } from "../src/modules/workbench/sales-workbench-todos";

const currentUserId = "sales-current";

function handoff(
  id: string,
  overrides: Partial<SalesHandoffRecord> = {},
): SalesHandoffRecord {
  return {
    id,
    projectId: `project-${id}`,
    projectName: `项目 ${id}`,
    status: "PENDING_FOLLOW_UP",
    summary: "DEMO_MOCK",
    budgetConcern: null,
    boundRequirementId: `requirement-${id}`,
    boundSelectionRunId: `selection-${id}`,
    assignedToId: currentUserId,
    createdAt: new Date("2026-12-08T01:00:00.000Z"),
    updatedAt: new Date("2026-12-08T01:00:00.000Z"),
    requirement: null,
    selectionState: "CURRENT_COMPLETED",
    selectionActionable: true,
    currentSelectionStatus: "COMPLETED",
    handoffRequiresReview: false,
    selectionRuns: [],
    selectionRun: null,
    notes: [],
    followUpNotes: [],
    ...overrides,
  };
}

function appointment(
  id: string,
  status: SurveyAppointmentRecord["status"],
  overrides: Partial<SurveyAppointmentRecord> = {},
): SurveyAppointmentRecord {
  return {
    id,
    proposedAt: new Date("2026-12-10T01:00:00.000Z"),
    createdAt: new Date("2026-12-08T02:00:00.000Z"),
    status,
    responseAction:
      status === "CONFIRMED"
        ? "CONFIRM"
        : status === "RESCHEDULE_REQUESTED"
          ? "RESCHEDULE_REQUEST"
          : null,
    note: null,
    respondedAt:
      status === "PROPOSED" || status === "EXPIRED"
        ? null
        : new Date("2026-12-08T03:00:00.000Z"),
    ...overrides,
  };
}

function quoteResponse(
  responseId: string,
  handoffId: string,
  overrides: Partial<SalesQuoteResponseRecord> = {},
): SalesQuoteResponseRecord {
  return {
    responseId,
    projectId: `project-${handoffId}`,
    projectName: `项目 ${handoffId}`,
    handoffId,
    publicationId: `publication-${responseId}`,
    versionId: `version-${responseId}`,
    version: 1,
    responseType: "CONTACT_REQUESTED",
    adjustmentNote: null,
    createdAt: new Date("2026-12-08T04:00:00.000Z"),
    contextState: "CURRENT",
    handlingState: "PENDING",
    handlingNoteId: null,
    handledAt: null,
    ...overrides,
  };
}

function build(input: {
  handoffs: SalesHandoffRecord[];
  responses?: SalesQuoteResponseRecord[];
  quoteUnavailable?: boolean;
  appointments?: Map<string, SurveyAppointmentReadState>;
}) {
  return buildSalesWorkbenchTodos({
    currentUserId,
    handoffs: input.handoffs,
    quoteResponseState: input.quoteUnavailable
      ? { state: "UNAVAILABLE", responses: [] }
      : {
          state: "AVAILABLE",
          responses: input.responses ?? [],
        },
    appointmentStateByHandoff:
      input.appointments ?? new Map(),
  });
}

describe("sales workbench todos", () => {
  it("orders reschedule, quote response and new handoff with one item per handoff", () => {
    const appointmentHandoff = handoff("appointment");
    const quoteHandoff = handoff("quote");
    const newHandoff = handoff("new");
    const result = build({
      handoffs: [newHandoff, quoteHandoff, appointmentHandoff],
      responses: [
        quoteResponse("response-appointment", appointmentHandoff.id),
        quoteResponse("response-quote", quoteHandoff.id),
      ],
      appointments: new Map([
        [
          appointmentHandoff.id,
          {
            state: "AVAILABLE",
            appointments: [
              appointment(
                "appointment-current",
                "RESCHEDULE_REQUESTED",
              ),
            ],
          },
        ],
      ]),
    });

    expect(result.todos.map((todo) => todo.type)).toEqual([
      "APPOINTMENT_RESCHEDULE",
      "QUOTE_RESPONSE",
      "NEW_HANDOFF_FOLLOW_UP",
    ]);
    expect(
      result.todos.filter(
        (todo) => todo.handoffId === appointmentHandoff.id,
      ),
    ).toHaveLength(1);
  });

  it("links an adjustment request to the assigned salesperson's quote version", () => {
    const result = build({
      handoffs: [handoff("quote"), handoff("other", { assignedToId: "sales-other" })],
      responses: [
        quoteResponse("adjustment", "quote", {
          version: 2,
          responseType: "ADJUSTMENT_REQUESTED",
        }),
        quoteResponse("other-adjustment", "other", {
          responseType: "ADJUSTMENT_REQUESTED",
        }),
      ],
    });

    expect(result.todos).toHaveLength(1);
    expect(result.todos[0]).toMatchObject({
      type: "QUOTE_RESPONSE",
      description: "项目 quote · 客户请求调整报价 · 报价 v2",
      adjustmentNote: null,
      href: "/admin/sales/quote/quote?projectId=project-quote&quoteResponseId=adjustment#customer-quote-response",
    });
  });

  it("keeps the customer adjustment note visible without changing todo ordering", () => {
    const note = "请调整安装范围和夜间施工费用。";
    const result = build({
      handoffs: [handoff("quote")],
      responses: [
        quoteResponse("adjustment-note", "quote", {
          responseType: "ADJUSTMENT_REQUESTED",
          adjustmentNote: note,
        }),
      ],
    });

    expect(result.todos).toHaveLength(1);
    expect(result.todos[0]).toMatchObject({
      type: "QUOTE_RESPONSE",
      description: "项目 quote · 客户请求调整报价 · 报价 v1",
      adjustmentNote: note,
    });
  });

  it("excludes handled, stale, closed, non-actionable and other-sales items", () => {
    const result = build({
      handoffs: [
        handoff("other-sales", { assignedToId: "sales-other" }),
        handoff("closed", { status: "CLOSED" }),
        handoff("stale", { selectionActionable: false }),
        handoff("handled", { status: "IN_FOLLOW_UP" }),
        handoff("stale-response", { status: "IN_FOLLOW_UP" }),
      ],
      responses: [
        quoteResponse("handled-response", "handled", {
          handlingState: "HANDLED",
          handledAt: new Date("2026-12-08T05:00:00.000Z"),
        }),
        quoteResponse("stale-quote", "stale-response", {
          contextState: "HISTORICAL",
        }),
      ],
      appointments: new Map([
        [
          "other-sales",
          {
            state: "AVAILABLE",
            appointments: [
              appointment("other-appointment", "RESCHEDULE_REQUESTED"),
            ],
          },
        ],
      ]),
    });

    expect(result.todos).toEqual([]);
  });

  it("keeps confirmed todos visible when one read source is unavailable", () => {
    const result = build({
      handoffs: [handoff("pending")],
      quoteUnavailable: true,
      appointments: new Map([
        [
          "pending",
          { state: "UNAVAILABLE", appointments: [] },
        ],
      ]),
    });

    expect(result.todos.map((todo) => todo.type)).toEqual([
      "NEW_HANDOFF_FOLLOW_UP",
    ]);
    expect(result.quoteResponsesUnavailable).toBe(true);
    expect(result.appointmentUnavailableHandoffIds).toEqual([
      "pending",
    ]);
  });

  it("does not create a todo from a shared review snapshot alone", () => {
    const result = build({
      handoffs: [
        handoff("snapshot", {
          status: "IN_FOLLOW_UP",
          reviewSummary: {
            snapshotState: "SNAPSHOT_ITEMS",
            items: [
              {
                fieldLabel: "预算上限",
                reviewStatus: "FOLLOW_UP_REQUIRED",
              },
            ],
          },
        }),
      ],
    });

    expect(result.todos).toEqual([]);
  });

  it("links each todo to its existing operation", () => {
    const result = build({
      handoffs: [handoff("new"), handoff("quote")],
      responses: [quoteResponse("response", "quote")],
    });

    expect(result.todos).toMatchObject([
      {
        type: "QUOTE_RESPONSE",
        href:
          "/admin/sales/quote/quote?projectId=project-quote" +
          "&quoteResponseId=response#customer-quote-response",
      },
      {
        type: "NEW_HANDOFF_FOLLOW_UP",
        href: "#sales-handoff-new",
      },
    ]);
  });

  it("keeps only the current published version's adjustment response in the todo queue", () => {
    const result = build({
      handoffs: [handoff("quote")],
      responses: [
        quoteResponse("old-v1-adjustment", "quote", {
          publicationId: "publication-v1",
          version: 1,
          responseType: "ADJUSTMENT_REQUESTED",
          contextState: "HISTORICAL",
          handlingState: "PENDING",
        }),
        quoteResponse("current-v2-adjustment", "quote", {
          publicationId: "publication-v2",
          version: 2,
          responseType: "ADJUSTMENT_REQUESTED",
          contextState: "CURRENT",
          handlingState: "PENDING",
        }),
      ],
    });

    expect(result.todos).toHaveLength(1);
    expect(result.todos[0]).toMatchObject({
      type: "QUOTE_RESPONSE",
      handoffId: "quote",
      description: "项目 quote · 客户请求调整报价 · 报价 v2",
      href:
        "/admin/sales/quote/quote?projectId=project-quote" +
        "&quoteResponseId=current-v2-adjustment#customer-quote-response",
    });
  });
});
