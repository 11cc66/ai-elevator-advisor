import { describe, expect, it } from "vitest";
import { applyAction, stateSchema, stages, type State } from "../src/modules/fulfillment/model";

function initial(): State {
  return stateSchema.parse({
    stage: 0, status: "施工中",
    plan: { start: "2026-12-01", end: "2026-12-31", description: "DEMO_MOCK" },
    qualifications: [
      { userId: "worker", duty: "ENGINEER" },
      { userId: "reviewer", duty: "REVIEWER" },
      { userId: "maintainer", duty: "MAINTAINER" },
    ],
    tasks: {}, reportVersion: 0, submittedBy: null, reviewerId: null, equipment: null, tickets: [],
    basis: { confirmationId: "confirmation", publicationId: "publication", quoteVersionId: "quote",
      selectionRunId: "run", contractFileVersionId: "file", configuration: "DEMO_MOCK" },
  });
}

const now = "2026-12-10";
describe("DEMO fulfillment", () => {
  it("gates next milestones and prevents progress while paused", () => {
    const state = initial();
    applyAction(state, { kind: "advance" }, 2, "sales", now);
    expect(state.stage).toBe(1);
    expect(() => applyAction(state, { kind: "advance" }, 3, "sales", now)).toThrow();
    expect(() => applyAction(state, { kind: "assign", person: "other" }, 3, "sales", now)).toThrow();
    applyAction(state, { kind: "assign", person: "worker" }, 3, "sales", now);
    applyAction(state, { kind: "pause", note: "DEMO_MOCK" }, 4, "sales", now);
    expect(() => applyAction(state, { kind: "work", note: "DEMO_MOCK", files: [], completedOn: now }, 5, "worker", now)).toThrow();
    applyAction(state, { kind: "resume", note: "DEMO_MOCK" }, 5, "sales", now);
    expect(() => applyAction(state, { kind: "work", note: "DEMO_MOCK", files: [], completedOn: now }, 6, "other", now)).toThrow();
  });

  it("requires an independent reviewer and versioned resubmission before delivery", () => {
    const state = initial();
    state.stage = stages.length - 1;
    state.tasks[String(state.stage)] = { engineerId: "worker", completedOn: now };
    applyAction(state, { kind: "reviewer", person: "reviewer" }, 4, "sales", now);
    applyAction(state, { kind: "submit", note: "DEMO_MOCK v1", files: [] }, 5, "worker", now);
    expect(() => applyAction(state, { kind: "review", approve: true, note: "DEMO_MOCK", files: [] }, 6, "worker", now)).toThrow();
    applyAction(state, { kind: "review", approve: false, note: "DEMO_MOCK", files: [] }, 6, "reviewer", now);
    expect(() => applyAction(state, { kind: "submit", note: "DEMO_MOCK v2", files: [] }, 7, "worker", now)).toThrow();
    applyAction(state, { kind: "work", note: "DEMO_MOCK", files: [], completedOn: now }, 7, "worker", now);
    applyAction(state, { kind: "submit", note: "DEMO_MOCK v2", files: [] }, 8, "worker", now);
    applyAction(state, { kind: "review", approve: true, note: "DEMO_MOCK", files: [] }, 9, "reviewer", now);
    applyAction(state, { kind: "deliver", serial: "DEMO_MOCK", person: "maintainer", date: now, note: "DEMO_MOCK", files: [] }, 10, "sales", now);
    expect(state).toMatchObject({ status: "已交付", reportVersion: 2, equipment: { maintainerId: "maintainer", deliverySequence: 10 } });
  });

  it("requires real recorded attendance and customer closure", () => {
    const state = initial();
    expect(() => applyAction(state, { kind: "request", type: "维修", note: "DEMO_MOCK", files: [] }, 2, "customer", now)).toThrow();
    state.status = "已交付";
    applyAction(state, { kind: "request", type: "维修", note: "DEMO_MOCK", files: [] }, 2, "customer", now);
    applyAction(state, { kind: "dispatch", person: "maintainer", ticketId: "2" }, 3, "sales", now);
    applyAction(state, { kind: "accept", ticketId: "2" }, 4, "maintainer", now);
    const resolve = { kind: "resolve" as const, ticketId: "2", note: "DEMO_MOCK", nextDate: "2026-12-20", files: [] };
    expect(() => applyAction(state, resolve, 5, "maintainer", now)).toThrow();
    applyAction(state, { kind: "arrive", ticketId: "2", date: now, note: "DEMO_MOCK" }, 5, "maintainer", now);
    applyAction(state, resolve, 6, "maintainer", now);
    expect(() => applyAction(state, { kind: "close", ticketId: "2" }, 7, "other", now)).toThrow();
    applyAction(state, { kind: "close", ticketId: "2" }, 7, "customer", now);
    expect(state.tickets[0]).toMatchObject({ status: "已关闭", nextDate: "2026-12-20" });
  });
});
