"use client";

import { useEffect, useState } from "react";

export function ContractPreparationSheetPrintButton({
  href,
}: {
  href: string;
}) {
  const [pending, setPending] = useState(false);

  return (
    <button
      className="admin-button print:hidden"
      data-contract-preparation-sheet-print-button
      disabled={pending}
      onClick={() => {
        setPending(true);
        window.location.assign(href);
      }}
      type="button"
    >
      {pending ? "正在核对状态…" : "打印 / 保存为 PDF"}
    </button>
  );
}

export function ContractPreparationSheetAutoPrint({
  enabled,
}: {
  enabled: boolean;
}) {
  const [printed, setPrinted] = useState(false);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) {
        return;
      }
      try {
        window.print();
      } finally {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete("print");
        window.history.replaceState(null, "", cleanUrl.toString());
        if (!cancelled) {
          setPrinted(true);
        }
      }
    }, 100);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled]);

  if (!enabled) {
    return null;
  }
  return (
    <span
      data-contract-preparation-auto-print={printed ? "PRINTED" : "PENDING"}
      hidden
    />
  );
}
