import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Actor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import {
  loadSurveyReportHistory,
  requireSurveyReportAttachmentAccess,
} from "@/modules/mvp/survey-field-service";

const db = vi.hoisted(() => ({
  surveyFieldReport: { findMany: vi.fn() },
  surveyFieldReportSnapshot: { findFirst: vi.fn(), findMany: vi.fn() },
  surveyFieldReportReview: { findMany: vi.fn() },
  project: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
}));
vi.mock("@/server/prisma", () => ({ prisma: db }));
const { findFirst } = db.surveyFieldReportSnapshot;

const target = {
  projectId: "demo-project",
  reportId: "demo-report",
  reportVersion: 2,
  fileId: "demo-file",
  versionId: "demo-file-v2",
};
const reviewer: Actor = {
  userId: "demo-reviewer",
  globalPermissions: new Set(),
  projectPermissions: new Map([[target.projectId, new Set([PERMISSIONS.SURVEY_REVIEW])]]),
};

describe("survey report attachment access", () => {
  beforeEach(() => {
    findFirst.mockReset();
  });

  it("allows the exact report and file versions for an independent project reviewer", async () => {
    findFirst.mockResolvedValue({
      attachments: [{ fileId: target.fileId, fileVersionId: target.versionId, displayName: "DEMO_MOCK.png" }],
    });
    await expect(requireSurveyReportAttachmentAccess(reviewer, target)).resolves.toBeUndefined();
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        reportId: target.reportId,
        projectId: target.projectId,
        version: target.reportVersion,
        surveyorUserId: { not: reviewer.userId },
      }),
    }));
  });

  it("rejects access across projects before loading the report", async () => {
    await expect(requireSurveyReportAttachmentAccess(reviewer, { ...target, projectId: "other-project" }))
      .rejects.toMatchObject({ status: 403 });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("rejects absent or stale reports and unrelated file versions", async () => {
    findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      attachments: [{ fileId: target.fileId, fileVersionId: "demo-file-v1", displayName: "DEMO_MOCK.png" }],
    });
    await expect(requireSurveyReportAttachmentAccess(reviewer, { ...target, reportVersion: 1 }))
      .rejects.toMatchObject({ status: 404 });
    await expect(requireSurveyReportAttachmentAccess(reviewer, target))
      .rejects.toMatchObject({ status: 404 });
  });

  it("keeps a pre-migration decision visible without inventing missing report contents", async () => {
    const report = { id: target.reportId, projectId: target.projectId, version: 2, status: "CONFIRMED" };
    db.surveyFieldReport.findMany.mockResolvedValueOnce([report]);
    db.surveyFieldReportSnapshot.findMany.mockResolvedValueOnce([{
      projectId: target.projectId,
      reportId: target.reportId,
      version: 2,
      surveyorUserId: "demo-surveyor",
      measurements: { shaftWidthMm: 1800 },
      attachments: [],
    }]);
    db.surveyFieldReportReview.findMany.mockResolvedValueOnce([{
      projectId: target.projectId,
      reportId: target.reportId,
      reportVersion: 1,
      reviewerUserId: reviewer.userId,
      decision: "RETURNED",
    }]);
    db.project.findMany.mockResolvedValueOnce([]);
    db.user.findMany.mockResolvedValueOnce([]);
    const [history] = await loadSurveyReportHistory(reviewer);
    expect(history?.history).toMatchObject([
      { version: 2, snapshot: { measurements: { shaftWidthMm: 1800 } }, decisions: [] },
      { version: 1, snapshot: null, decisions: [{ decision: "RETURNED" }] },
    ]);
  });
});
