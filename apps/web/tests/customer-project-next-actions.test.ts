import { describe, expect, it } from "vitest";

import {
  isCustomerAppointmentRespondable,
  resolveCustomerProjectNextAction,
} from "../src/modules/workbench/customer-next-actions";

const requirement = {
  id: "requirement-current",
  status: "CUSTOMER_CONFIRMED",
  missingFields: [] as string[],
};

const currentSelection = {
  id: "selection-current",
  requirementId: requirement.id,
  status: "COMPLETED",
  createdAt: new Date("2026-12-08T01:00:00.000Z"),
};

function resolve(
  overrides: Partial<
    Parameters<typeof resolveCustomerProjectNextAction>[0]
  > = {},
) {
  return resolveCustomerProjectNextAction({
    projectId: "project-current",
    projectStatus: "ACTIVE",
    requirement,
    selectionRuns: [currentSelection],
    currentHandoff: {
      progressState: "WAITING_ASSIGNMENT",
    },
    handoffProgressLoaded: true,
    quote: { state: "NOT_PUBLISHED" },
    latestAppointment: null,
    checklist: null,
    canUseAdvisor: true,
    canCreateHandoff: true,
    canRespondToQuote: true,
    canRespondToAppointment: true,
    now: new Date("2026-12-08T02:00:00.000Z"),
    ...overrides,
  });
}

describe("customer project next action", () => {
  it("guides an empty project to the advisor", () => {
    expect(
      resolve({
        requirement: null,
        selectionRuns: [],
        currentHandoff: null,
      }),
    ).toMatchObject({
      id: "customer-start-requirement",
      href: "/projects/project-current/advisor",
    });
  });

  it("keeps missing, unconfirmed and stale selections in the advisor", () => {
    expect(
      resolve({
        requirement: {
          ...requirement,
          missingFields: ["budgetMax"],
        },
      }).id,
    ).toBe("customer-complete-requirement");
    expect(
      resolve({
        requirement: { ...requirement, status: "DRAFT" },
      }).id,
    ).toBe("customer-confirm-requirement");
    expect(
      resolve({
        selectionRuns: [
          {
            ...currentSelection,
            requirementId: "requirement-old",
          },
        ],
      }).id,
    ).toBe("customer-generate-selection");
  });

  it("opens the handoff form only after the current selection is ready", () => {
    expect(resolve({ currentHandoff: null })).toMatchObject({
      id: "customer-submit-handoff",
      actionLabel: "填写销售交接",
      href: "#sales-handoff",
    });
    expect(
      resolve({
        currentHandoff: null,
        canCreateHandoff: false,
      }),
    ).toMatchObject({
      id: "customer-handoff-read-only",
      href: null,
      actionLabel: null,
    });
  });

  it("keeps an independently loaded quote available when handoff progress is not loaded", () => {
    expect(
      resolve({
        currentHandoff: null,
        handoffProgressLoaded: false,
        canCreateHandoff: false,
        quote: {
          state: "PUBLISHED",
          quote: {
            validUntil: new Date("2026-12-20T00:00:00.000Z"),
            response: null,
          },
        },
      }),
    ).toMatchObject({
      id: "customer-respond-quote",
      actionLabel: "查看当前报价",
      href: "#published-quote",
    });
  });

  it("orders appointment, quote and pending-checklist actions", () => {
    expect(
      resolve({
        latestAppointment: {
          status: "PROPOSED",
          proposedAt: new Date("2026-12-09T01:00:00.000Z"),
        },
        quote: {
          state: "PUBLISHED",
          quote: {
            validUntil: new Date("2026-12-20T00:00:00.000Z"),
            response: null,
          },
        },
        checklist: {
          state: "AVAILABLE",
          items: [{ status: "PENDING" }],
        },
      }).id,
    ).toBe("customer-confirm-appointment");

    expect(
      resolve({
        quote: {
          state: "PUBLISHED",
          quote: {
            validUntil: new Date("2026-12-20T00:00:00.000Z"),
            response: null,
          },
        },
        checklist: {
          state: "AVAILABLE",
          items: [{ status: "PENDING" }],
        },
      }).id,
    ).toBe("customer-respond-quote");

    expect(
      resolve({
        checklist: {
          state: "AVAILABLE",
          items: [
            { status: "RECEIVED" },
            { status: "PENDING" },
          ],
        },
      }),
    ).toMatchObject({
      id: "customer-review-checklist",
      href: "#survey-checklist",
    });
  });

  it("does not turn historical or completed records into actions", () => {
    expect(
      resolve({
        latestAppointment: {
          status: "EXPIRED",
          proposedAt: new Date("2026-12-07T01:00:00.000Z"),
        },
        quote: {
          state: "PUBLISHED",
          quote: {
            validUntil: new Date("2026-12-07T00:00:00.000Z"),
            response: null,
          },
        },
        checklist: {
          state: "AVAILABLE",
          items: [{ status: "RECEIVED" }],
        },
      }),
    ).toMatchObject({
      id: "customer-waiting",
      href: null,
    });
  });

  it.each([
    ["PENDING", "customer-quote-response-pending", "报价回应已提交"],
    ["HANDLED", "customer-quote-response-handled", "销售已登记报价跟进"],
  ] as const)("links to the recorded quote when follow-up is %s", (handlingState, id, label) => {
    const quote = {
      state: "PUBLISHED",
      quote: {
        validUntil: new Date("2026-12-20T00:00:00.000Z"),
        response: { handlingState },
      },
    } as const;

    expect(resolve({ quote })).toMatchObject({
      id,
      label,
      actionLabel: "查看当前报价",
      href: "#published-quote",
    });
    expect(
      resolve({
        quote,
        checklist: { state: "AVAILABLE", items: [{ status: "PENDING" }] },
      }).id,
    ).toBe("customer-review-checklist");
    expect(resolve({ quote, currentHandoff: { progressState: "CLOSED" } }).id)
      .toBe("customer-waiting");
  });

  it("keeps confirmed actions available when another command is unavailable", () => {
    expect(
      resolve({
        quote: { state: "UNAVAILABLE" },
        checklist: {
          state: "AVAILABLE",
          items: [{ status: "PENDING" }],
        },
      }).id,
    ).toBe("customer-review-checklist");

    expect(
      resolve({
        latestAppointment: {
          status: "PROPOSED",
          proposedAt: new Date("2026-12-09T01:00:00.000Z"),
        },
        quote: { state: "UNAVAILABLE" },
        checklist: { state: "UNAVAILABLE" },
      }).id,
    ).toBe("customer-confirm-appointment");
  });

  it("does not expose write actions to a read-only customer", () => {
    expect(
      resolve({
        requirement: null,
        selectionRuns: [],
        currentHandoff: null,
        canUseAdvisor: false,
      }),
    ).toMatchObject({
      id: "customer-requirement-read-only",
      actionLabel: null,
      href: null,
    });

    expect(
      resolve({
        latestAppointment: {
          status: "PROPOSED",
          proposedAt: new Date("2026-12-09T01:00:00.000Z"),
        },
        quote: {
          state: "PUBLISHED",
          quote: {
            validUntil: new Date("2026-12-20T00:00:00.000Z"),
            response: null,
          },
        },
        canRespondToAppointment: false,
        canRespondToQuote: false,
      }).id,
    ).toBe("customer-waiting");
  });

  it("shows the customer-safe sales state while no action is available", () => {
    expect(
      isCustomerAppointmentRespondable({
        status: "PROPOSED",
        canRespond: true,
        handoffProgressState: "CLOSED",
      }),
    ).toBe(false);
    expect(
      resolve({
        currentHandoff: { progressState: "CLOSED" },
        latestAppointment: {
          status: "PROPOSED",
          proposedAt: new Date("2026-12-09T01:00:00.000Z"),
        },
      }),
    ).toMatchObject({
      id: "customer-waiting",
      label: "销售交接已关闭",
      actionLabel: null,
    });
    expect(
      resolve({
        currentHandoff: { progressState: "IN_FOLLOW_UP" },
      }),
    ).toMatchObject({
      id: "customer-waiting",
      label: "销售正在跟进",
      actionLabel: null,
    });
    expect(
      resolve({
        projectStatus: "ARCHIVED",
      }).id,
    ).toBe("customer-archived");
  });
});
