import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildSurveyDispatchPayload,
  buildSurveyFieldReportPayload,
  buildSurveyFieldReviewPayload,
  getSurveyFieldStatusPresentation,
} from "../src/modules/mvp/survey-field-service";

const documentRoot = path.resolve(
  process.cwd(),
  "../../docs/operations/sales-handoff-persistent-binding-r1",
);
const sql = fs.readFileSync(
  path.join(documentRoot, "63-survey-field-dispatch-candidate.sql"),
  "utf8",
);
const verification = fs.readFileSync(
  path.join(documentRoot, "64-survey-field-dispatch-verification.sql"),
  "utf8",
);

describe("survey field service", () => {
  it("maps report state to customer-visible progress labels", () => {
    expect(getSurveyFieldStatusPresentation(null)).toMatchObject({
      label: "已安排勘察",
      tone: "info",
    });
    expect(getSurveyFieldStatusPresentation("SUBMITTED")).toMatchObject({
      label: "待资料审核",
      tone: "warning",
    });
    expect(getSurveyFieldStatusPresentation("RETURNED")).toMatchObject({
      label: "需补资料",
      tone: "danger",
    });
    expect(getSurveyFieldStatusPresentation("CONFIRMED")).toMatchObject({
      label: "资料已核对",
      tone: "success",
    });
  });

  it("binds dispatch payload fields and distinguishes missing notes from notes", () => {
    const base = {
      projectId: "project-1",
      handoffId: "handoff-1",
      appointmentId: "appointment-1",
      surveyorUserId: "surveyor-1",
    };
    const withoutNote = buildSurveyDispatchPayload({ ...base, note: undefined });
    const withNote = buildSurveyDispatchPayload({ ...base, note: "带说明" });
    const otherSurveyor = buildSurveyDispatchPayload({
      ...base,
      surveyorUserId: "surveyor-2",
      note: undefined,
    });
    expect(withoutNote).not.toBe(withNote);
    expect(withoutNote).not.toBe(otherSurveyor);
    expect(withoutNote.endsWith("|-")).toBe(true);
  });

  it("encodes measurements and attachments canonically and tolerates missing optional fields", () => {
    const base = {
      projectId: "project-1",
      dispatchId: "dispatch-1",
      arrivedAt: "2026-12-26T06:00:00.000Z",
      surveyUnit: "DEMO_MOCK 勘察组",
      pendingMaterials: "",
      nextStep: "等待审核。",
      note: undefined,
    };
    const first = buildSurveyFieldReportPayload({
      ...base,
      measurements: { floorCount: 8, stopCount: 7, floorHeightM: 3.2, note: undefined },
      attachments: [{ fileId: "file-1", fileVersionId: "version-1", displayName: "photo.png" }],
    });
    const second = buildSurveyFieldReportPayload({
      ...base,
      measurements: { floorCount: 8, stopCount: 7, floorHeightM: 3.3, note: undefined },
      attachments: [{ fileId: "file-1", fileVersionId: "version-1", displayName: "photo.png" }],
    });
    const withoutAttachment = buildSurveyFieldReportPayload({
      ...base,
      measurements: { floorCount: 8, stopCount: 7, floorHeightM: 3.2, note: undefined },
      attachments: [],
    });
    expect(first).not.toBe(second);
    expect(first).not.toBe(withoutAttachment);
    expect(first).toContain("DEMO_MOCK 勘察组");
  });

  it("keeps review decisions and comments bound to the report payload", () => {
    const confirmed = buildSurveyFieldReviewPayload({
      projectId: "project-1",
      reportId: "report-1",
      decision: "CONFIRMED",
      expectedReportVersion: 1,
      comment: undefined,
    });
    const returned = buildSurveyFieldReviewPayload({
      projectId: "project-1",
      reportId: "report-1",
      decision: "RETURNED",
      expectedReportVersion: 1,
      comment: "请补充井道净深。",
    });
    expect(confirmed).not.toBe(returned);
    expect(confirmed).not.toBe(buildSurveyFieldReviewPayload({
      projectId: "project-1",
      reportId: "report-1",
      decision: "CONFIRMED",
      expectedReportVersion: 2,
      comment: undefined,
    }));
  });

  it("ships failing-closed database commands and verification", () => {
    for (const name of [
      "app_sales_dispatch_survey_v1",
      "app_surveyor_submit_field_report_v1",
      "app_survey_field_report_review_v1",
    ]) {
      expect(sql).toContain(name);
      expect(verification).toContain(name);
    }
    expect(sql).toContain("v_handoff.\"assignedToId\" IS DISTINCT FROM v_actor");
    expect(sql).toContain("v_dispatch.\"surveyorUserId\" IS DISTINCT FROM v_actor");
    expect(sql).toContain("'survey.review'");
    expect(sql).toContain("SELF_REVIEW_FORBIDDEN");
    expect(sql).toContain("SURVEY_DISPATCH_ASSIGN");
    expect(sql).toContain("SURVEY_FIELD_REPORT_SUBMIT");
    expect(sql).toContain("SURVEY_FIELD_REPORT_REVIEW");
    expect(sql).toContain("DROP CONSTRAINT actor_claim_consumption_operation_check");
  });

  it("gates dispatch on a current valid surveyor qualification", () => {
    expect(sql).toContain("SURVEYOR_QUALIFIED");
    expect(sql).toContain("INVALID_SURVEYOR_USER");
    expect(sql).toContain("v_surveyor_qualified IS NOT TRUE");
    expect(sql).toContain("qualification.scope='GLOBAL'");
    expect(sql).toContain('qualification."projectId" IS NULL');
    expect(sql).toContain('u."emailVerified"=true');
    expect(verification).toContain(
      "survey dispatch command lost surveyor qualification guard",
    );
  });

  it("filters dispatch candidates to qualified active surveyors", () => {
    const service = fs.readFileSync(
      path.resolve(process.cwd(), "src/modules/mvp/survey-field-service.ts"),
      "utf8",
    );
    const start = service.indexOf("export async function listSurveyorCandidates");
    const end = service.indexOf("export async function loadSurveyorFieldTasks");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const candidateFn = service.slice(start, end);
    expect(candidateFn).toContain("emailVerified: true");
    expect(candidateFn).toContain('providerId: "credential"');
    expect(candidateFn).toContain("SURVEYOR_QUALIFICATION_ROLE");
    expect(candidateFn).toContain('scope: "GLOBAL"');
    expect(candidateFn).toContain("projectId: null");
  });

  it("ships an idempotent audited admin surveyor qualification grant", () => {
    const grantSql = fs.readFileSync(
      path.join(documentRoot, "73-surveyor-qualification-candidate.sql"),
      "utf8",
    );
    const grantVerification = fs.readFileSync(
      path.join(documentRoot, "74-surveyor-qualification-verification.sql"),
      "utf8",
    );
    expect(grantSql).toContain("app_grant_surveyor_qualification_v1");
    expect(grantSql).toContain("SURVEYOR_QUALIFIED");
    expect(grantSql).toContain("project.manage");
    expect(grantSql).toContain("surveyor.qualification.granted");
    expect(grantSql).toContain("INVALID_SURVEYOR_USER");
    expect(grantSql).toContain("actor_claim_consumption_scope_check");
    expect(grantVerification).toContain(
      "surveyor qualification command lost authorization or audit guard",
    );
    expect(grantVerification).toContain(
      "SURVEYOR_QUALIFIED must not carry permission rows",
    );
  });
});
