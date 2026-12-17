import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
}));

vi.mock("@/server/prisma", () => ({
  prisma: {
    file: {
      findMany: mocks.findMany,
    },
  },
}));

import { loadProjectSurveyMaterialFacts } from "../src/modules/mvp/survey-material-service";

describe("project survey material facts", () => {
  beforeEach(() => {
    mocks.findMany.mockReset();
  });

  it("counts active files by project and keeps projects without files empty", async () => {
    mocks.findMany.mockResolvedValue([
      { projectId: "project-a" },
      { projectId: "project-a" },
      { projectId: "project-b" },
    ]);
    const facts = await loadProjectSurveyMaterialFacts([
      "project-a",
      "project-b",
      "project-c",
      "project-a",
    ]);

    expect(mocks.findMany).toHaveBeenCalledWith({
      where: {
        projectId: {
          in: ["project-a", "project-b", "project-c"],
        },
        status: "ACTIVE",
        currentVersionId: { not: null },
      },
      select: { projectId: true },
    });
    expect(facts.get("project-a")).toEqual({
      projectId: "project-a",
      fileCount: 2,
      hasFiles: true,
    });
    expect(facts.get("project-b")).toEqual({
      projectId: "project-b",
      fileCount: 1,
      hasFiles: true,
    });
    expect(facts.get("project-c")).toEqual({
      projectId: "project-c",
      fileCount: 0,
      hasFiles: false,
    });
  });

  it("does not query when no project ids are present", async () => {
    await expect(
      loadProjectSurveyMaterialFacts([]),
    ).resolves.toEqual(new Map());
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
});
