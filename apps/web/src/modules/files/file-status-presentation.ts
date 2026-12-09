import type { BadgeTone } from "@/modules/workbench/presentation";

export interface FileStatusPresentation {
  label: string;
  tone: BadgeTone;
}

export function getFileValidationPresentation(
  status: string | null | undefined,
): FileStatusPresentation {
  if (status === "PASSED") {
    return { label: "校验通过", tone: "success" };
  }
  if (status === "PENDING") {
    return { label: "校验中", tone: "info" };
  }
  if (status === "REJECTED") {
    return { label: "校验拒绝", tone: "danger" };
  }
  if (status === "FAILED") {
    return { label: "校验失败", tone: "danger" };
  }
  return { label: "校验状态未知", tone: "neutral" };
}

export function getFileScanPresentation(
  status: string | null | undefined,
): FileStatusPresentation {
  if (status === "CLEAN") {
    return { label: "未发现威胁", tone: "success" };
  }
  if (status === "PENDING") {
    return { label: "扫描中", tone: "info" };
  }
  if (status === "SCAN_UNAVAILABLE") {
    return { label: "扫描不可用", tone: "warning" };
  }
  if (status === "INFECTED") {
    return { label: "发现威胁", tone: "danger" };
  }
  if (status === "FAILED") {
    return { label: "扫描失败", tone: "danger" };
  }
  return { label: "扫描状态未知", tone: "neutral" };
}

export function getFileIntegrityPresentation(
  status: string | null | undefined,
): FileStatusPresentation {
  if (status === "VERIFIED") {
    return { label: "完整性已核验", tone: "success" };
  }
  if (status === "UNVERIFIED") {
    return { label: "完整性未核验", tone: "warning" };
  }
  if (status === "FAILED") {
    return { label: "完整性失败", tone: "danger" };
  }
  return { label: "完整性状态未知", tone: "neutral" };
}
