function nonEmpty(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

export function documentDiffFieldAnchorId(fieldId: string): string {
  return `extraction-field-${encodeURIComponent(fieldId)}`;
}

export function documentDiffFieldSourceLabel(
  href: string | null,
): "查看来源" | "来源不可用" {
  return href ? "查看来源" : "来源不可用";
}

export function documentDiffFieldSourceHref(input: {
  projectId: string | null | undefined;
  fileId: string | null | undefined;
  fileVersionId: string | null | undefined;
  extractionId: string | null | undefined;
  fieldId: string | null | undefined;
}): string | null {
  const projectId = nonEmpty(input.projectId);
  const fileId = nonEmpty(input.fileId);
  const fileVersionId = nonEmpty(input.fileVersionId);
  const extractionId = nonEmpty(input.extractionId);
  const fieldId = nonEmpty(input.fieldId);
  if (!projectId || !fileId || !fileVersionId || !extractionId || !fieldId) {
    return null;
  }
  return (
    `/projects/${encodeURIComponent(projectId)}` +
    `/files/${encodeURIComponent(fileId)}` +
    `/versions/${encodeURIComponent(fileVersionId)}` +
    `/extractions/${encodeURIComponent(extractionId)}` +
    `?field=${encodeURIComponent(fieldId)}` +
    `#${documentDiffFieldAnchorId(fieldId)}`
  );
}
