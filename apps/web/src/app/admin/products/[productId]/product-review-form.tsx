"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

const DECISION_LABELS: Record<string, string> = {
  VERIFIED: "通过审核（已审核）",
  UNVERIFIED: "退回待补充（待审核）",
  EXPIRED: "标记失效（已过期）",
};

export function ProductReviewForm({
  productId,
  candidateVersion,
}: {
  productId: string;
  candidateVersion: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setPending(true);
    setMessage(null);
    const form = new FormData(formElement);
    const decision = String(form.get("decision") ?? "");
    const note = String(form.get("note") ?? "").trim();
    if (!decision || !note) {
      setMessage("请选择审核结果并填写审核说明。");
      setPending(false);
      return;
    }
    try {
      const response = await fetch(
        `/api/admin/catalog/products/${productId}/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decision,
            note,
            candidateVersion: candidateVersion.trim(),
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      if (!response.ok) {
        throw new Error(body?.error?.message ?? "审核结果保存失败。");
      }
      setMessage(
        `人工审核结果已保存：${DECISION_LABELS[decision] ?? decision}。`,
      );
      formElement.reset();
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "审核结果保存失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="grid gap-4 rounded-2xl border border-cyan-200 bg-cyan-50/40 p-5"
      data-product-review-form
      onSubmit={submit}
    >
      <div>
        <h2 className="text-xl font-semibold">人工审核</h2>
        <p
          className="mt-2 text-xs leading-5 text-slate-500"
          data-review-candidate-version={candidateVersion}
        >
          本次审核候选版本：
          <code className="break-all rounded bg-white px-1.5 py-0.5 text-slate-700">
            {candidateVersion}
          </code>
        </p>
        <p className="mt-1 text-sm leading-6 text-slate-600">
          审核只确认资料来源、字段和缺失项记录是否可信；通过审核不等于工程适配或正式报价。缺少关键参数的记录即使通过审核，选型中仍会标为“关键规格未知”。
        </p>
      </div>
      <label className="text-sm font-medium">
        审核结果
        <select
          className="admin-input mt-1"
          defaultValue=""
          name="decision"
          required
        >
          <option disabled value="">
            请选择审核结果
          </option>
          <option value="VERIFIED">通过审核（已审核）</option>
          <option value="UNVERIFIED">退回待补充（待审核）</option>
          <option value="EXPIRED">标记失效（已过期）</option>
        </select>
      </label>
      <label className="text-sm font-medium">
        审核说明
        <textarea
          className="admin-input mt-1 min-h-24"
          name="note"
          placeholder="记录来源核对情况、缺失项或退回原因；不得把未公开参数写成已确认"
          required
        />
      </label>
      {message ? (
        <p className="text-sm text-cyan-900">{message}</p>
      ) : null}
      <button className="admin-button" disabled={pending} type="submit">
        {pending ? "正在保存审核结果…" : "提交人工审核"}
      </button>
    </form>
  );
}
