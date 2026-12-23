"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  QUOTE_RESPONSE_ADJUSTMENT_NOTE_MAX_LENGTH,
  quoteResponseTypeSchema,
  type QuoteResponseType,
} from "@elevator/contracts";

import { FormFeedback } from "@/components/form-feedback";
import { quoteResponseLabels } from "@/modules/mvp/quote-response-labels";
import type { CustomerQuoteResponse } from "@/modules/mvp/sales-command-claim";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";

const refreshRequiredCodes = new Set([
  "QUOTE_RESPONSE_ALREADY_RECORDED",
  "QUOTE_RESPONSE_CONTEXT_STALE",
  "QUOTE_RESPONSE_PUBLICATION_NOT_FOUND",
  "QUOTE_RESPONSE_QUOTE_EXPIRED",
]);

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
  const [optimisticResponse, setOptimisticResponse] =
    useState<CustomerQuoteResponse | null>(null);
  const response = currentResponse ?? optimisticResponse;
  const [selected, setSelected] =
    useState<QuoteResponseType | null>(null);
  const [adjustmentNote, setAdjustmentNote] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const responseDisabled = pending || expired || refreshRequired;

  useEffect(() => {
    setSelected(null);
    setAdjustmentNote("");
    setOptimisticResponse(null);
    setMessage(null);
    setRefreshRequired(false);
  }, [publicationId]);

  async function submit() {
    if (responseDisabled || response || selected === null) {
      return;
    }
    const trimmedAdjustmentNote =
      selected === "ADJUSTMENT_REQUESTED"
        ? adjustmentNote.trim()
        : "";
    if (
      selected === "ADJUSTMENT_REQUESTED" &&
      Array.from(trimmedAdjustmentNote).length >
        QUOTE_RESPONSE_ADJUSTMENT_NOTE_MAX_LENGTH
    ) {
      setMessage("调整说明不能超过 300 个字符。");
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
            ...(trimmedAdjustmentNote
              ? { adjustmentNote: trimmedAdjustmentNote }
              : {}),
          }),
        },
      );
      const body = (await result.json().catch(() => null)) as
        | {
            responseId?: string;
            publicationId?: string;
            responseType?: QuoteResponseType;
            adjustmentNote?: string | null;
            createdAt?: string;
            error?: { code?: string; message?: string };
          }
        | null;
      if (!result.ok) {
        if (body?.error?.code && refreshRequiredCodes.has(body.error.code)) {
          setRefreshRequired(true);
          setMessage("当前报价或回应状态已变化。请刷新报价，查看最新状态。");
        } else {
          setMessage(body?.error?.message ?? "回应提交失败，请重试。");
        }
        return;
      }

      const responseType = quoteResponseTypeSchema.safeParse(body?.responseType);
      const createdAt = new Date(body?.createdAt ?? "");
      const returnedAdjustmentNote = body?.adjustmentNote;
      if (
        !body?.responseId ||
        body.publicationId !== publicationId ||
        !responseType.success ||
        !Number.isFinite(createdAt.getTime()) ||
        (returnedAdjustmentNote !== undefined &&
          returnedAdjustmentNote !== null &&
          (typeof returnedAdjustmentNote !== "string" ||
            Array.from(returnedAdjustmentNote).length === 0 ||
            Array.from(returnedAdjustmentNote).length >
              QUOTE_RESPONSE_ADJUSTMENT_NOTE_MAX_LENGTH ||
            returnedAdjustmentNote.trim().length === 0 ||
            responseType.data !== "ADJUSTMENT_REQUESTED"))
      ) {
        setRefreshRequired(true);
        setMessage("暂时无法确认回应是否已记录。请刷新报价，查看最新状态。");
        return;
      }
      const responseAdjustmentNote =
        returnedAdjustmentNote === undefined
          ? trimmedAdjustmentNote || null
          : returnedAdjustmentNote;
      setOptimisticResponse({
        id: body.responseId,
        publicationId,
        responseType: responseType.data,
        adjustmentNote: responseAdjustmentNote,
        createdAt,
        handlingState: "PENDING",
        handledAt: null,
      });
      router.refresh();
    } catch {
      setMessage("回应提交失败，请重试。");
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
              ? `已处理：${quoteResponseLabels[response.responseType].label}`
              : `已记录：${quoteResponseLabels[response.responseType].label}`}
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
            ? "销售已登记处理结果。内部跟进备注不会在客户页面展示。"
            : "回应绑定当前已发布报价，销售负责人将在工作台查看并处理。"}
        </p>
        {response.responseType === "ADJUSTMENT_REQUESTED" &&
        response.adjustmentNote ? (
          <div
            className="mt-3 rounded-lg border border-emerald-200 bg-white p-3"
            data-quote-response-adjustment-note
          >
            <p className="text-xs font-medium text-emerald-900">
              我提交的调整说明
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-emerald-950">
              {response.adjustmentNote}
            </p>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mt-4 rounded-xl border border-cyan-200 bg-cyan-50 p-4">
      <h3 className="font-semibold">对当前报价回应</h3>
      <p className="mt-1 text-xs leading-5 text-slate-600">
        请选择一项后提交。回应仅对应当前报价版本，不代表下单或确认合同及技术方案。
      </p>
      <fieldset
        className="mt-3 grid gap-2 sm:grid-cols-2"
        disabled={responseDisabled}
      >
        <legend className="sr-only">选择报价回应</legend>
        {quoteResponseTypeSchema.options.map((value) => {
          const { label, description } = quoteResponseLabels[value];
          return (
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
                name="responseType"
                onChange={() => {
                  setSelected(value);
                  if (value !== "ADJUSTMENT_REQUESTED") {
                    setAdjustmentNote("");
                  }
                }}
                type="radio"
                value={value}
              />
              <span className="ml-2 font-medium">{label}</span>
              <span className="mt-1 block text-xs text-slate-500">
                {description}
              </span>
            </label>
          );
        })}
      </fieldset>
      {selected === "ADJUSTMENT_REQUESTED" ? (
        <div className="mt-3">
          <label
            className="text-sm font-medium text-slate-800"
            htmlFor="quote-adjustment-note"
          >
            调整说明（可选）
          </label>
          <textarea
            className="admin-input mt-1 min-h-24"
            disabled={responseDisabled}
            id="quote-adjustment-note"
            maxLength={QUOTE_RESPONSE_ADJUSTMENT_NOTE_MAX_LENGTH}
            name="adjustmentNote"
            onChange={(event) => setAdjustmentNote(event.target.value)}
            placeholder="例如：希望调整安装范围或费用项。最多 300 字。"
            value={adjustmentNote}
          />
          <p className="mt-1 text-right text-xs text-slate-500">
            {adjustmentNote.length}/{QUOTE_RESPONSE_ADJUSTMENT_NOTE_MAX_LENGTH}
          </p>
        </div>
      ) : null}
      <button
        className="admin-button mt-3"
        disabled={responseDisabled || selected === null}
        onClick={() => void submit()}
        type="button"
      >
        {expired
          ? "报价已过期，不能回应"
          : pending
            ? "正在记录…"
            : "提交当前回应"}
      </button>
      <FormFeedback kind="error" message={expired ? null : message} />
      {refreshRequired && !expired ? (
        <button
          className="admin-button-secondary mt-3"
          disabled={refreshing}
          onClick={() => startRefresh(() => router.refresh())}
          type="button"
        >
          {refreshing ? "正在刷新报价…" : "刷新报价"}
        </button>
      ) : null}
    </div>
  );
}
