import type {
  DocumentDiffFieldValue,
  DocumentDiffReport,
  DocumentDiffStatus,
} from "./document-diff";

const statusLabels: Record<DocumentDiffStatus, string> = {
  ADDED: "新增",
  MISSING: "缺失",
  CHANGED: "变更",
  UNCHANGED: "未变",
  NEEDS_REVIEW: "待核对",
};

const headers = [
  "字段名称",
  "字段键",
  "差异状态",
  "基准识别值",
  "对照识别值",
  "基准客户确认/修正值",
  "对照客户确认/修正值",
  "基准来源页码",
  "对照来源页码",
  "待核对原因",
];

function valueText(value: unknown, unit?: string | null): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "boolean") {
    return value ? "是" : "否";
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint"
  ) {
    return `${String(value)}${unit ? ` ${unit}` : ""}`;
  }
  return JSON.stringify(value);
}

function sideValues(fields: DocumentDiffFieldValue[]): string {
  if (fields.length === 0) {
    return "未识别到字段";
  }
  return fields
    .map((field, index) => {
      const prefix = fields.length > 1 ? `字段${index + 1}：` : "";
      return `${prefix}${valueText(field.value, field.unit)}`;
    })
    .join("；");
}

function customerValues(fields: DocumentDiffFieldValue[]): string {
  const values = fields
    .map((field) => {
      if (!field.customerValue) {
        return null;
      }
      const note = field.customerValue.note
        ? `（${field.customerValue.note}）`
        : "";
      return (
        `${field.customerValue.label}：` +
        `${valueText(field.customerValue.value, field.unit)}${note}`
      );
    })
    .filter((value): value is string => value !== null);
  return values.length > 0 ? values.join("；") : "未确认/修正";
}

function sourcePages(fields: DocumentDiffFieldValue[]): string {
  if (fields.length === 0) {
    return "无";
  }
  return fields
    .map((field) =>
      field.pageNumber === null ? "未知" : String(field.pageNumber),
    )
    .join("；");
}

function safeFormulaText(value: string): string {
  return /^[\u0009\u000A\u000D\u0020]*[=+\-@]/.test(value)
    ? `'${value}`
    : value;
}

export function documentDiffCsvCell(value: string): string {
  const safe = safeFormulaText(value);
  return `"${safe.replaceAll('"', '""')}"`;
}

export function createDocumentDiffCsv(report: DocumentDiffReport): string {
  const rows = report.rows.map((row) => [
    row.fieldLabel,
    row.fieldKey,
    statusLabels[row.status],
    sideValues(row.baseline),
    sideValues(row.comparison),
    customerValues(row.baseline),
    customerValues(row.comparison),
    sourcePages(row.baseline),
    sourcePages(row.comparison),
    row.pendingReasons.length > 0
      ? row.pendingReasons.join("；")
      : "无",
  ]);
  return (
    "\uFEFF" +
    [headers, ...rows]
      .map((row) => row.map(documentDiffCsvCell).join(","))
      .join("\r\n") +
    "\r\n"
  );
}
