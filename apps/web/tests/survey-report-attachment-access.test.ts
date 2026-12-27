import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Actor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { requireSurveyReportAttachmentAccess } from "@/modules/mvp/survey-field-service";

const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock("@/server/prisma", () => ({ prisma: { surveyFieldReport: { findFirst } } }));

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
        id: target.reportId,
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
});
