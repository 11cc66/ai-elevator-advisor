"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import type { QuoteDraftLineCategory } from "@elevator/contracts";

import { FormFeedback } from "@/components/form-feedback";
import {
  formatMinorAsYuan,
  formatMinorAsYuanInput,
  getQuoteDraftStatusPresentation,
  isQuoteDraftEditable,
  isQuoteDraftSubmittable,
} from "@/modules/mvp/quote-draft-presentation";
import type { QuoteDraftView } from "@/modules/mvp/sales-command-claim";

const CATEGORY_FIELDS = [
  { category: "EQUIPMENT", label: "设备费用", description: "设备与随机附件" },
  {
    category: "INSTALLATION",
    label: "安装费用",
    description: "安装、调试与现场配合",
  },
  {
    category: "CIVIL_SHAFT",
    label: "土建或井道费用",
    description: "井道、底坑、门套等范围",
  },
  { category: "TAX", label: "税费", description: "本演示草稿中的税额" },
] as const satisfies ReadonlyArray<{
  category: QuoteDraftLineCategory;
  label: string;
  description: string;
}>;

function requestId(): string {
  return crypto.randomUUID();
}

export function QuoteDraftForm({
  projectId,
  handoffId,
  draft,
}: {
  projectId: string;
  handoffId: string;
  draft: QuoteDraftView | null;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<"save" | "submit" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const latest = draft?.currentVersion ?? null;
  const editable = latest ? isQuoteDraftEditable(latest.status) : true;
  const locked = !editable;
  const submittable = latest
    ? isQuoteDraftSubmittable(latest.status)
    : false;

  async function save(formData: FormData) {
    if (pending || locked) {
      return;
    }
    setPending("save");
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/quote`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": requestId(),
          },
          body: JSON.stringify({
            projectId,
            handoffId,
            scope: String(formData.get("scope") ?? ""),
            lines: CATEGORY_FIELDS.map((field) => ({
              category: field.category,
              description: String(
                formData.get(`${field.category}Description`) ?? "",
              ),
              amountYuan: String(
                formData.get(`${field.category}Amount`) ?? "",
              ),
            })),
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string }; version?: number; replayed?: boolean }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? `服务端已核算并保存报价草稿 v${body?.version ?? ""}${
              body?.replayed ? "（幂等重放）" : ""
            }。`
          : body?.error?.message ?? "报价草稿保存失败，请保留内容并刷新上下文。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "报价草稿保存失败。",
      );
    } finally {
      setPending(null);
    }
  }

  async function submit() {
    if (pending || !latest || !submittable) {
      return;
    }
    setPending("submit");
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/quote/submit`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": requestId(),
          },
          body: JSON.stringify({
            projectId,
            handoffId,
            draftVersionId: latest.id,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            error?: { message?: string };
            version?: number;
            replayed?: boolean;
          }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? `报价草稿 v${body?.version ?? latest.version} 已提交内部审核${
              body?.replayed ? "（幂等重放）" : ""
            }。客户不可见。`
          : body?.error?.message ?? "提交内部审核失败。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "提交内部审核失败。",
      );
    } finally {
      setPending(null);
    }
  }

  function lineDefaults(category: QuoteDraftLineCategory) {
    const line = latest?.lines.find((entry) => entry.category === category);
    return {
      description: line?.description ?? "",
      amount: line ? formatMinorAsYuanInput(line.amountMinor) : "0.00",
    };
  }

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void save(new FormData(event.currentTarget));
      }}
    >
      {latest?.status === "INTERNAL_REVIEW_PENDING" ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950">
          当前报价草稿已提交内部审核，版本字段已锁定。客户无法查看。
        </p>
      ) : null}
      {latest?.status === "INTERNAL_REVIEW_APPROVED" ? (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm leading-6 text-emerald-950">
          当前版本已通过内部审核并锁定，不能再生成替代草稿。客户仍不可见。
        </p>
      ) : null}
      {latest?.revision ? (
        <p className="rounded-xl border border-cyan-200 bg-cyan-50 p-4 text-sm leading-6 text-cyan-950">
          当前版本关联客户调整回应{" "}
          <span className="break-all text-xs">
            {latest.revision.sourceResponseId}
          </span>
          。在修订版本通过审核并由销售手动发布前，客户仍只看到上一已发布版本。
        </p>
      ) : null}
      {latest?.status === "INTERNAL_REVIEW_REJECTED" ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm leading-6 text-rose-950">
          <p className="font-medium">
            {getQuoteDraftStatusPresentation(latest.status).label}
          </p>
          <p className="mt-1">
            退回原因：
            {latest.review?.reason ?? "审核记录缺失，请停止提交并联系审核人员。"}
          </p>
          <p className="mt-1">
            可修改下方内容并保存，系统会基于该退回版本创建新草稿。
          </p>
        </div>
      ) : null}
      <label className="block">
        <span className="text-sm font-medium text-slate-800">
          报价范围
        </span>
        <textarea
          className="admin-input mt-2 min-h-24"
          defaultValue={latest?.scope ?? ""}
          disabled={Boolean(pending) || locked}
          maxLength={4_000}
          name="scope"
          placeholder="例如：含设备、安装、井道土建配合与调试；不含电力增容、勘察和结构加固。"
          required
        />
      </label>

      <div className="grid gap-4 md:grid-cols-2">
        {CATEGORY_FIELDS.map((field) => {
          const defaults = lineDefaults(field.category);
          return (
            <fieldset
              className="rounded-xl border border-slate-200 bg-slate-50 p-4"
              key={field.category}
            >
              <legend className="px-1 text-sm font-semibold text-slate-900">
                {field.label}
              </legend>
              <p className="mt-1 text-xs text-slate-500">
                {field.description}
              </p>
              <label className="mt-3 block text-xs font-medium text-slate-700">
                费用说明
                <input
                  className="admin-input mt-1"
                  defaultValue={defaults.description}
                  disabled={Boolean(pending) || locked}
                  maxLength={500}
                  name={`${field.category}Description`}
                  required
                />
              </label>
              <label className="mt-3 block text-xs font-medium text-slate-700">
                金额（人民币元）
                <input
                  className="admin-input mt-1"
                  defaultValue={defaults.amount}
                  disabled={Boolean(pending) || locked}
                  inputMode="decimal"
                  name={`${field.category}Amount`}
                  pattern="^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$"
                  required
                />
              </label>
            </fieldset>
          );
        })}
      </div>

      {latest ? (
        <div className="grid gap-3 rounded-xl border border-cyan-200 bg-cyan-50 p-4 text-sm md:grid-cols-3">
          <p>
            <span className="block text-xs text-cyan-800">小计</span>
            <strong>{formatMinorAsYuan(latest.subtotalAmountMinor)}</strong>
          </p>
          <p>
            <span className="block text-xs text-cyan-800">税费</span>
            <strong>{formatMinorAsYuan(latest.taxAmountMinor)}</strong>
          </p>
          <p>
            <span className="block text-xs text-cyan-800">
              服务端核算总额
            </span>
            <strong>{formatMinorAsYuan(latest.totalAmountMinor)}</strong>
          </p>
        </div>
      ) : (
        <p className="rounded-xl border border-cyan-200 bg-cyan-50 p-4 text-sm text-cyan-950">
          首次保存时，服务端将重新读取当前已确认需求和有效
          SelectionRun，并在同一事务中绑定报价草稿。
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <button
          className="admin-button"
          disabled={Boolean(pending) || locked}
          type="submit"
        >
          {pending === "save"
            ? "正在核算并保存…"
            : latest?.status === "INTERNAL_REVIEW_REJECTED"
              ? "基于退回版本创建新草稿"
              : "保存为新版本"}
        </button>
        <button
          className="admin-button-secondary"
          disabled={
            Boolean(pending) ||
            !latest ||
            !submittable
          }
          onClick={() => void submit()}
          type="button"
        >
          {pending === "submit"
            ? "正在提交…"
            : latest?.status === "INTERNAL_REVIEW_PENDING"
              ? "已提交内部审核"
              : latest?.status === "INTERNAL_REVIEW_REJECTED"
                ? "请先保存新草稿"
                : latest?.status === "INTERNAL_REVIEW_APPROVED"
                  ? "内部审核已通过"
              : "提交内部审核"}
        </button>
      </div>
      <FormFeedback kind={kind} message={message} />
    </form>
  );
}

