import { describe, expect, it } from "vitest";

import {
  getChecklistExtractionHref,
  getChecklistFileDetailHref,
  getChecklistFileListHref,
  getChecklistReturnHref,
  getChecklistUploadHref,
  parseChecklistNavigationContext,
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

  it("preserves an approved project-list return through the upload round trip", () => {
    const filteredProjects = "/projects?q=DEMO-001&status=DRAFT";
    expect(
      uploadHref({ projectListReturnTo: filteredProjects }),
    ).toBe(
      "/projects/project-current/files?returnTo=checklist&" +
        "returnQ=DEMO-001&returnStatus=DRAFT" +
        "#file-upload",
    );
    expect(
      getChecklistReturnHref({
        projectId: "project-current",
        returnTo: "checklist",
        projectListReturnTo: filteredProjects,
      }),
    ).toBe(
      "/projects/project-current?returnTo=" +
        "%2Fprojects%3Fq%3DDEMO-001%26status%3DDRAFT" +
        "#survey-checklist",
    );
  });

  it("preserves the quote filter through checklist upload navigation", () => {
    const filteredProjects = "/projects?q=DEMO-001&status=DRAFT&quote=pending";
    const upload = uploadHref({ projectListReturnTo: filteredProjects });
    const params = new URL(upload ?? "", "http://internal.invalid").searchParams;
    expect(params.get("projectListReturnTo")).toBe(filteredProjects);
    expect(
      getChecklistReturnHref({
        projectId: "project-current",
        returnTo: params.get("returnTo") ?? "",
        projectListReturnTo: params.get("projectListReturnTo") ?? "",
      }),
    ).toBe(
      `/projects/project-current?returnTo=${encodeURIComponent(filteredProjects)}#survey-checklist`,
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
        projectListReturnTo: "https://external.invalid",
      }),
    ).toBeNull();
  });

  it("drops an external project-list return instead of forwarding it", () => {
    expect(
      getChecklistReturnHref({
        projectId: "project-current",
        returnTo: "checklist",
        projectListReturnTo: "https://external.invalid",
      }),
    ).toBe("/projects/project-current#survey-checklist");
  });

  it("normalizes compact checklist context and rebuilds nested authorized links", () => {
    const context = parseChecklistNavigationContext({
      returnTo: ["checklist"],
      returnQ: ["  DEMO-001  "],
      returnStatus: ["DRAFT"],
    });
    expect(context?.projectListHref).toBe(
      "/projects?q=DEMO-001&status=DRAFT",
    );
    expect(
      context ? getChecklistFileListHref("project-current", context) : null,
    ).toBe(
      "/projects/project-current/files?returnTo=checklist&" +
        "returnQ=DEMO-001&returnStatus=DRAFT",
    );
    expect(
      context
        ? getChecklistFileDetailHref(
            "project-current",
            "file-current",
            context,
          )
        : null,
    ).toBe(
      "/projects/project-current/files/file-current?returnTo=checklist&" +
        "returnQ=DEMO-001&returnStatus=DRAFT",
    );
    expect(
      context
        ? getChecklistExtractionHref(
            "project-current",
            "file-current",
            "version-current",
            "extraction-current",
            context,
          )
        : null,
    ).toBe(
      "/projects/project-current/files/file-current/versions/" +
        "version-current/extractions/extraction-current?" +
        "returnTo=checklist&returnQ=DEMO-001&returnStatus=DRAFT",
    );
  });

  it("does not forward unrelated or invalid compact context", () => {
    expect(
      parseChecklistNavigationContext({
        returnTo: "files",
        returnQ: "DEMO",
        returnStatus: "DRAFT",
      }),
    ).toBeNull();
    expect(
      parseChecklistNavigationContext({
        returnTo: "checklist",
        returnQ: "  ",
        returnStatus: "NOT_A_STATUS",
      })?.projectListHref,
    ).toBe("/projects");
  });
});
