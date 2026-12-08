"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import type { QuoteResponseType } from "@elevator/contracts";

import { FormFeedback } from "@/components/form-feedback";
import type { CustomerQuoteResponse } from "@/modules/mvp/sales-command-claim";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";

function responseLabel(responseType: QuoteResponseType): string {
  return responseType === "INTERESTED" ? "有意向" : "请销售联系";
}

export function QuoteResponseForm({
  projectId,
  publicationId,
  currentResponse,
  expired,
}: {
  projectId: string;
  publicationId: string;
  currentResponse: CustomerQuoteResponse | null;
  expired: boolean;
}) {
  const router = useRouter();
  const [response, setResponse] = useState(currentResponse);
  const [selected, setSelected] =
    useState<QuoteResponseType>("INTERESTED");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [kind, setKind] = useState<"success" | "error" | "info">("info");

  async function submit() {
    if (pending || response || expired) {
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const result = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/quote-responses`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId,
            publicationId,
            responseType: selected,
          }),
        },
      );
      const body = (await result.json().catch(() => null)) as
        | {
            responseId?: string;
            publicationId?: string;
            responseType?: QuoteResponseType;
            createdAt?: string;
            replayed?: boolean;
            error?: { message?: string };
          }
        | null;
      if (
        !result.ok ||
        !body?.responseId ||
        !body.publicationId ||
        !body.responseType ||
        !body.createdAt
      ) {
        setKind("error");
        setMessage(
          body?.error?.message ??
            "回应暂未记录，请刷新报价后重试。",
        );
        return;
      }
      setResponse({
        id: body.responseId,
        publicationId: body.publicationId,
        responseType: body.responseType,
        createdAt: new Date(body.createdAt),
        handlingState: "PENDING",
        handledAt: null,
      });
      setKind("success");
      setMessage(
        body.replayed
          ? "系统返回了此前记录的回应。"
          : "回应已记录，销售负责人可以在工作台查看。",
      );
      router.refresh();
    } catch (error) {
      setKind("error");
      setMessage(
        error instanceof Error ? error.message : "回应提交失败。",
      );
    } finally {
      setPending(false);
    }
  }

  if (response) {
    return (
      <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium text-emerald-950">
            {response.handlingState === "HANDLED"
              ? `已处理：${responseLabel(response.responseType)}`
              : `已记录：${responseLabel(response.responseType)}`}
          </p>
          <span className="text-xs text-emerald-800">
            {response.handledAt
              ? `处理于 ${formatBusinessDateTimeLabel(
                  response.handledAt,
                )}`
              : "等待销售处理"}
          </span>
        </div>
        <p className="mt-1 text-xs text-emerald-800">
          {`回应记录于：${formatBusinessDateTimeLabel(
            response.createdAt,
          )}`}
        </p>
        <p className="mt-2 text-xs leading-5 text-emerald-900">
          {response.handlingState === "HANDLED"
            ? "销售已登记联系结果。内部跟进备注不会在客户页面展示。"
            : "回应绑定当前已发布报价，销售负责人将在工作台查看并处理。"}
        </p>
      </div>
    );
  }

  return (
    <div className="mt-4 rounded-xl border border-cyan-200 bg-cyan-50 p-4">
      <h3 className="font-semibold">对当前报价回应</h3>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        回应只记录在当前不可变报价版本上；不会视为下单、合同或技术确认。
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        {(
          [
            ["INTERESTED", "有意向", "希望继续了解当前报价"],
            ["CONTACT_REQUESTED", "请销售联系", "请销售负责人联系我"],
          ] as const
        ).map(([value, label, description]) => (
          <label
            className={
              selected === value
                ? "cursor-pointer rounded-lg border border-cyan-700 bg-white p-3"
                : "cursor-pointer rounded-lg border border-cyan-200 bg-white/70 p-3"
            }
            key={value}
          >
            <input
              checked={selected === value}
              disabled={pending || expired}
              name="responseType"
              onChange={() => setSelected(value)}
              type="radio"
              value={value}
            />
            <span className="ml-2 font-medium">{label}</span>
            <span className="mt-1 block text-xs text-slate-500">
              {description}
            </span>
          </label>
        ))}
      </div>
      <button
        className="admin-button mt-3"
        disabled={pending || expired}
        onClick={() => void submit()}
        type="button"
      >
        {expired
          ? "报价已过期，不能回应"
          : pending
            ? "正在记录…"
            : "提交当前回应"}
      </button>
      <FormFeedback kind={kind} message={message} />
    </div>
  );
}
