"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import type { SurveyChecklistItemRecord } from "@/modules/mvp/sales-command-claim";
import { FormFeedback } from "@/components/form-feedback";
import { StatusBadge } from "@/components/status-badge";

export function SurveyChecklistManager({
  projectId,
  handoffId,
  attendanceId,
  items,
}: {
  projectId: string;
  handoffId: string;
  attendanceId: string;
  items: SurveyChecklistItemRecord[];
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");
  const [message, setMessage] = useState<string | null>(null);

  async function addItem(formData: FormData) {
    if (pending) {
      return;
    }
    const label = String(formData.get("label") ?? "").trim();
    if (!label) {
      setKind("error");
      setMessage("请填写待补资料名称。");
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/survey-attendance/${encodeURIComponent(attendanceId)}/checklist-items`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            handoffId,
            attendanceId,
            label,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? "待补资料已添加。"
          : body?.error?.message ?? "待补资料添加失败。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "待补资料添加失败。",
      );
    } finally {
      setPending(false);
    }
  }

  async function markReceived(itemId: string) {
    if (pending) {
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/survey-attendance/${encodeURIComponent(attendanceId)}/checklist-items/${encodeURIComponent(itemId)}/received`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            handoffId,
            attendanceId,
            itemId,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      setKind(response.ok ? "success" : "error");
      setMessage(
        response.ok
          ? "已登记资料收到。"
          : body?.error?.message ?? "资料收到登记失败。",
      );
      if (response.ok) {
        router.refresh();
      }
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "资料收到登记失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-semibold text-amber-950">待补资料清单</p>
          <p className="mt-1 text-xs text-amber-900">
            客户可查看名称和收到状态；附件继续使用私有资料上传链路。
          </p>
        </div>
        <StatusBadge
          label={`${items.filter((item) => item.status === "PENDING").length} 项待补`}
          tone={items.some((item) => item.status === "PENDING") ? "warning" : "success"}
        />
      </div>
      {items.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {items.map((item) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2"
              key={item.id}
            >
              <div>
                <p className="text-sm font-medium">{item.label}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {item.status === "RECEIVED" && item.receivedAt
                    ? `已收到：${item.receivedAt.toLocaleString("zh-CN")}`
                    : "等待资料"}
                </p>
              </div>
              {item.status === "PENDING" ? (
                <button
                  className="admin-button-secondary"
                  disabled={pending}
                  onClick={() => void markReceived(item.id)}
                  type="button"
                >
                  登记已收到
                </button>
              ) : (
                <StatusBadge label="已收到" tone="success" />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-slate-600">尚未添加待补资料。</p>
      )}
      <form
        className="mt-4 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void addItem(new FormData(event.currentTarget));
        }}
      >
        <label className="min-w-64 flex-1">
          <span className="text-xs font-medium text-slate-700">
            新增待补资料
          </span>
          <input
            className="admin-input mt-1"
            disabled={pending}
            maxLength={500}
            name="label"
            placeholder="例如：井道尺寸图、电源容量资料"
            required
          />
        </label>
        <button className="admin-button" disabled={pending} type="submit">
          {pending ? "正在保存…" : "添加待补项"}
        </button>
      </form>
      <FormFeedback kind={kind} message={message} />
    </div>
  );
}
