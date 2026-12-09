import { describe, expect, it } from "vitest";

import {
  getFileIntegrityPresentation,
  getFileScanPresentation,
  getFileValidationPresentation,
} from "../src/modules/files/file-status-presentation";

describe("file status presentation", () => {
  it("maps successful security states to explicit success labels", () => {
    expect(getFileValidationPresentation("PASSED")).toEqual({
      label: "校验通过",
      tone: "success",
    });
    expect(getFileScanPresentation("CLEAN")).toEqual({
      label: "未发现威胁",
      tone: "success",
    });
    expect(getFileIntegrityPresentation("VERIFIED")).toEqual({
      label: "完整性已核验",
      tone: "success",
    });
  });

  it("does not display pending or unavailable states as passed", () => {
    expect(getFileValidationPresentation("PENDING")).toEqual({
      label: "校验中",
      tone: "info",
    });
    expect(getFileScanPresentation("PENDING")).toEqual({
      label: "扫描中",
      tone: "info",
    });
    expect(getFileScanPresentation("SCAN_UNAVAILABLE")).toEqual({
      label: "扫描不可用",
      tone: "warning",
    });
    expect(getFileIntegrityPresentation("UNVERIFIED")).toEqual({
      label: "完整性未核验",
      tone: "warning",
    });
  });

  it("fails closed with an unknown label for missing or unknown states", () => {
    expect(getFileValidationPresentation(undefined)).toEqual({
      label: "校验状态未知",
      tone: "neutral",
    });
    expect(getFileScanPresentation("UNRECOGNIZED")).toEqual({
      label: "扫描状态未知",
      tone: "neutral",
    });
    expect(getFileIntegrityPresentation(null)).toEqual({
      label: "完整性状态未知",
      tone: "neutral",
    });
  });
});
