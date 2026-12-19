"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { FormFeedback } from "@/components/form-feedback";

function requestId(): string {
  return crypto.randomUUID();
}

export function QuoteRevisionCreateForm({
  projectId,
  handoffId,
  quoteResponseId,
  quotePublicationId,
  sourceVersion,
}: {
  projectId: string;
  handoffId: string;
  quoteResponseId: string;
  quotePublicationId: string;
  sourceVersion: number;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");

  async function createRevision() {
    if (pending) {
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/sales/${encodeURIComponent(handoffId)}/quote/revisions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": requestId(),
          },
          body: JSON.stringify({
            projectId,
            handoffId,
            quoteResponseId,
            quotePublicationId,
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
      if (!response.ok) {
        setKind("error");
        setMessage(
          body?.error?.message ??
            "修订草稿暂未创建，已保留原报价与客户回应。",
        );
        return;
      }
      setKind("success");
      setMessage(
        body?.replayed
          ? `该客户调整请求已关联修订草稿 v${body.version ?? ""}，未重复创建。`
          : `已基于报价 v${sourceVersion} 创建修订草稿 v${body?.version ?? ""}。请核对并编辑后再提交内部审核。`,
      );
      router.refresh();
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "修订草稿创建请求失败。",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className="mt-4 rounded-xl border border-cyan-200 bg-cyan-50 p-4"
      data-quote-revision-create
    >
      <h3 className="font-semibold text-cyan-950">创建修订报价草稿</h3>
      <p className="mt-1 text-xs leading-5 text-cyan-900">
        修订草稿会绑定当前已发布报价 v{sourceVersion} 与本次客户调整回应。
        草稿和审核中的版本不会展示给客户；重复点击不会生成第二份草稿。
      </p>
      <button
        className="admin-button mt-3"
        disabled={pending}
        onClick={() => void createRevision()}
        type="button"
      >
        {pending ? "正在创建修订草稿…" : "创建修订草稿"}
      </button>
      <FormFeedback kind={kind} message={message} />
    </div>
  );
}
