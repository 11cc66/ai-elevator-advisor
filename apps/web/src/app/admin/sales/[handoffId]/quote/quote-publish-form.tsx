"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";
import type { QuotePublicationRecord } from "@/modules/mvp/sales-command-claim";

function tomorrowDate(): string {
  const value = new Date();
  value.setDate(value.getDate() + 1);
  return value.toISOString().slice(0, 10);
}

export function QuotePublishForm({
  projectId,
  handoffId,
  versionId,
  publication,
}: {
  projectId: string;
  handoffId: string;
  versionId: string;
  publication: QuotePublicationRecord | null;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");

  async function submit(formData: FormData) {
    if (pending || publication) {
      return;
    }
    const validUntilDate = String(formData.get("validUntil") ?? "").trim();
    if (!validUntilDate) {
      setKind("error");
      setMessage("请选择报价有效期。");
      return;
    }
    const validUntil = new Date(`${validUntilDate}T23:59:59`).toISOString();
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/quote/publish`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            handoffId,
            versionId,
            validUntil,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string }; replayed?: boolean }
        | null;
      if (!response.ok) {
        setKind("error");
        setMessage(
          body?.error?.message ??
            "报价发布未生效。当前审核版本和费用信息已保留。",
        );
        return;
      }
      setKind("success");
      setMessage(
        body?.replayed
          ? "该报价版本已经发布，系统返回原发布记录。"
          : "报价已发布，客户现在可在自己的项目页查看。",
      );
      router.refresh();
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "报价发布请求失败。",
      );
    } finally {
      setPending(false);
    }
  }

  if (publication) {
    return (
      <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5">
        <h2 className="text-lg font-semibold text-emerald-950">报价已发布</h2>
        <p className="mt-2 text-sm leading-6 text-emerald-900">
          客户可查看当前获批版本。发布时间：
          {publication.publishedAt.toLocaleString("zh-CN")}；有效期至：
          {publication.validUntil.toLocaleString("zh-CN")}。
        </p>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-cyan-200 bg-cyan-50 p-5">
      <h2 className="text-lg font-semibold">发布给客户</h2>
      <p className="mt-2 text-sm leading-6 text-slate-700">
        仅当前已通过内部审核的版本可以发布。发布后，客户将看到该版本的报价范围、
        费用明细、总价和有效期；内部审核意见与销售备注不会公开。
      </p>
      <form
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(new FormData(event.currentTarget));
        }}
      >
        <label className="block">
          <span className="text-sm font-medium text-slate-800">
            报价有效期
          </span>
          <input
            className="admin-input mt-1"
            disabled={pending}
            min={tomorrowDate()}
            name="validUntil"
            required
            type="date"
          />
        </label>
        <button
          className="admin-button"
          disabled={pending}
          type="submit"
        >
          {pending ? "正在发布…" : "确认发布给客户"}
        </button>
      </form>
      <FormFeedback kind={kind} message={message} />
    </section>
  );
}
