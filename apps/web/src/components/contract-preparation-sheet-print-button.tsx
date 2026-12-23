"use client";

export function ContractPreparationSheetPrintButton() {
  return (
    <button
      className="admin-button print:hidden"
      data-contract-preparation-sheet-print-button
      onClick={() => window.print()}
      type="button"
    >
      打印 / 保存为 PDF
    </button>
  );
}
