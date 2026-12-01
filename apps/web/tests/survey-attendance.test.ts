import { readFileSync } from "node:fs";
import path from "node:path";

import { surveyAttendanceRecordSchema } from "@elevator/contracts";
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/server/prisma", () => ({
  prisma: { $queryRaw: mocks.queryRaw },
}));

import {
  buildSurveyAttendancePayload,
  canonicalFieldV2,
  executeSurveyAttendanceReadCommand,
  executeSurveyAttendanceRecordCommand,
  isSurveyAttendanceCommandUnavailable,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-sales",
  authSessionId: "DEMO-session",
  requestId: "DEMO-attendance-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-key",
  secret: new Uint8Array(32).fill(7),
  now: () => new Date("2026-12-02T00:00:00.000Z"),
  createNonce: () => "DEMO-attendance-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";
const appointmentId = "DEMO-appointment";
const input = {
  projectId,
  handoffId,
  appointmentId,
  arrivedAt: "2026-12-02T02:30:00.000Z",
  pendingMaterials: " 待补结构尺寸 ",
  nextStep: " 复核井道后继续 ",
};

describe("survey attendance contracts and commands", () => {
  beforeEach(() => mocks.queryRaw.mockReset());

  it("normalizes public attendance fields", () => {
    expect(
      surveyAttendanceRecordSchema.parse({
        ...input,
        arrivedAt: "2026-12-02T10:30:00+08:00",
      }),
    ).toEqual({
      projectId,
      handoffId,
      appointmentId,
      arrivedAt: "2026-12-02T02:30:00.000Z",
      pendingMaterials: "待补结构尺寸",
      nextStep: "复核井道后继续",
    });
    expect(
      surveyAttendanceRecordSchema.safeParse({
        ...input,
        nextStep: " ",
      }).success,
    ).toBe(false);
  });

  it("uses a canonical payload with every context field", () => {
    const normalized = surveyAttendanceRecordSchema.parse(input);
    expect(buildSurveyAttendancePayload(normalized)).toBe(
      [
        canonicalFieldV2("SURVEY_ATTENDANCE_CREATE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(appointmentId),
        canonicalFieldV2("2026-12-02T02:30:00.000Z"),
        canonicalFieldV2("待补结构尺寸"),
        canonicalFieldV2("复核井道后继续"),
      ].join("|"),
    );
  });

  it("maps write and read receipts", async () => {
    const arrivedAt = new Date("2026-12-02T02:30:00.000Z");
    const recordedAt = new Date("2026-12-02T03:00:00.000Z");
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        attendanceId: "DEMO-attendance",
        appointmentId,
        arrivedAt,
        recordedAt,
        replayed: false,
      },
    ]);
    await expect(
      executeSurveyAttendanceRecordCommand({
        identity,
        data: surveyAttendanceRecordSchema.parse(input),
        config,
      }),
    ).resolves.toMatchObject({
      attendanceId: "DEMO-attendance",
      appointmentId,
      arrivedAt,
      recordedAt,
    });

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: {
          appointmentId,
          attendance: {
            id: "DEMO-attendance",
            appointmentId,
            arrivedAt: arrivedAt.toISOString(),
            pendingMaterials: "待补结构尺寸",
            nextStep: "复核井道后继续",
            requirementId: "DEMO-requirement",
            selectionRunId: "DEMO-selection",
            recordedAt: recordedAt.toISOString(),
          },
        },
      },
    ]);
    await expect(
      executeSurveyAttendanceReadCommand({
        identity,
        projectId,
        appointmentId,
        config,
      }),
    ).resolves.toMatchObject({
      state: "AVAILABLE",
      record: {
        id: "DEMO-attendance",
        appointmentId,
        pendingMaterials: "待补结构尺寸",
        nextStep: "复核井道后继续",
      },
    });
  });

  it("maps duplicate and unconfirmed rejections", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "ATTENDANCE_ALREADY_RECORDED",
        attendanceId: "DEMO-attendance",
        appointmentId,
        arrivedAt: null,
        recordedAt: null,
        replayed: false,
      },
    ]);
    await expect(
      executeSurveyAttendanceRecordCommand({
        identity,
        data: surveyAttendanceRecordSchema.parse(input),
        config,
      }),
    ).rejects.toMatchObject({
      code: "SURVEY_ATTENDANCE_ALREADY_RECORDED",
      status: 409,
    });

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "APPOINTMENT_NOT_CONFIRMED",
        attendanceId: null,
        appointmentId,
        arrivedAt: null,
        recordedAt: null,
        replayed: false,
      },
    ]);
    await expect(
      executeSurveyAttendanceRecordCommand({
        identity,
        data: surveyAttendanceRecordSchema.parse(input),
        config,
      }),
    ).rejects.toMatchObject({
      code: "SURVEY_APPOINTMENT_NOT_CONFIRMED",
      status: 409,
    });
  });

  it("isolates only exact missing attendance commands", () => {
    const missing = new Prisma.PrismaClientKnownRequestError(
      "database request failed",
      {
        code: "P2010",
        clientVersion: "6.19.0",
        meta: {
          code: "42883",
          message:
            "function sales_command.app_get_survey_attendance_v1(jsonb,bytea,text,text,text) does not exist",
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
            "function sales_command.app_list_survey_appointments_v1(jsonb,bytea,text,text,text) does not exist",
        },
      },
    );
    expect(isSurveyAttendanceCommandUnavailable(missing)).toBe(true);
    expect(isSurveyAttendanceCommandUnavailable(unrelated)).toBe(false);
  });
});

describe("survey attendance database candidate", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const sql = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/26-survey-attendance-candidate.sql",
    ),
    "utf8",
  );
  const verification = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/27-survey-attendance-verification.sql",
    ),
    "utf8",
  );
  const migration = readFileSync(
    path.join(
      root,
      "prisma/migrations/20261202160000_survey_attendance/migration.sql",
    ),
    "utf8",
  );

  it("binds attendance to the appointment and current versions", () => {
    expect(sql).toContain("p_handoff_id,p_appointment_id");
    expect(sql).toContain("v_resolution.requirement_id");
    expect(sql).toContain("v_resolution.selection_run_id");
    expect(sql).toContain('"assignedToId" IS DISTINCT FROM v_actor');
    expect(sql).toContain("APPOINTMENT_NOT_CONFIRMED");
    expect(sql).toContain("APPOINTMENT_STALE");
    expect(sql).toContain("ATTENDANCE_ALREADY_RECORDED");
    expect(sql).toContain("r.id=v_claim.receipt_id");
    expect(sql).toContain(
      "v_claim.response_payload->>'handoffId'=p_handoff_id",
    );
    expect(sql).toContain(
      "v_claim.response_payload->>'appointmentId'=p_appointment_id",
    );
    expect(sql).toContain(
      "v_claim.response_payload->>'salesUserId'=v_actor",
    );
  });

  it("keeps the attendance record immutable and public-only", () => {
    expect(migration).toContain("survey attendance history is append-only");
    expect(sql).toContain("'pendingMaterials'");
    expect(sql).toContain("'nextStep'");
    expect(sql).not.toContain("engineering conclusion table");
    expect(verification).toContain("survey attendance write authorization");
    expect(verification).toContain("survey attendance read authorization");
  });
});
