"use client";

export function PrintReportButton() {
  return (
    <button
      className="admin-button-secondary report-no-print"
      onClick={() => window.print()}
      type="button"
    >
      打印 / 另存为 PDF
    </button>
  );
}
