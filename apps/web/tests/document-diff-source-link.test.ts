import { describe, expect, it } from "vitest";

import {
  documentDiffFieldAnchorId,
  documentDiffFieldSourceHref,
  documentDiffFieldSourceLabel,
} from "@/modules/files/document-diff-source-link";

const source = {
  projectId: "project-1",
  fileId: "file-1",
  fileVersionId: "version-1",
  extractionId: "extraction-1",
  fieldId: "field-1",
};

describe("document diff field source link", () => {
  it("targets the exact file version, extraction version and field", () => {
    expect(documentDiffFieldSourceHref(source)).toBe(
      "/projects/project-1/files/file-1/versions/version-1" +
        "/extractions/extraction-1?field=field-1" +
        "#extraction-field-field-1",
    );
    expect(documentDiffFieldAnchorId("field-1")).toBe(
      "extraction-field-field-1",
    );
    expect(
      documentDiffFieldSourceLabel(
        documentDiffFieldSourceHref(source),
      ),
    ).toBe("查看来源");
  });

  it.each([
    "projectId",
    "fileId",
    "fileVersionId",
    "extractionId",
    "fieldId",
  ] as const)("returns unavailable when %s is missing", (key) => {
    expect(
      documentDiffFieldSourceHref({
        ...source,
        [key]: null,
      }),
    ).toBeNull();
    expect(documentDiffFieldSourceLabel(null)).toBe("来源不可用");
  });

  it("rejects whitespace-only identifiers", () => {
    expect(
      documentDiffFieldSourceHref({
        ...source,
        fieldId: "   ",
      }),
    ).toBeNull();
  });
});
