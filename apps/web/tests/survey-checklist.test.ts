import { readFileSync } from "node:fs";
import path from "node:path";

import {
  surveyChecklistAddSchema,
  surveyChecklistReceiveSchema,
} from "@elevator/contracts";
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn() }));
vi.mock("@/server/prisma", () => ({
  prisma: { $queryRaw: mocks.queryRaw },
}));

import {
  buildSurveyChecklistAddPayload,
  buildSurveyChecklistReceivePayload,
  canonicalFieldV2,
  executeSurveyChecklistAddCommand,
  executeSurveyChecklistReadCommand,
  executeSurveyChecklistReceiveCommand,
  isSurveyChecklistCommandUnavailable,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "../src/modules/mvp/sales-command-claim";

const identity: SalesCommandIdentity = {
  actorUserId: "DEMO-sales",
  authSessionId: "DEMO-session",
  requestId: "DEMO-checklist-request-0001",
};
const config: SalesCommandSigningConfig = {
  keyId: "DEMO-key",
  secret: new Uint8Array(32).fill(9),
  now: () => new Date("2026-12-02T00:00:00.000Z"),
  createNonce: () => "DEMO-checklist-nonce-0001",
};
const projectId = "DEMO-project";
const handoffId = "DEMO-handoff";
const attendanceId = "DEMO-attendance";
const itemId = "DEMO-item";

describe("survey checklist contracts and commands", () => {
  beforeEach(() => mocks.queryRaw.mockReset());

  it("validates add and receive inputs", () => {
    expect(
      surveyChecklistAddSchema.parse({
        projectId,
        handoffId,
        attendanceId,
        label: " 待补电源资料 ",
      }).label,
    ).toBe("待补电源资料");
    expect(
      surveyChecklistReceiveSchema.parse({
        projectId,
        handoffId,
        attendanceId,
        itemId,
      }),
    ).toEqual({ projectId, handoffId, attendanceId, itemId });
  });

  it("uses canonical add and receive payloads", () => {
    expect(
      buildSurveyChecklistAddPayload({
        projectId,
        handoffId,
        attendanceId,
        label: "待补电源资料",
      }),
    ).toBe(
      [
        canonicalFieldV2("SURVEY_CHECKLIST_ADD"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(attendanceId),
        canonicalFieldV2("待补电源资料"),
      ].join("|"),
    );
    expect(
      buildSurveyChecklistReceivePayload({
        projectId,
        handoffId,
        attendanceId,
        itemId,
      }),
    ).toBe(
      [
        canonicalFieldV2("SURVEY_CHECKLIST_RECEIVE"),
        canonicalFieldV2(projectId),
        canonicalFieldV2(handoffId),
        canonicalFieldV2(attendanceId),
        canonicalFieldV2(itemId),
      ].join("|"),
    );
  });

  it("maps add, receive and list receipts", async () => {
    const createdAt = new Date("2026-12-02T01:00:00.000Z");
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        itemId,
        attendanceId,
        status: "PENDING",
        createdAt,
        replayed: false,
      },
    ]);
    await expect(
      executeSurveyChecklistAddCommand({
        identity,
        data: { projectId, handoffId, attendanceId, label: "待补电源资料" },
        config,
      }),
    ).resolves.toMatchObject({ itemId, status: "PENDING", createdAt });

    const receivedAt = new Date("2026-12-02T02:00:00.000Z");
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        itemId,
        attendanceId,
        status: "RECEIVED",
        receivedAt,
        replayed: true,
      },
    ]);
    await expect(
      executeSurveyChecklistReceiveCommand({
        identity,
        data: { projectId, handoffId, attendanceId, itemId },
        config,
      }),
    ).resolves.toMatchObject({
      itemId,
      status: "RECEIVED",
      receivedAt,
      replayed: true,
    });

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "OK",
        payload: {
          attendanceId,
          items: [
            {
              id: itemId,
              label: "待补电源资料",
              status: "RECEIVED",
              createdAt: createdAt.toISOString(),
              receivedAt: receivedAt.toISOString(),
              requirementId: "DEMO-requirement",
              selectionRunId: "DEMO-selection",
            },
          ],
        },
      },
    ]);
    await expect(
      executeSurveyChecklistReadCommand({
        identity,
        projectId,
        handoffId,
        attendanceId,
        config,
      }),
    ).resolves.toMatchObject({
      state: "AVAILABLE",
      items: [{ label: "待补电源资料", status: "RECEIVED" }],
    });
  });

  it("maps checklist conflicts", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "CHECKLIST_ITEM_EXISTS",
        itemId,
        attendanceId,
        status: "PENDING",
        createdAt: null,
        replayed: false,
      },
    ]);
    await expect(
      executeSurveyChecklistAddCommand({
        identity,
        data: { projectId, handoffId, attendanceId, label: "待补电源资料" },
        config,
      }),
    ).rejects.toMatchObject({
      code: "SURVEY_CHECKLIST_ITEM_EXISTS",
      status: 409,
    });

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "CHECKLIST_ITEM_ALREADY_RECEIVED",
        itemId,
        attendanceId,
        status: "RECEIVED",
        receivedAt: null,
        replayed: false,
      },
    ]);
    await expect(
      executeSurveyChecklistReceiveCommand({
        identity,
        data: { projectId, handoffId, attendanceId, itemId },
        config,
      }),
    ).rejects.toMatchObject({
      code: "SURVEY_CHECKLIST_ITEM_ALREADY_RECEIVED",
      status: 409,
    });
  });

  it("maps frozen writes and their replays", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "CHECKLIST_FROZEN",
        itemId: null,
        attendanceId: null,
        status: null,
        createdAt: null,
        replayed: false,
      },
    ]);
    await expect(
      executeSurveyChecklistAddCommand({
        identity,
        data: { projectId, handoffId, attendanceId, label: "冻结期间新增" },
        config,
      }),
    ).rejects.toMatchObject({
      code: "SURVEY_CHECKLIST_FROZEN",
      status: 409,
    });

    mocks.queryRaw.mockResolvedValueOnce([
      {
        outcome: "CHECKLIST_FROZEN",
        itemId,
        attendanceId,
        status: null,
        receivedAt: null,
        replayed: true,
      },
    ]);
    await expect(
      executeSurveyChecklistReceiveCommand({
        identity,
        data: { projectId, handoffId, attendanceId, itemId },
        config,
      }),
    ).rejects.toMatchObject({
      code: "SURVEY_CHECKLIST_FROZEN",
      status: 409,
      details: { replayed: true },
    });
  });

  it("isolates exact missing checklist commands", () => {
    const missing = new Prisma.PrismaClientKnownRequestError(
      "database request failed",
      {
        code: "P2010",
        clientVersion: "6.19.0",
        meta: {
          code: "42883",
          message:
            "function sales_command.app_get_survey_attendance_checklist_v1(jsonb,bytea,text,text,text,text) does not exist",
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
            "function sales_command.app_get_survey_attendance_v1(jsonb,bytea,text,text,text) does not exist",
        },
      },
    );
    expect(isSurveyChecklistCommandUnavailable(missing)).toBe(true);
    expect(isSurveyChecklistCommandUnavailable(unrelated)).toBe(false);
  });
});

describe("survey checklist database candidate", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const sql = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/28-survey-attendance-checklist-candidate.sql",
    ),
    "utf8",
  );
  const verification = readFileSync(
    path.join(
      root,
      "docs/operations/sales-handoff-persistent-binding-r1/29-survey-attendance-checklist-verification.sql",
    ),
    "utf8",
  );
  const migration = readFileSync(
    path.join(
      root,
      "prisma/migrations/20261202170000_survey_attendance_checklist/migration.sql",
    ),
    "utf8",
  );
  const manager = readFileSync(
    path.join(
      root,
      "apps/web/src/app/admin/sales/survey-checklist-manager.tsx",
    ),
    "utf8",
  );

  it("binds checklist items to attendance and current versions", () => {
    expect(sql).toContain('v_attendance."requirementId"');
    expect(sql).toContain('v_attendance."selectionRunId"');
    expect(sql).toContain('"assignedToId" IS DISTINCT FROM v_actor');
    expect(sql).toContain("CHECKLIST_ITEM_EXISTS");
    expect(sql).toContain("CHECKLIST_ITEM_ALREADY_RECEIVED");
    expect(sql).toContain("v_claim.response_payload->>'outcome'");
    expect(sql).toContain(
      "v_claim.response_payload->>'handoffId'=p_handoff_id",
    );
    expect(sql).toContain(
      "v_claim.response_payload->>'salesUserId'=v_actor",
    );
    expect(sql).toContain("v_latest_status IN ('PENDING_REVIEW','COMPLETE')");
    expect(sql).toContain("'outcome','CHECKLIST_FROZEN'");
    expect(sql).toContain(
      "v_replayed_outcome IN ('CONTEXT_STALE','NOT_FOUND','CHECKLIST_FROZEN')",
    );
    expect(sql).toContain(
      "v_replayed_outcome IN ('CONTEXT_STALE','CHECKLIST_FROZEN')",
    );
    expect(sql).toContain("pg_advisory_xact_lock");
  });

  it("keeps item creation immutable and status one-way", () => {
    expect(migration).toContain(
      'OLD."status" <> \'PENDING\'',
    );
    expect(migration).toContain('NEW."status" <> \'RECEIVED\'');
    expect(migration).toContain("survey_attendance_checklist_item_label_key");
    expect(verification).toContain("survey checklist add authorization");
    expect(verification).toContain("survey checklist receive authorization");
    expect(verification).toContain("survey checklist read authorization");
  });

  it("keeps the page checklist visible but read-only while frozen", () => {
    expect(manager).toContain("待审核期间清单只读");
    expect(manager).toContain("资料已确认齐全，当前清单保持只读");
    expect(manager).toContain("退回后可继续新增和登记收到");
    expect(manager).toContain('label="待补 · 已冻结"');
  });
});
