"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

import { FormFeedback } from "@/components/form-feedback";
import { navigateWithOnboardingFade } from "@/components/onboarding-transition";
import { StatusBadge } from "@/components/status-badge";
import {
  applyServerRequirementToDraft,
  collectRequirementClearFields,
  createRequirementFormValues,
  hasUnsavedRequirementEdits,
  type AdvisorRequirementSnapshot,
  type RequirementFormFieldKey,
  type RequirementFormValues,
} from "@/modules/advisor/form-state";
import { getGuidedQuestions } from "@/modules/advisor/guided-questions";
import {
  validateRequirementForm,
  type RequirementNumericField,
} from "@/modules/advisor/form-validation";
import {
  getAdvisorProviderPresentation,
  getAdvisorProviderSourcePresentation,
  getMissingFieldLabels,
  getRequirementFieldLabel,
  getRequirementStatusPresentation,
  getScenarioPresentation,
} from "@/modules/workbench/presentation";
import {
  getAdvisorChatAttachmentStatusPresentation,
  type AdvisorChatAttachment,
  type AdvisorChatAttachmentStatus,
} from "@/modules/files/advisor-chat-attachment-presentation";
import {
  UploadApiError,
  clearUploadDraft,
  createUploadIntent,
  declaredMimeType,
  fileFingerprint,
  putUpload,
  readUploadDraft,
  writeUploadDraft,
} from "@/modules/files/web-upload-client";

import { GuidedQuestionCard } from "./guided-question-card";

interface Message {
  id: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  provider: "MOCK" | "REAL_PROVIDER";
  structuredPayload?: unknown;
  createdAt: string;
}

interface LocalUploadCard {
  key: string;
  fileName: string;
  status: AdvisorChatAttachmentStatus;
  extractionHref: string | null;
  error: string | null;
  fileId: string | null;
}

const MESSAGE_STYLES: Record<Message["role"], { label: string; bubble: string }> = {
  USER: {
    label: "你",
    bubble: "rounded-br-md bg-cyan-100 text-slate-900",
  },
  ASSISTANT: {
    label: "AI 顾问",
    bubble: "rounded-bl-md bg-slate-100 text-slate-900",
  },
  SYSTEM: {
    label: "系统提示",
    bubble: "border border-slate-200 bg-white text-slate-700",
  },
};

export function AdvisorChat({
  projectId,
  conversationId,
  initialMessages,
  initialRequirement,
  guided = false,
  initialAttachments = [],
  attachmentTotalCount = 0,
  canReadFiles = false,
  canUploadFiles = false,
}: {
  projectId: string;
  conversationId: string;
  initialMessages: Message[];
  initialRequirement: AdvisorRequirementSnapshot | null;
  guided?: boolean;
  initialAttachments?: AdvisorChatAttachment[];
  attachmentTotalCount?: number;
  canReadFiles?: boolean;
  canUploadFiles?: boolean;
}) {
  const router = useRouter();
  const [messages, setMessages] = useState(initialMessages);
  const [requirement, setRequirement] =
    useState<AdvisorRequirementSnapshot | null>(initialRequirement);
  const [formValues, setFormValues] =
    useState<RequirementFormValues>(() =>
      createRequirementFormValues(initialRequirement),
    );
  const [dirtyFields, setDirtyFields] = useState<
    Set<RequirementFormFieldKey>
  >(new Set());
  const [conflictFields, setConflictFields] = useState<
    RequirementFormFieldKey[]
  >([]);
  const [text, setText] = useState("");
  const [showFields, setShowFields] = useState(false);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const textInputRef = useRef<HTMLTextAreaElement>(null);
  const siteConditionsInputRef = useRef<HTMLTextAreaElement>(null);
  const [deferredQuestions, setDeferredQuestions] = useState<string[]>([]);
  const [attachments, setAttachments] =
    useState<AdvisorChatAttachment[]>(initialAttachments);
  const [localUploads, setLocalUploads] = useState<LocalUploadCard[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [draftReady, setDraftReady] = useState(false);
  const draftStorageKey = `elevator-advisor-draft:${projectId}:${conversationId}`;
  useEffect(() => {
    const transcript = transcriptRef.current;
    if (guided && transcript) {
      transcript.scrollTop = transcript.scrollHeight;
    }
  }, [guided, messages]);

  useEffect(() => {
    setAttachments(initialAttachments);
  }, [initialAttachments]);

  useEffect(() => {
    try {
      const saved = window.sessionStorage.getItem(draftStorageKey);
      if (saved) {
        setText((current) => (current ? current : saved));
      }
    } catch {
      // Ignore storage failures (private mode / quota).
    }
    setDraftReady(true);
  }, [draftStorageKey]);

  useEffect(() => {
    if (!draftReady) return;
    try {
      if (text) {
        window.sessionStorage.setItem(draftStorageKey, text);
      } else {
        window.sessionStorage.removeItem(draftStorageKey);
      }
    } catch {
      // Ignore storage failures (private mode / quota).
    }
  }, [draftReady, draftStorageKey, text]);

  const waitingForRecognition =
    localUploads.some(
      (upload) =>
        upload.status === "UPLOADING" ||
        (upload.status === "RECOGNIZING" &&
          (upload.fileId === null ||
            !attachments.some(
              (attachment) => attachment.fileId === upload.fileId,
            ))),
    ) || attachments.some((attachment) => attachment.status === "RECOGNIZING");

  useEffect(() => {
    if (!waitingForRecognition) return;
    const timer = window.setInterval(() => router.refresh(), 2500);
    return () => window.clearInterval(timer);
  }, [router, waitingForRecognition]);
  const [error, setError] = useState<string | null>(null);
  const [errorScope, setErrorScope] = useState<"chat" | "form" | null>(
    null,
  );
  const [success, setSuccess] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<RequirementNumericField, string>>
  >({});
  const [operation, setOperation] = useState<
    "idle" | "sending" | "saving" | "confirming" | "selecting"
  >("idle");
  const pending = operation !== "idle";
  const hasUnsavedChanges = hasUnsavedRequirementEdits(dirtyFields);
  const scenario = requirement
    ? getScenarioPresentation(requirement.installationScenario)
    : null;

  function updateField(
    field: RequirementFormFieldKey,
    value: string,
  ) {
    setFormValues((current) => ({
      ...current,
      [field]: value,
    }));
    setDirtyFields((current) => {
      const next = new Set(current);
      next.add(field);
      return next;
    });
  }

  function acceptServerRequirement(
    next: AdvisorRequirementSnapshot,
    options: {
      preserveDirty: boolean;
    },
  ): {
    conflictFields: RequirementFormFieldKey[];
    reviewFields: RequirementFormFieldKey[];
  } {
    if (!requirement || !options.preserveDirty) {
      setFormValues(createRequirementFormValues(next));
      setDirtyFields(new Set());
      setConflictFields([]);
      setRequirement(next);
      return {
        conflictFields: [],
        reviewFields: [],
      };
    }
    const merged = applyServerRequirementToDraft({
      currentValues: formValues,
      dirtyFields,
      previousRequirement: requirement,
      nextRequirement: next,
    });
    setFormValues(merged.values);
    setConflictFields(merged.conflictFields);
    setRequirement(next);
    return {
      conflictFields: merged.conflictFields,
      reviewFields: merged.reviewFields,
    };
  }

  async function synchroniseLatestRequirementAfterConflict(): Promise<void> {
    const response = await fetch(
      `/api/projects/${projectId}/requirements`,
      {
        method: "GET",
        cache: "no-store",
      },
    );
    const body = (await response.json().catch(() => null)) as
      | {
          requirement?: AdvisorRequirementSnapshot | null;
          error?: { message?: string };
        }
      | null;
    if (!response.ok || !body?.requirement) {
      throw new Error(
        body?.error?.message ??
          "最新版需求同步失败，请保留当前输入后手动重试。",
      );
    }
    const merged = acceptServerRequirement(body.requirement, {
      preserveDirty: true,
    });
    setConflictFields(merged.reviewFields);
    setErrorScope("chat");
    setSuccess(null);
    setError(
      "需求已在其他页面更新，已同步到最新需求版本" +
        ` v${body.requirement.version}。` +
        (merged.reviewFields.length > 0
          ? `请核对以下字段后再次发送：${merged.reviewFields
              .map((field) => getRequirementFieldLabel(field))
              .join("、")}。`
          : "请核对后再次发送。"),
    );
  }

  async function send(content = text, guidedChoiceId?: string) {
    const submitted = content.trim();
    if (pending || !submitted) return;
    if (submitted.length > 4_000) {
      setErrorScope("chat");
      setError("消息不能超过 4000 个字符。");
      return;
    }
    setOperation("sending");
    setError(null);
    setErrorScope(null);
    setSuccess(null);
    try {
      const response = await fetch(
        `/api/projects/${projectId}/advisor/conversations/${conversationId}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content: submitted,
            guidedChoiceId,
            expectedRequirementVersion: requirement?.version,
          }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            assistantMessage?: Message;
            requirement?: AdvisorRequirementSnapshot;
            error?: { code?: string; message?: string };
          }
        | null;
      if (!response.ok || !body?.assistantMessage || !body.requirement) {
        throw Object.assign(
          new Error(body?.error?.message ?? "发送失败。"),
          {
            responseStatus: response.status,
            responseCode: body?.error?.code,
          },
        );
      }
      setMessages((current) => [
        ...current,
        {
          id: `local-user-${Date.now()}`,
          role: "USER",
          content: submitted,
          provider: "MOCK",
          createdAt: new Date().toISOString(),
        },
        body.assistantMessage as Message,
      ]);
      const synchronised = acceptServerRequirement(body.requirement, {
        preserveDirty: true,
      });
      if (!guidedChoiceId) setText("");
      setSuccess(
        synchronised.conflictFields.length > 0
          ? null
          : guidedChoiceId
            ? "已记录选择。"
            : body.assistantMessage.provider === "MOCK"
              ? "Mock AI 已更新结构化需求。"
              : "顾问已更新结构化需求。",
      );
    } catch (sendError) {
      if (
        sendError instanceof Error &&
        "responseStatus" in sendError &&
        sendError.responseStatus === 409 &&
        "responseCode" in sendError &&
        sendError.responseCode === "REQUIREMENT_VERSION_CONFLICT"
      ) {
        try {
          await synchroniseLatestRequirementAfterConflict();
          return;
        } catch (syncError) {
          setErrorScope("chat");
          setError(
            syncError instanceof Error
              ? syncError.message
              : "最新版需求同步失败。",
          );
          return;
        }
      }
      setErrorScope("chat");
      setError(sendError instanceof Error ? sendError.message : "发送失败。");
    } finally {
      setOperation("idle");
    }
  }

  async function saveRequirement() {
    if (pending || !requirement) {
      return;
    }
    const validation = validateRequirementForm({
      floorCount: formValues.floorCount,
      stopCount: formValues.stopCount,
      floorHeight: formValues.floorHeight,
      buildingHeight: formValues.buildingHeight,
      shaftWidthMm: formValues.shaftWidthMm,
      shaftDepthMm: formValues.shaftDepthMm,
      pitDepthMm: formValues.pitDepthMm,
      overheadMm: formValues.overheadMm,
      budgetMin: formValues.budgetMin,
      budgetMax: formValues.budgetMax,
    });
    setFieldErrors(validation.errors);
    if (!validation.valid) {
      setErrorScope("form");
      setError("请先修正标红的数值字段。");
      setSuccess(null);
      return;
    }

    const clearFields = collectRequirementClearFields({
      currentValues: formValues,
      requirement,
    });
    const payload = {
      expectedVersion: requirement.version,
      clearFields,
      buildingUse: formValues.buildingUse.trim() || undefined,
      buildingType: formValues.buildingType.trim() || undefined,
      ...validation.values,
      externalInstallationAllowed:
        formValues.externalInstallationAllowed === ""
          ? undefined
          : formValues.externalInstallationAllowed === "true",
      wheelchairAccessRequired:
        formValues.wheelchairAccessRequired === ""
          ? undefined
          : formValues.wheelchairAccessRequired === "true",
      buildingDescription:
        formValues.buildingDescription.trim() || undefined,
      siteConditions:
        formValues.siteConditions.trim() || undefined,
      drawingStatus:
        formValues.drawingStatus || undefined,
      existingElevatorDescription:
        formValues.existingElevatorDescription.trim() || undefined,
      renovationGoal:
        formValues.renovationGoal.trim() || undefined,
    };
    setOperation("saving");
    setError(null);
    setErrorScope(null);
    setSuccess(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/requirements`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as
        | {
            requirement?: AdvisorRequirementSnapshot;
            error?: { message?: string };
          }
        | null;
      if (!response.ok || !body?.requirement) {
        throw new Error(body?.error?.message ?? "需求保存失败。");
      }
      acceptServerRequirement(body.requirement, {
        preserveDirty: false,
      });
      setSuccess("需求修改已保存。");
      router.refresh();
    } catch (saveError) {
      setErrorScope("form");
      setError(
        saveError instanceof Error
          ? saveError.message
          : "需求保存失败。",
      );
      setSuccess(null);
    } finally {
      setOperation("idle");
    }
  }

  async function confirmRequirement() {
    if (!requirement || pending) return;
    if (hasUnsavedChanges) {
      setErrorScope("form");
      setError("有未保存的表单修改，请先保存后再确认需求。");
      setSuccess(null);
      return;
    }
    setOperation("confirming");
    setError(null);
    setErrorScope(null);
    setSuccess(null);
    try {
      const response = await fetch(
        `/api/projects/${projectId}/requirements/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedVersion: requirement.version }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | {
            requirement?: AdvisorRequirementSnapshot;
            error?: { message?: string };
          }
        | null;
      if (!response.ok || !body?.requirement) {
        throw new Error(body?.error?.message ?? "需求确认失败。");
      }
      acceptServerRequirement(body.requirement, {
        preserveDirty: false,
      });
      setSuccess("需求已由客户确认。工程条件仍需专业审核。");
      router.refresh();
    } finally {
      setOperation("idle");
    }
  }

  async function runSelection() {
    if (!requirement || pending) return;
    if (hasUnsavedChanges) {
      setErrorScope("form");
      setError("有未保存的表单修改，请先保存后再生成初步方案。");
      setSuccess(null);
      return;
    }
    setOperation("selecting");
    setError(null);
    setErrorScope(null);
    setSuccess(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/selection-runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requirementVersion: requirement.version }),
      });
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string } }
        | null;
      if (!response.ok) {
        throw new Error(body?.error?.message ?? "选型失败。");
      }
      if (guided) {
        await navigateWithOnboardingFade(
          router,
          `/projects/${projectId}`,
          { refresh: true },
        );
      } else {
        router.push(`/projects/${projectId}`);
        router.refresh();
      }
    } finally {
      setOperation("idle");
    }
  }

  async function uploadAttachment(file: File) {
    const key = `local-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setLocalUploads((current) => [
      ...current,
      {
        key,
        fileName: file.name,
        status: "UPLOADING",
        extractionHref: null,
        error: null,
        fileId: null,
      },
    ]);

    const mimeType = declaredMimeType(file);
    try {
      const fingerprint = await fileFingerprint(file);
      const storedDraft = readUploadDraft(projectId);
      let draft =
        storedDraft?.fingerprint === fingerprint
          ? storedDraft
          : {
              version: 1 as const,
              fingerprint,
              idempotencyKey: `web-upload-${crypto.randomUUID()}`,
            };
      writeUploadDraft(projectId, draft);

      if (!draft.intent) {
        draft = {
          ...draft,
          intent: await createUploadIntent({
            projectId,
            idempotencyKey: draft.idempotencyKey,
            file,
            mimeType,
          }),
        };
        writeUploadDraft(projectId, draft);
      }

      let uploaded;
      try {
        uploaded = await putUpload({
          uploadPath: draft.intent!.uploadPath,
          file,
          mimeType,
        });
      } catch (uploadError) {
        if (
          !(uploadError instanceof UploadApiError) ||
          uploadError.code !== "UPLOAD_INTENT_RESTART_REQUIRED"
        ) {
          throw uploadError;
        }
        draft = {
          ...draft,
          idempotencyKey: `web-upload-${crypto.randomUUID()}`,
          intent: undefined,
        };
        writeUploadDraft(projectId, draft);
        draft = {
          ...draft,
          intent: await createUploadIntent({
            projectId,
            idempotencyKey: draft.idempotencyKey,
            file,
            mimeType,
          }),
        };
        writeUploadDraft(projectId, draft);
        uploaded = await putUpload({
          uploadPath: draft.intent!.uploadPath,
          file,
          mimeType,
        });
      }

      clearUploadDraft(projectId);
      const extractionHref =
        `/projects/${projectId}/files/${uploaded.fileVersion.fileId}` +
        `/versions/${uploaded.fileVersion.id}` +
        `/extractions/${uploaded.extractionId}`;
      setLocalUploads((current) =>
        current.map((upload) =>
          upload.key === key
            ? {
                ...upload,
                status: "RECOGNIZING",
                extractionHref,
                fileId: uploaded.fileVersion.fileId,
              }
            : upload,
        ),
      );
      router.refresh();
    } catch (uploadError) {
      setLocalUploads((current) =>
        current.map((upload) =>
          upload.key === key
            ? {
                ...upload,
                status: "FAILED",
                error:
                  uploadError instanceof Error
                    ? uploadError.message
                    : "上传失败，请稍后重试。",
              }
            : upload,
        ),
      );
    }
  }

  const serverAttachmentIds = new Set(
    attachments.map((attachment) => attachment.fileId),
  );
  const attachmentCards: {
    key: string;
    fileName: string;
    status: AdvisorChatAttachmentStatus;
    extractionHref: string | null;
    detailHref: string | null;
    error: string | null;
  }[] = [
    ...localUploads
      .filter(
        (upload) =>
          upload.status === "UPLOADING" ||
          upload.status === "FAILED" ||
          upload.fileId === null ||
          !serverAttachmentIds.has(upload.fileId),
      )
      .map((upload) => ({
        key: upload.key,
        fileName: upload.fileName,
        status: upload.status,
        extractionHref: upload.extractionHref,
        detailHref: null,
        error: upload.error,
      })),
    ...attachments.map((attachment) => ({
      key: attachment.fileId,
      fileName: attachment.displayName,
      status: attachment.status as AdvisorChatAttachmentStatus,
      extractionHref: attachment.extractionHref,
      detailHref: attachment.detailHref,
      error: null,
    })),
  ];
  // 引导对话进入资料核对时带上来源上下文，核对页据此可返回同一会话并保留 ?guided=1。
  const advisorExtractionQuery = guided
    ? "from=advisor&" +
      `advisorConversationId=${encodeURIComponent(conversationId)}` +
      "&guided=1"
    : null;
  const withAdvisorReturn = (href: string): string =>
    advisorExtractionQuery
      ? `${href}${href.includes("?") ? "&" : "?"}${advisorExtractionQuery}`
      : href;
  const hasGuidedChoices = guided && requirement?.installationScenario === "OLD_BUILDING_ADDITION";
  const readyToReview = Boolean(requirement && requirement.missingFields.length === 0);
  const questions = hasGuidedChoices && requirement.status === "DRAFT"
    ? getGuidedQuestions(requirement.fields, requirement.missingFields)
    : [];
  const activeQuestion = questions.find((question) => !deferredQuestions.includes(question.id));
  const skippedRequired = questions.some((question) => !question.optional && deferredQuestions.includes(question.id));
  const displayedMessages = hasGuidedChoices && messages[0]?.role === "ASSISTANT"
    ? messages.slice(1)
    : messages;
  const guidedSummaryText =
    [
      formValues.buildingUse,
      formValues.externalInstallationAllowed === "true"
        ? "可考虑外装"
        : formValues.externalInstallationAllowed === "false" ? "不允许外装" : "",
      formValues.siteConditions.split("\n").find((line) => line.startsWith("客户安装位置意向：")),
      formValues.floorCount ? `建筑 ${formValues.floorCount} 层` : "",
      formValues.stopCount ? `实际停 ${formValues.stopCount} 站` : "",
      formValues.floorHeight ? `层高 ${formValues.floorHeight} 米` : "",
      formValues.buildingHeight
        ? `建筑总高 ${formValues.buildingHeight} 米`
        : "",
      formValues.budgetMin && formValues.budgetMax
        ? `预算 ${formValues.budgetMin}–${formValues.budgetMax} 元`
        : formValues.budgetMax
          ? `预算上限 ${formValues.budgetMax} 元`
          : formValues.budgetMin
            ? `预算下限 ${formValues.budgetMin} 元`
            : "",
    ]
      .filter(Boolean)
      .join(" · ") || "回答顾问后，已整理的楼栋情况会出现在这里。";

  return (
    <div
      className={
        guided
          ? "grid w-full min-w-0 gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:items-start lg:gap-6"
          : "grid gap-6 lg:grid-cols-[1.4fr_1fr]"
      }
    >
      <section
        className={
          guided
            ? "min-w-0 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"
            : "rounded-2xl border border-slate-200 bg-white p-5"
        }
      >
        {guided ? (
          <h2
            className="onboarding-step-fade mb-4 text-base font-semibold text-slate-900"
            key={readyToReview ? "guided-review" : "guided-collect"}
          >
            {readyToReview ? "下一步：核对已整理的需求" : "第 2 步 · 和顾问说说楼栋情况"}
          </h2>
        ) : null}
        {guided && requirement && (
          <div className="mb-4 rounded-lg bg-slate-50 p-3 text-sm lg:hidden" data-advisor-mobile-summary>
            <p className="font-medium">已记录的需求 · v{requirement.version}</p>
            <p className="mt-1 break-words text-slate-700">{guidedSummaryText}</p>
            <a href="#requirement-actions" onClick={() => { if (!readyToReview || hasUnsavedChanges) setShowFields(true); }}
              className="mt-1 inline-flex min-h-11 items-center text-cyan-900 underline">
              {hasUnsavedChanges ? "查看并保存修改" : readyToReview ? "前往核对需求与下一步" : "查看或补充资料"}
            </a>
          </div>
        )}
        <div
          className={guided ? "max-h-[45vh] overflow-y-auto lg:max-h-[58vh]" : undefined}
          data-advisor-transcript
          aria-live="polite"
          ref={transcriptRef}
        >
          {displayedMessages.map((message) => (
            <div
              className={guided ? "onboarding-step-fade" : undefined}
              key={message.id}
              data-advisor-message-role={message.role}
            >
              <p className="mb-1 px-1 text-xs font-medium text-slate-600" data-advisor-message-sender>
                {MESSAGE_STYLES[message.role].label}
              </p>
              <div
                className={`w-fit max-w-full rounded-xl px-3 py-2 ${MESSAGE_STYLES[message.role].bubble}`}
                data-advisor-message-bubble
              >
                <p className="whitespace-pre-wrap text-sm leading-6">
                  {message.content}
                </p>
                {message.role === "ASSISTANT" ? (
                  (() => {
                    const source = getAdvisorProviderSourcePresentation({
                      provider: message.provider,
                      structuredPayload: message.structuredPayload,
                    });
                    if (
                      message.structuredPayload &&
                      typeof message.structuredPayload === "object" &&
                      "providerSource" in message.structuredPayload &&
                      message.structuredPayload.providerSource === "GUIDED_CHOICE"
                    ) {
                      return <p className="mt-2 text-xs text-slate-600">来自你的选择</p>;
                    }
                    return (
                      <p
                        className="mt-2 text-[11px] tracking-wide opacity-70"
                        data-advisor-provider={message.provider}
                        data-advisor-provider-source={
                          source.key ?? "UNSPECIFIED"
                        }
                        title={source.description}
                      >
                        {source.label}
                      </p>
                    );
                  })()
                ) : null}
              </div>
            </div>
          ))}
        </div>
        {activeQuestion ? (
          <GuidedQuestionCard
            key={activeQuestion.id}
            question={activeQuestion}
            pending={pending}
            onAnswer={(id, label) => void send(label, id)}
            onDefer={() => setDeferredQuestions([...deferredQuestions, activeQuestion.id])}
            onCustom={() => {
              if (activeQuestion.id === "installationPosition") {
                setShowFields(true);
                requestAnimationFrame(() => siteConditionsInputRef.current?.focus());
              } else {
                textInputRef.current?.focus();
              }
            }}
          />
        ) : null}
        {skippedRequired ? (
          <p className="mt-3 text-sm text-slate-700">
            暂缓的必填信息仍待补充。
            <button className="min-h-10 px-2 text-cyan-900 underline" type="button" onClick={() => setDeferredQuestions([])}>
              继续补答
            </button>
          </p>
        ) : null}
        <div className="mt-5 border-t border-slate-200 pt-4">
          {attachmentCards.length > 0 ? (
            <section
              aria-label="对话中的资料"
              className="mb-4"
              data-advisor-attachments
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-600">
                  对话中的资料
                </p>
                {canReadFiles ? (
                  <Link
                    className="text-xs text-cyan-800 underline underline-offset-2"
                    href={`/projects/${projectId}/files`}
                  >
                    项目资料
                  </Link>
                ) : null}
              </div>
              <ul className="space-y-2">
                {attachmentCards.map((card) => {
                  const presentation =
                    getAdvisorChatAttachmentStatusPresentation(card.status);
                  return (
                    <li
                      className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5"
                      data-advisor-attachment
                      data-advisor-attachment-status={card.status}
                      key={card.key}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className="min-w-0 break-words text-sm font-medium text-slate-900 [overflow-wrap:anywhere]"
                          data-advisor-attachment-name
                        >
                          {card.fileName}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${presentation.badgeClass}`}
                          data-advisor-attachment-status-label
                        >
                          {presentation.label}
                        </span>
                      </div>
                      {presentation.hint ? (
                        <p className="mt-1.5 text-xs leading-5 text-slate-600">
                          {presentation.hint}
                        </p>
                      ) : null}
                      {card.error ? (
                        <p className="mt-1.5 text-xs leading-5 text-red-700" role="alert">
                          {card.error}
                        </p>
                      ) : null}
                      {card.extractionHref || card.detailHref ? (
                        <div className="mt-2 flex flex-wrap items-center gap-3">
                          {card.extractionHref ? (
                            <Link
                              className="text-sm font-medium text-cyan-800 underline underline-offset-2"
                              data-advisor-attachment-review
                              href={withAdvisorReturn(card.extractionHref)}
                            >
                              查看识别结果
                            </Link>
                          ) : null}
                          {card.detailHref ? (
                            <Link
                              className="text-xs text-slate-500 underline underline-offset-2"
                              href={card.detailHref}
                            >
                              文件详情
                            </Link>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {attachmentTotalCount > attachments.length ? (
                <p className="mt-2 text-xs text-slate-500">
                  还有 {attachmentTotalCount - attachments.length} 个资料，可在「项目资料」中查看。
                </p>
              ) : null}
            </section>
          ) : null}
          <div className="flex items-end gap-2">
            {canUploadFiles ? (
              <>
                <input
                  ref={fileInputRef}
                  accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                  className="hidden"
                  data-advisor-upload-input
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    event.target.value = "";
                    if (file) void uploadAttachment(file);
                  }}
                  tabIndex={-1}
                  type="file"
                />
                <button
                  aria-label="上传资料"
                  className="admin-button-secondary flex size-11 shrink-0 items-center justify-center rounded-xl text-lg leading-none"
                  data-advisor-upload-button
                  onClick={() => fileInputRef.current?.click()}
                  title="上传资料"
                  type="button"
                >
                  ＋
                </button>
              </>
            ) : null}
            <textarea
              ref={textInputRef}
              aria-label="补充楼栋情况"
              className="admin-input min-h-20 min-w-0 flex-1"
              disabled={pending}
              maxLength={4_000}
              onChange={(event) => setText(event.target.value)}
              placeholder="例如：住宅旧楼加装，8 层，预算 35–36 万。"
              value={text}
            />
          </div>
          <button
            className="admin-button mt-3"
            disabled={pending || !text.trim()}
            onClick={() => void send()}
            type="button"
          >
            {operation === "sending" ? "顾问正在整理…" : "发送"}
          </button>
          <div className="mt-2">
            <FormFeedback
              kind="error"
              message={errorScope === "chat" ? error : null}
            />
          </div>
        </div>
      </section>

      <aside className={guided ? "min-w-0 space-y-4" : "space-y-4"} id="requirement-actions">
        {guided ? (
          <section
        className={
          guided
            ? "min-w-0 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"
            : "rounded-2xl border border-slate-200 bg-white p-5"
        }
      >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2
                className="onboarding-step-fade font-semibold"
                key={readyToReview ? "step-review" : "step-collect"}
              >
                {readyToReview ? "第 3 步 · 核对需求" : "已记录的信息"}
              </h2>
              <button
                aria-controls="requirement-editor"
                aria-expanded={showFields}
                className="text-sm font-medium text-cyan-900 underline underline-offset-4"
                onClick={() => setShowFields(!showFields)}
                type="button"
              >
                {showFields ? "收起详细资料" : "查看或修改详细资料"}
              </button>
            </div>
            <p
              className="onboarding-step-fade mt-2 text-sm leading-6 text-slate-700"
              key={guidedSummaryText}
            >
              {guidedSummaryText}
            </p>
            {hasUnsavedChanges && !showFields ? (
              <p className="mt-2 text-sm text-amber-950">有未保存的修改，请展开详细资料后保存。</p>
            ) : null}
          </section>
        ) : null}
        <section
          className={
            guided && !showFields && !readyToReview
              ? "hidden"
              : guided
                ? "min-w-0 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"
                : "rounded-2xl border border-slate-200 bg-white p-5"
          }
        >
          {!guided ? <h2 className="text-lg font-semibold">结构化需求</h2> : null}
          <div className={guided && !showFields ? "hidden" : undefined} id="requirement-editor">
          {scenario ? (
            <div className="mt-3 rounded-xl bg-slate-50 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge label={scenario.label} tone={scenario.tone} />
                {requirement ? (
                  <StatusBadge
                    label={
                      getRequirementStatusPresentation(requirement.status).label
                    }
                    tone={
                      getRequirementStatusPresentation(requirement.status).tone
                    }
                  />
                ) : null}
              </div>
              <p className="mt-2 text-xs leading-5 text-slate-600">
                {scenario.description}
              </p>
            </div>
          ) : null}
          {requirement ? (
            <p className="mt-1 text-xs text-slate-500">
              版本 {requirement.version} · 客户确认不替代工程专业审核
            </p>
          ) : null}
          {hasUnsavedChanges ? (
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              有未保存的表单修改。请先保存，再确认需求或生成初步方案。
            </p>
          ) : null}
          {conflictFields.length > 0 ? (
            <p className="mt-3 rounded-lg border border-amber-300 bg-amber-100 p-3 text-sm text-amber-950">
              以下字段需要你核对：
              {conflictFields
                .map((field) => getRequirementFieldLabel(field))
                .join("、")}
              。页面已保留你的本地输入，请核对后保存或再次发送。
            </p>
          ) : null}
          <form
            className="mt-4 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void saveRequirement();
            }}
          >
            <label className="block text-sm font-medium">
              建筑用途
              <input
                className="admin-input mt-1"
                disabled={pending}
                maxLength={80}
                name="buildingUse"
                onChange={(event) =>
                  updateField("buildingUse", event.target.value)
                }
                value={formValues.buildingUse}
              />
            </label>
            <label className="block text-sm font-medium">
              建筑类型
              <input
                className="admin-input mt-1"
                disabled={pending}
                maxLength={80}
                name="buildingType"
                onChange={(event) =>
                  updateField("buildingType", event.target.value)
                }
                value={formValues.buildingType}
              />
            </label>
            <label className="block text-sm font-medium">
              楼层
              <input
                aria-describedby={
                  fieldErrors.floorCount ? "floor-count-error" : undefined
                }
                aria-invalid={Boolean(fieldErrors.floorCount)}
                className="admin-input mt-1"
                disabled={pending}
                max="200"
                min="1"
                name="floorCount"
                onChange={(event) =>
                  updateField("floorCount", event.target.value)
                }
                step="1"
                type="number"
                value={formValues.floorCount}
              />
              {fieldErrors.floorCount ? (
                <span
                  className="mt-1 block text-xs text-red-700"
                  id="floor-count-error"
                >
                  {fieldErrors.floorCount}
                </span>
              ) : null}
            </label>
            <label className="block text-sm font-medium">
              实际停靠站数（可选）
              <input
                aria-describedby={
                  fieldErrors.stopCount ? "stop-count-error" : undefined
                }
                aria-invalid={Boolean(fieldErrors.stopCount)}
                className="admin-input mt-1"
                disabled={pending}
                max="200"
                min="1"
                name="stopCount"
                onChange={(event) =>
                  updateField("stopCount", event.target.value)
                }
                step="1"
                type="number"
                value={formValues.stopCount}
              />
              {fieldErrors.stopCount ? (
                <span
                  className="mt-1 block text-xs text-red-700"
                  id="stop-count-error"
                >
                  {fieldErrors.stopCount}
                </span>
              ) : null}
            </label>
            <label className="block text-sm font-medium">
              层高（米）
              <input
                aria-describedby={
                  fieldErrors.floorHeight ? "floor-height-error" : undefined
                }
                aria-invalid={Boolean(fieldErrors.floorHeight)}
                className="admin-input mt-1"
                disabled={pending}
                max="20"
                min="0.1"
                name="floorHeight"
                onChange={(event) =>
                  updateField("floorHeight", event.target.value)
                }
                step="0.1"
                type="number"
                value={formValues.floorHeight}
              />
              {fieldErrors.floorHeight ? (
                <span
                  className="mt-1 block text-xs text-red-700"
                  id="floor-height-error"
                >
                  {fieldErrors.floorHeight}
                </span>
              ) : null}
            </label>
            <label className="block text-sm font-medium">
              建筑总高（米，可选）
              <input
                aria-describedby={
                  fieldErrors.buildingHeight
                    ? "building-height-error"
                    : undefined
                }
                aria-invalid={Boolean(fieldErrors.buildingHeight)}
                className="admin-input mt-1"
                disabled={pending}
                max="1000"
                min="0.1"
                name="buildingHeight"
                onChange={(event) =>
                  updateField("buildingHeight", event.target.value)
                }
                step="0.1"
                type="number"
                value={formValues.buildingHeight}
              />
              {fieldErrors.buildingHeight ? (
                <span
                  className="mt-1 block text-xs text-red-700"
                  id="building-height-error"
                >
                  {fieldErrors.buildingHeight}
                </span>
              ) : null}
            </label>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <p className="text-sm font-medium text-slate-800">
                现场测量记录（可选）
              </p>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                仅用于初筛核对候选尺寸冲突，不构成工程适配结论；仍需现场与专业复核。
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {(
                  [
                    ["shaftWidthMm", "井道净宽（mm）"],
                    ["shaftDepthMm", "井道净深（mm）"],
                    ["pitDepthMm", "底坑深度（mm）"],
                    ["overheadMm", "顶层高度（mm）"],
                  ] as const
                ).map(([key, label]) => (
                  <label className="block text-sm font-medium" key={key}>
                    {label}
                    <input
                      aria-describedby={
                        fieldErrors[key] ? `${key}-error` : undefined
                      }
                      aria-invalid={Boolean(fieldErrors[key])}
                      className="admin-input mt-1"
                      disabled={pending}
                      max="20000"
                      min="1"
                      name={key}
                      onChange={(event) =>
                        updateField(key, event.target.value)
                      }
                      step="1"
                      type="number"
                      value={formValues[key]}
                    />
                    {fieldErrors[key] ? (
                      <span
                        className="mt-1 block text-xs text-red-700"
                        id={`${key}-error`}
                      >
                        {fieldErrors[key]}
                      </span>
                    ) : null}
                  </label>
                ))}
              </div>
            </div>
            <label className="block text-sm font-medium">
              参考预算下限（元，可选）
              <input
                aria-describedby={
                  fieldErrors.budgetMin ? "budget-min-error" : undefined
                }
                aria-invalid={Boolean(fieldErrors.budgetMin)}
                className="admin-input mt-1"
                disabled={pending}
                max="1000000000"
                min="0"
                name="budgetMin"
                onChange={(event) =>
                  updateField("budgetMin", event.target.value)
                }
                step="1"
                type="number"
                value={formValues.budgetMin}
              />
              {fieldErrors.budgetMin ? (
                <span
                  className="mt-1 block text-xs text-red-700"
                  id="budget-min-error"
                >
                  {fieldErrors.budgetMin}
                </span>
              ) : null}
            </label>
            <label className="block text-sm font-medium">
              参考预算上限（元）
              <input
                aria-describedby={
                  fieldErrors.budgetMax ? "budget-max-error" : undefined
                }
                aria-invalid={Boolean(fieldErrors.budgetMax)}
                className="admin-input mt-1"
                disabled={pending}
                max="1000000000"
                min="1"
                name="budgetMax"
                onChange={(event) =>
                  updateField("budgetMax", event.target.value)
                }
                step="1"
                type="number"
                value={formValues.budgetMax}
              />
              {fieldErrors.budgetMax ? (
                <span
                  className="mt-1 block text-xs text-red-700"
                  id="budget-max-error"
                >
                  {fieldErrors.budgetMax}
                </span>
              ) : null}
            </label>
            <label className="block text-sm font-medium">
              是否允许外装
              <select
                className="admin-input mt-1"
                disabled={pending}
                name="externalInstallationAllowed"
                onChange={(event) =>
                  updateField(
                    "externalInstallationAllowed",
                    event.target.value,
                  )
                }
                value={formValues.externalInstallationAllowed}
              >
                <option value="">待确认</option>
                <option value="true">可以</option>
                <option value="false">不可以</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              是否需要轮椅通行
              <select
                className="admin-input mt-1"
                disabled={pending}
                name="wheelchairAccessRequired"
                onChange={(event) =>
                  updateField(
                    "wheelchairAccessRequired",
                    event.target.value,
                  )
                }
                value={formValues.wheelchairAccessRequired}
              >
                <option value="">待确认</option>
                <option value="true">需要</option>
                <option value="false">不需要</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              图纸状态
              <select
                className="admin-input mt-1"
                disabled={pending}
                name="drawingStatus"
                onChange={(event) =>
                  updateField("drawingStatus", event.target.value)
                }
                value={formValues.drawingStatus}
              >
                <option value="">未填写</option>
                <option value="NONE">暂无图纸</option>
                <option value="AVAILABLE_NOT_ANALYZED">有图纸，尚未解析</option>
                <option value="ANALYSIS_UNAVAILABLE">图纸解析暂不可用</option>
              </select>
            </label>
            <label className="block text-sm font-medium">
              建筑情况说明
              <textarea
                className="admin-input mt-1 min-h-20"
                disabled={pending}
                maxLength={4_000}
                name="buildingDescription"
                onChange={(event) =>
                  updateField(
                    "buildingDescription",
                    event.target.value,
                  )
                }
                value={formValues.buildingDescription}
              />
            </label>
            <label className="block text-sm font-medium">
              现场条件
              <textarea
                className="admin-input mt-1 min-h-20"
                disabled={pending}
                maxLength={4_000}
                ref={siteConditionsInputRef}
                name="siteConditions"
                onChange={(event) =>
                  updateField("siteConditions", event.target.value)
                }
                value={formValues.siteConditions}
              />
            </label>
            <label className="block text-sm font-medium">
              原有电梯情况（旧电梯更新）
              <textarea
                className="admin-input mt-1 min-h-20"
                disabled={pending}
                maxLength={4_000}
                name="existingElevatorDescription"
                onChange={(event) =>
                  updateField(
                    "existingElevatorDescription",
                    event.target.value,
                  )
                }
                value={formValues.existingElevatorDescription}
              />
            </label>
            <label className="block text-sm font-medium">
              改造目标（旧电梯更新）
              <textarea
                className="admin-input mt-1 min-h-20"
                disabled={pending}
                maxLength={2_000}
                name="renovationGoal"
                onChange={(event) =>
                  updateField("renovationGoal", event.target.value)
                }
                value={formValues.renovationGoal}
              />
            </label>
            <button
              className="admin-button-secondary"
              disabled={pending}
              type="submit"
            >
              {operation === "saving" ? "正在保存…" : "保存修改"}
            </button>
          </form>
          </div>

          {guided && readyToReview && !showFields ? (
            <p className="onboarding-step-fade text-sm leading-6 text-slate-700">
              核对上面的摘要，或展开详细资料核对全部已填信息。确认后即可生成初步方案。
            </p>
          ) : null}
          {requirement?.missingFields.length ? (
            <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              待补充：
              {getMissingFieldLabels(requirement.missingFields).join("、")}
            </p>
          ) : null}
          <div className="mt-3 space-y-2">
            <FormFeedback
              kind="error"
              message={errorScope === "form" ? error : null}
            />
            <FormFeedback kind="success" message={success} />
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              className="admin-button-secondary"
              disabled={
                pending ||
                hasUnsavedChanges ||
                !requirement ||
                requirement.missingFields.length > 0 ||
                requirement.status === "CUSTOMER_CONFIRMED"
              }
              onClick={() =>
                void confirmRequirement().catch((confirmError: unknown) => {
                  setErrorScope("form");
                  setError(
                    confirmError instanceof Error
                      ? confirmError.message
                      : "需求确认失败。",
                  );
                })
              }
              type="button"
            >
              {operation === "confirming"
                ? "正在确认…"
                : requirement?.status === "CUSTOMER_CONFIRMED"
                  ? "需求已确认"
                  : "确认需求"}
            </button>
            <button
              className="admin-button"
              disabled={
                pending ||
                hasUnsavedChanges ||
                requirement?.status !== "CUSTOMER_CONFIRMED"
              }
              onClick={() =>
                void runSelection().catch((selectionError: unknown) => {
                  setErrorScope("form");
                  setError(
                    selectionError instanceof Error
                      ? selectionError.message
                      : "选型失败。",
                  );
                })
              }
              type="button"
            >
              {operation === "selecting" ? "正在生成…" : "生成初步方案"}
            </button>
          </div>
          <p className="mt-4 text-xs leading-5 text-slate-500">
            需求确认只表示客户提供了基础信息，不表示工程条件已经专业确认。
          </p>
          {requirement?.installationScenario === "NEW_BUILDING_INSTALLATION" ? (
            <p className="mt-2 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-600">
              图纸解析 Adapter 尚未接入真实解析服务。本页只记录图纸是否存在及其状态，不生成虚构识别结果。
            </p>
          ) : null}
        </section>
      </aside>
    </div>
  );
}
