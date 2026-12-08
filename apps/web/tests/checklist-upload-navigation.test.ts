import { describe, expect, it } from "vitest";

import {
  getChecklistReturnHref,
  getChecklistUploadHref,
} from "../src/modules/files/checklist-upload-navigation";

const availablePending = {
  state: "AVAILABLE" as const,
  items: [{ status: "PENDING" }],
};

function uploadHref(
  overrides: Partial<Parameters<typeof getChecklistUploadHref>[0]> = {},
) {
  return getChecklistUploadHref({
    projectId: "project-current",
    projectStatus: "ACTIVE",
    canReadFiles: true,
    canUploadFiles: true,
    checklist: availablePending,
    ...overrides,
  });
}

describe("checklist upload navigation", () => {
  it("links the authorized current project when a pending item exists", () => {
    expect(uploadHref()).toBe(
      "/projects/project-current/files?returnTo=checklist#file-upload",
    );
  });

  it("requires both file.read and file.upload", () => {
    expect(uploadHref({ canReadFiles: false })).toBeNull();
    expect(uploadHref({ canUploadFiles: false })).toBeNull();
  });

  it("does not link unavailable, empty, or received-only checklists", () => {
    expect(
      uploadHref({ checklist: { state: "UNAVAILABLE" } }),
    ).toBeNull();
    expect(uploadHref({ checklist: null })).toBeNull();
    expect(
      uploadHref({
        checklist: {
          state: "AVAILABLE",
          items: [{ status: "RECEIVED" }],
        },
      }),
    ).toBeNull();
  });

  it("does not link archived projects", () => {
    expect(uploadHref({ projectStatus: "ARCHIVED" })).toBeNull();
  });

  it("builds only the checklist return for the current project", () => {
    expect(
      getChecklistReturnHref({
        projectId: "project-current",
        returnTo: "checklist",
      }),
    ).toBe("/projects/project-current#survey-checklist");
    expect(
      getChecklistReturnHref({
        projectId: "project-current",
        returnTo: "https://external.invalid",
      }),
    ).toBeNull();
  });
});
