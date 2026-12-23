import { describe, expect, it } from "vitest";

import {
  getFileIntegrityPresentation,
  getFileRecognitionPresentation,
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
    expect(getFileRecognitionPresentation("COMPLETED")).toEqual({
      label: "已识别",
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
    expect(getFileRecognitionPresentation("QUEUED")).toEqual({
      label: "排队中",
      tone: "info",
    });
    expect(getFileRecognitionPresentation("PROCESSING")).toEqual({
      label: "识别中",
      tone: "info",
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
    expect(getFileRecognitionPresentation(undefined)).toEqual({
      label: "识别状态未知",
      tone: "neutral",
    });
    expect(getFileRecognitionPresentation("UNRECOGNIZED")).toEqual({
      label: "识别状态未知",
      tone: "neutral",
    });
  });

  it("omits success labels for recognition not requested, failed, or blocked", () => {
    expect(getFileRecognitionPresentation("NOT_REQUESTED")).toEqual({
      label: "未请求",
      tone: "neutral",
    });
    expect(getFileRecognitionPresentation("FAILED")).toEqual({
      label: "识别失败",
      tone: "danger",
    });
    expect(getFileRecognitionPresentation("BLOCKED")).toEqual({
      label: "识别受阻",
      tone: "warning",
    });
  });
});
