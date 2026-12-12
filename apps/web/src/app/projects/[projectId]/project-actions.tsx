"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";

export function CreateSalesHandoffForm({
  disabledReason,
  initialBaselineExtractionId,
  initialComparisonExtractionId,
  projectId,
}: {
  disabledReason?: string | null;
  initialBaselineExtractionId?: string;
  initialComparisonExtractionId?: string;
  projectId: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [previewPending, setPreviewPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [feedbackKind, setFeedbackKind] = useState<
    "error" | "success"
  >("success");
  const hasSelectedPair = Boolean(
    initialBaselineExtractionId &&
      initialComparisonExtractionId &&
      initialBaselineExtractionId !== initialComparisonExtractionId,
  );
  const [reviewShareMode, setReviewShareMode] = useState<
    "NOT_SHARED" | "BOUND_PAIR"
  >(hasSelectedPair ? "BOUND_PAIR" : "NOT_SHARED");
  const [preview, setPreview] = useState<{
    baselineExtractionId: string;
    comparisonExtractionId: string;
    snapshotDigest: string;
    snapshotState: "SNAPSHOT_EMPTY" | "SNAPSHOT_ITEMS";
    items: Array<{
      fieldKey: string;
      fieldLabel: string;
      reviewStatus: string;
    }>;
  } | null>(null);

  async function loadPreview() {
    if (
      previewPending ||
      !initialBaselineExtractionId ||
      !initialComparisonExtractionId
    ) {
      return;
    }
    setPreview(null);
    setPreviewPending(true);
    setFeedbackKind("success");
    setMessage(null);
    try {
      const parameters = new URLSearchParams({
        baseline: initialBaselineExtractionId,
        comparison: initialComparisonExtractionId,
      });
      const response = await fetch(
        `/api/projects/${projectId}/sales-handoff/review-preview?${parameters.toString()}`,
        { cache: "no-store" },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            error?: { message?: string };
            snapshotDigest?: string;
            snapshotState?: "SNAPSHOT_EMPTY" | "SNAPSHOT_ITEMS";
            items?: unknown[];
          }
        | null;
      if (
        !response.ok ||
        !body?.snapshotDigest ||
        !body.snapshotState ||
        !Array.isArray(body.items)
      ) {
        throw new Error(
          body?.error?.message ?? "销售交接核对预览加载失败。",
        );
      }
      setPreview({
        baselineExtractionId: initialBaselineExtractionId,
        comparisonExtractionId: initialComparisonExtractionId,
        snapshotDigest: body.snapshotDigest,
        snapshotState: body.snapshotState,
        items: body.items as Array<{
          fieldKey: string;
          fieldLabel: string;
          reviewStatus: string;
        }>,
      });
      setMessage("核对摘要已加载；提交时会重新校验。");
    } catch (error) {
      setPreview(null);
      setFeedbackKind("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "销售交接核对预览加载失败。",
      );
    } finally {
      setPreviewPending(false);
    }
  }

  async function submit(formData: FormData) {
    if (
      pending ||
      disabledReason ||
      (reviewShareMode === "BOUND_PAIR" && previewPending)
    ) {
      return;
    }
    const summary = String(formData.get("summary") ?? "").trim();
    const budgetConcern =
      String(formData.get("budgetConcern") ?? "").trim() || undefined;
    if (!summary) {
      setFeedbackKind("error");
      setMessage("请填写需求与推荐摘要。");
      return;
    }
    if (summary.length > 4_000) {
      setFeedbackKind("error");
      setMessage("需求与推荐摘要不能超过 4000 个字符。");
      return;
    }
    if (budgetConcern && budgetConcern.length > 2_000) {
      setFeedbackKind("error");
      setMessage("预算事项不能超过 2000 个字符。");
      return;
    }
    if (reviewShareMode === "BOUND_PAIR" && !preview) {
      setFeedbackKind("error");
      setMessage("请先加载并确认随交接共享的核对事项。");
      return;
    }

    setPending(true);
    setFeedbackKind("success");
    setMessage(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/sales-handoff`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          summary,
          budgetConcern,
          reviewShareMode,
          baselineExtractionId:
            reviewShareMode === "BOUND_PAIR"
              ? preview?.baselineExtractionId
              : undefined,
          comparisonExtractionId:
            reviewShareMode === "BOUND_PAIR"
              ? preview?.comparisonExtractionId
              : undefined,
          reviewSnapshotDigest:
            reviewShareMode === "BOUND_PAIR"
              ? preview?.snapshotDigest
              : undefined,
        }),
      });
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      if (!response.ok) {
        throw new Error(body?.error?.message ?? "销售交接创建失败。");
      }
      setFeedbackKind("success");
      setMessage(
        reviewShareMode === "BOUND_PAIR"
          ? "销售交接已提交，并绑定本次核对摘要。"
          : "销售交接已提交，本条记录不共享差异核对事项。",
      );
      router.refresh();
    } catch (error) {
      setFeedbackKind("error");
      setMessage(error instanceof Error ? error.message : "销售交接创建失败。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <h2 className="text-lg font-semibold">提交销售交接信息</h2>
      <p className="text-sm text-slate-500">
        仅创建或更新内部跟进记录，不生成报价或合同。价格异议由负责销售人员继续确认。
      </p>
      {disabledReason ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950">
          {disabledReason}
        </p>
      ) : null}
      <fieldset className="rounded-xl border border-slate-200 bg-slate-50 p-4">
        <legend className="px-1 text-sm font-medium">核对事项共享</legend>
        <label className="flex items-start gap-2 text-sm">
          <input
            checked={reviewShareMode === "NOT_SHARED"}
            disabled={pending || Boolean(disabledReason)}
            name="reviewShareMode"
            onChange={() => {
              setReviewShareMode("NOT_SHARED");
              setPreview(null);
            }}
            type="radio"
            value="NOT_SHARED"
          />
          <span>
            不共享
            <span className="mt-1 block text-xs text-slate-500">
              不向销售发送差异核对事项。
            </span>
          </span>
        </label>
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input
            checked={reviewShareMode === "BOUND_PAIR"}
            disabled={
              pending ||
              Boolean(disabledReason) ||
              !hasSelectedPair
            }
            name="reviewShareMode"
            onChange={() => {
              setReviewShareMode("BOUND_PAIR");
              setMessage(null);
            }}
            type="radio"
            value="BOUND_PAIR"
          />
          <span>
            共享当前有序版本对的“需继续核对”事项
            <span className="mt-1 block text-xs text-slate-500">
              {hasSelectedPair
                ? "只共享字段名称和“需继续核对”状态，不共享备注、原文或文件链接。"
                : "请先从两版 PDF 差异页选择基准和对照版本。"}
            </span>
          </span>
        </label>
        {reviewShareMode === "BOUND_PAIR" && hasSelectedPair ? (
          <div className="mt-3 rounded-lg border border-cyan-200 bg-white p-3">
            <button
              className="admin-button-secondary"
              disabled={
                pending || previewPending || Boolean(disabledReason)
              }
              onClick={() => void loadPreview()}
              type="button"
            >
              {previewPending ? "正在加载…" : "加载核对摘要"}
            </button>
            {preview ? (
              <div className="mt-3 text-sm">
                <p className="font-medium">
                  {preview.snapshotState === "SNAPSHOT_EMPTY"
                    ? "本次共享没有“需继续核对”字段。"
                    : `将共享 ${preview.items.length} 个字段：`}
                </p>
                {preview.items.length > 0 ? (
                  <ul className="mt-2 space-y-1">
                    {preview.items.map((item) => (
                      <li
                        className="flex items-center justify-between rounded-md bg-cyan-50 px-2 py-1"
                        key={item.fieldKey}
                      >
                        <span>{item.fieldLabel}</span>
                        <span className="text-xs text-cyan-900">
                          需继续核对
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </fieldset>
      <label className="block text-sm font-medium">
        需求与推荐摘要
        <textarea
          className="admin-input mt-1 min-h-24"
          disabled={pending || Boolean(disabledReason)}
          maxLength={4_000}
          name="summary"
          placeholder="说明客户需求、意向方案和需要销售确认的事项"
          required
        />
      </label>
      <label className="block text-sm font-medium">
        预算异议或待沟通事项（可选）
        <textarea
          className="admin-input mt-1 min-h-20"
          disabled={pending || Boolean(disabledReason)}
          maxLength={2_000}
          name="budgetConcern"
          placeholder="例如：客户希望确认略超预算方案"
        />
      </label>
      <FormFeedback kind={feedbackKind} message={message} />
      <button
        className="admin-button"
        disabled={
          pending ||
          Boolean(disabledReason) ||
          (reviewShareMode === "BOUND_PAIR" && previewPending)
        }
        type="submit"
      >
        {pending ? "正在保存…" : "提交销售交接"}
      </button>
    </form>
  );
}
