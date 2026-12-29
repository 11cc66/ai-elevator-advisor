import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  projectFindUnique: vi.fn(),
  fileCount: vi.fn(),
  fileFindMany: vi.fn(),
}));

vi.mock("@/server/prisma", () => ({
  prisma: {
    project: { findUnique: mocks.projectFindUnique },
    file: { count: mocks.fileCount, findMany: mocks.fileFindMany },
  },
}));

import { listAdvisorChatAttachments } from "../src/modules/files/advisor-chat-attachments";

describe("advisor chat attachment scope", () => {
  beforeEach(() => {
    mocks.projectFindUnique.mockReset();
    mocks.fileCount.mockReset();
    mocks.fileFindMany.mockReset();
  });

  it("lists only files created by the project's customer user", async () => {
    mocks.projectFindUnique.mockResolvedValue({
      customer: { userId: "customer-user-1" },
    });
    mocks.fileCount.mockResolvedValue(1);
    mocks.fileFindMany.mockResolvedValue([
      {
        id: "file-1",
        displayName: "DEMO_MOCK-site-signage.png",
        createdAt: new Date("2026-12-28T00:00:00Z"),
        currentVersion: null,
      },
    ]);

    const result = await listAdvisorChatAttachments("project-1");

    expect(mocks.fileCount).toHaveBeenCalledWith({
      where: { projectId: "project-1", createdById: "customer-user-1", fulfillmentInternal: false },
    });
    expect(mocks.fileFindMany.mock.calls[0]![0].where).toEqual({
      projectId: "project-1",
      createdById: "customer-user-1",
      fulfillmentInternal: false,
    });
    expect(result.totalCount).toBe(1);
    expect(result.attachments).toHaveLength(1);
    expect(result.attachments[0]?.displayName).toBe("DEMO_MOCK-site-signage.png");
  });

  it("fails closed when the project has no linked customer user", async () => {
    mocks.projectFindUnique.mockResolvedValue({ customer: { userId: null } });

    const result = await listAdvisorChatAttachments("project-1");

    expect(result).toEqual({ attachments: [], totalCount: 0 });
    expect(mocks.fileCount).not.toHaveBeenCalled();
    expect(mocks.fileFindMany).not.toHaveBeenCalled();
  });

  it("fails closed when the project is missing", async () => {
    mocks.projectFindUnique.mockResolvedValue(null);

    const result = await listAdvisorChatAttachments("project-1");

    expect(result).toEqual({ attachments: [], totalCount: 0 });
    expect(mocks.fileCount).not.toHaveBeenCalled();
  });
});
