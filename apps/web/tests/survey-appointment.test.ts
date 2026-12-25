import { readFileSync } from "node:fs";
import path from "node:path";

import {
  surveyAppointmentProposalSchema,
  surveyAppointmentResponseSchema,
} from "@elevator/contracts";
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/server/prisma", () => ({
  prisma: { $queryRaw: mocks.queryRaw },
}));

import {
  buildSurveyAppointmentProposalPayload,
  buildSurveyAppointmentResponsePayload,
  canonicalFieldV2,
  executeSurveyAppointmentListCommand,
  executeSurveyAppointmentProposalCommand,
  executeSurveyAppointmentResponseCommand,
  isSurveyAppointmentCommandUnavailable,
  mapSurveyAppointmentProposalRow,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-user",
  authSessionId: "DEMO-session",
  requestId: "DEMO-appointment-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-key",
  secret: new Uint8Array(32).fill(5),
  now: () => new Date("2026-12-02T00:00:00.000Z"),
  createNonce: () => "DEMO-appointment-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";

describe("survey appointment contracts and commands", () => {
  beforeEach(() => mocks.queryRaw.mockReset());

  it("normalizes a zoned appointment proposal", () => {
    expect(
      surveyAppointmentProposalSchema.parse({
        projectId,
        handoffId,
        proposedAt: "2026-12-10T09:30:00+08:00",
      }).proposedAt,
    ).toBe("2026-12-10T01:30:00.000Z");
  });

  it("accepts only confirm or reschedule customer actions", () => {
    expect(
      surveyAppointmentResponseSchema.parse({
        projectId,
        appointmentId: "DEMO-appointment",
        action: "CONFIRM",
      }),
    ).toMatchObject({ action: "CONFIRM" });
    expect(
      surveyAppointmentResponseSchema.safeParse({
        projectId,
        appointmentId: "DEMO-appointment",
        action: "CANCEL",
      }).success,
    ).toBe(false);
  });

  it("uses canonical proposal and response payloads", () => {
    expect(
      buildSurveyAppointmentProposalPayload({
        projectId,
        handoffId,
        proposedAt: "2026-12-10T01:30:00.000Z",
      }),
    ).toBe(
      [
        canonicalFieldV2("SURVEY_APPOINTMENT_CREATE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2("2026-12-10T01:30:00.000Z"),
      ].join("|"),
    );
    expect(
      buildSurveyAppointmentResponsePayload({
        projectId,
        appointmentId: "DEMO-appointment",
        action: "RESCHEDULE_REQUEST",
        note: "希望下午",
      }),
    ).toBe(
      [
        canonicalFieldV2("SURVEY_APPOINTMENT_RESPOND"),
        canonicalFieldV2(projectId),
        canonicalFieldV2("DEMO-appointment"),
        canonicalFieldV2("RESCHEDULE_REQUEST"),
        canonicalFieldV2("希望下午"),
      ].join("|"),
    );
  });

  it("explains invalid proposal time instead of showing the generic command error", () => {
    expect(() => mapSurveyAppointmentProposalRow({
      outcome: "INVALID_ARGUMENT",
      appointmentId: null,
      proposedAt: null,
      createdAt: null,
      replayed: false,
    })).toThrow("预约时间无效，请选择晚于当前时间的预约时段。");
  });

  it("maps proposal and response receipts", async () => {
    const proposedAt = new Date("2026-12-10T01:30:00.000Z");
    const createdAt = new Date("2026-12-02T01:00:00.000Z");
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        appointmentId: "DEMO-appointment",
        proposedAt,
        createdAt,
        replayed: false,
      },
    ]);
    await expect(
      executeSurveyAppointmentProposalCommand({
        identity,
        data: {
          projectId,
          handoffId,
          proposedAt: proposedAt.toISOString(),
        },
        config,
      }),
    ).resolves.toMatchObject({
      appointmentId: "DEMO-appointment",
      proposedAt,
      createdAt,
    });

    const respondedAt = new Date("2026-12-02T02:00:00.000Z");
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        responseId: "DEMO-response",
        appointmentId: "DEMO-appointment",
        action: "CONFIRM",
        respondedAt,
        replayed: true,
      },
    ]);
    await expect(
      executeSurveyAppointmentResponseCommand({
        identity,
        data: {
          projectId,
          appointmentId: "DEMO-appointment",
          action: "CONFIRM",
          note: undefined,
        },
        config,
      }),
    ).resolves.toMatchObject({
      responseId: "DEMO-response",
      action: "CONFIRM",
      respondedAt,
      replayed: true,
    });
  });

  it("maps appointment history and current status", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        outcome: "OK",
        payload: {
          appointments: [
            {
              id: "DEMO-appointment-2",
              proposedAt: "2026-12-11T02:00:00.000Z",
              createdAt: "2026-12-02T03:00:00.000Z",
              status: "PROPOSED",
              responseAction: null,
              note: null,
              respondedAt: null,
            },
            {
              id: "DEMO-appointment-1",
              proposedAt: "2026-12-10T01:30:00.000Z",
              createdAt: "2026-12-02T01:00:00.000Z",
              status: "RESCHEDULE_REQUESTED",
              responseAction: "RESCHEDULE_REQUEST",
              note: "希望改到下午",
              respondedAt: "2026-12-02T02:00:00.000Z",
            },
            {
              id: "DEMO-appointment-expired",
              proposedAt: "2026-12-01T02:00:00.000Z",
              createdAt: "2026-12-01T01:00:00.000Z",
              status: "EXPIRED",
              responseAction: null,
              note: null,
              respondedAt: null,
            },
          ],
        },
      },
    ]);
    const appointments = await executeSurveyAppointmentListCommand({
      identity,
      projectId,
      handoffId,
      config,
    });
    expect(appointments).toHaveLength(3);
    expect(appointments[0]?.status).toBe("PROPOSED");
    expect(appointments[1]).toMatchObject({
      status: "RESCHEDULE_REQUESTED",
      responseAction: "RESCHEDULE_REQUEST",
      note: "希望改到下午",
    });
    expect(appointments[2]?.status).toBe("EXPIRED");
  });

  it("rejects an expired response and an unauthorized list", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "APPOINTMENT_EXPIRED",
        responseId: null,
        appointmentId: "DEMO-appointment",
        action: null,
        respondedAt: null,
        replayed: false,
      },
    ]);
    await expect(
      executeSurveyAppointmentResponseCommand({
        identity,
        data: {
          projectId,
          appointmentId: "DEMO-appointment",
          action: "CONFIRM",
          note: undefined,
        },
        config,
      }),
    ).rejects.toMatchObject({
      code: "SURVEY_APPOINTMENT_EXPIRED",
      status: 409,
    });

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "FORBIDDEN",
        payload: null,
      },
    ]);
    await expect(
      executeSurveyAppointmentListCommand({
        identity,
        projectId,
        handoffId,
        config,
      }),
    ).rejects.toMatchObject({
      code: "SALES_ACCESS_DENIED",
      status: 403,
    });
  });

  it("isolates only the exact missing survey command", () => {
    const missing = new Prisma.PrismaClientKnownRequestError(
      "database request failed",
      {
        code: "P2010",
        clientVersion: "6.19.0",
        meta: {
          code: "42883",
          message:
            "function sales_command.app_list_survey_appointments_v1(jsonb,bytea,text,text,text) does not exist",
        },
      },
    );
    const unrelated = new Prisma.PrismaClientKnownRequestError(
      "database request failed",
      {
        code: "P2010",
        clientVersion: "6.19.0",
        meta: {
          code: "42883",
          message:
            "function sales_command.app_list_sales_quote_responses_v1(jsonb,bytea,text) does not exist",
        },
      },
    );
    expect(isSurveyAppointmentCommandUnavailable(missing)).toBe(true);
    expect(isSurveyAppointmentCommandUnavailable(unrelated)).toBe(false);
  });
});

describe("survey appointment database candidate", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const sql = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/24-survey-appointment-candidate.sql",
    ),
    "utf8",
  );
  const verification = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/25-survey-appointment-verification.sql",
    ),
    "utf8",
  );

  it("keeps proposal and response identity and append-only history", () => {
    expect(sql).toContain("SURVEY_APPOINTMENT_CREATE");
    expect(sql).toContain("v_latest_id IS DISTINCT FROM p_appointment_id");
    expect(sql).toContain("APPOINTMENT_CONTEXT_STALE");
    expect(sql).toContain("APPOINTMENT_EXPIRED");
    expect(sql).toContain("r.id=v_claim.receipt_id");
    expect(sql).toContain('r."projectId"=p_project_id');
    expect(sql).toContain('r."appointmentId"=p_appointment_id');
    expect(sql).not.toContain('r."requestKey"=v_request');
    expect(sql).toContain(
      'v_appointment."proposedAt"<=clock_timestamp()',
    );
    expect(sql).toContain(
      "(r.id IS NULL AND a.\"proposedAt\"<=clock_timestamp()) AS expired",
    );
    expect(verification).toContain(
      "survey appointment append-only trigger is missing",
    );
  });

  it("limits appointment data to scheduling", () => {
    expect(sql).toContain(
      "Scheduling only; this does not create survey findings or conclusions.",
    );
    expect(sql).not.toContain("survey_report");
  });

  it("scopes list reads to the assigned salesperson, customer, or admin", () => {
    expect(sql).toContain(
      'v_handoff."assignedToId"=v_actor',
    );
    expect(sql).toContain("'survey.appointment.respond'");
    expect(sql).toContain("'project.manage'");
    expect(sql).toContain(
      "v_claim.claim_hash,'REJECTED','SURVEY_APPOINTMENT_LIST'",
    );
    expect(verification).toContain(
      "survey appointment list authorization is invalid",
    );
  });
});
