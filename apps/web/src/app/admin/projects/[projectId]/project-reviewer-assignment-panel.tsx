"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import type { ProjectReviewerRole } from "@elevator/contracts";

import { FormFeedback } from "@/components/form-feedback";
import {
  PROJECT_REVIEWER_ROLE_LABELS,
  type ProjectReviewerDirectory,
  type ProjectReviewerMember,
} from "@/modules/mvp/project-reviewer-assignment";

type Feedback = {
  kind: "success" | "error" | "info";
  message: string;
} | null;

function ReviewerRoleSection({
  projectId,
  reviewerRole,
  members,
  candidates,
  onFeedback,
}: {
  projectId: string;
  reviewerRole: ProjectReviewerRole;
  members: ProjectReviewerMember[];
  candidates: ProjectReviewerDirectory["candidates"];
  onFeedback: (feedback: Feedback) => void;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const assignedIds = new Set(members.map((member) => member.userId));
  const available = candidates.filter(
    (candidate) => !assignedIds.has(candidate.userId),
  );

  async function mutate(
    method: "POST" | "DELETE",
    userId: string,
  ): Promise<void> {
    if (pending) {
      return;
    }
    setPending(`${method}:${userId}`);
    onFeedback(null);
    try {
      const response = await fetch(
        `/api/admin/projects/${encodeURIComponent(projectId)}/reviewers`,
        {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reviewerRole, userId }),
        },
      );
      const body = (await response.json().catch(() => null)) as
        | { error?: { message?: string }; replayed?: boolean }
        | null;
      if (!response.ok) {
        onFeedback({
          kind: "error",
          message: body?.error?.message ?? "审核员名单更新失败。",
        });
        return;
      }
      onFeedback({
        kind: "success",
        message:
          method === "POST"
            ? `${PROJECT_REVIEWER_ROLE_LABELS[reviewerRole]}已加入当前项目。`
            : `${PROJECT_REVIEWER_ROLE_LABELS[reviewerRole]}已从当前项目撤销。`,
      });
      router.refresh();
    } catch (error) {
      onFeedback({
        kind: "error",
        message: error instanceof Error ? error.message : "请求失败。",
      });
    } finally {
      setPending(null);
    }
  }

  const formId = `reviewer-form-${reviewerRole.toLowerCase()}`;

  return (
    <article className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">
            {PROJECT_REVIEWER_ROLE_LABELS[reviewerRole]}
          </h3>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            权限只作用于当前项目；审核人不能审核自己创建或提交的记录。
          </p>
        </div>
        <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-700">
          {members.length} 人
        </span>
      </div>

      {members.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-slate-300 p-3 text-sm text-slate-500">
          当前项目尚未分配该审核角色。
        </p>
      ) : (
        <ul className="mt-4 space-y-2">
          {members.map((member) => (
            <li
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2"
              key={member.assignmentId}
            >
              <span className="text-sm">
                <strong>{member.name}</strong>
                <span className="ml-2 text-slate-500">
                  @{member.username}
                </span>
              </span>
              <button
                className="text-sm text-rose-700 underline underline-offset-4 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={pending !== null}
                onClick={() => void mutate("DELETE", member.userId)}
                type="button"
              >
                {pending === `DELETE:${member.userId}`
                  ? "正在撤销…"
                  : "撤销"}
              </button>
            </li>
          ))}
        </ul>
      )}

      {available.length === 0 ? (
        <p className="mt-4 text-xs text-slate-500">
          没有其他可分配的已启用账号。
        </p>
      ) : (
        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const userId = String(data.get("userId") ?? "");
            if (userId) {
              void mutate("POST", userId);
            }
          }}
        >
          <label className="min-w-56 flex-1">
            <span className="text-xs font-medium text-slate-700">
              添加审核员
            </span>
            <select
              className="admin-input mt-1"
              defaultValue=""
              disabled={pending !== null}
              name="userId"
              required
            >
              <option disabled value="">
                选择账号
              </option>
              {available.map((candidate) => (
                <option key={candidate.userId} value={candidate.userId}>
                  {candidate.name}（@{candidate.username}）
                </option>
              ))}
            </select>
          </label>
          <button
            className="admin-button"
            disabled={pending !== null}
            type="submit"
          >
            {pending?.startsWith("POST:") ? "正在分配…" : "分配"}
          </button>
        </form>
      )}
    </article>
  );
}

export function ProjectReviewerAssignmentPanel({
  projectId,
  directory,
}: {
  projectId: string;
  directory: ProjectReviewerDirectory;
}) {
  const [feedback, setFeedback] = useState<Feedback>(null);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6">
      <div>
        <h2 className="text-xl font-semibold">项目审核员</h2>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">
          分配和撤销均写入项目范围角色与追加审计。审核人只能在被分配的项目内查看和审核，
          报价创建人或资料提交人不能自审。
        </p>
      </div>
      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        <ReviewerRoleSection
          candidates={directory.candidates}
          members={directory.quoteReviewers}
          onFeedback={setFeedback}
          projectId={projectId}
          reviewerRole="QUOTE_REVIEWER"
        />
        <ReviewerRoleSection
          candidates={directory.candidates}
          members={directory.surveyReviewers}
          onFeedback={setFeedback}
          projectId={projectId}
          reviewerRole="SURVEY_REVIEWER"
        />
      </div>
      <FormFeedback
        kind={feedback?.kind ?? "info"}
        message={feedback?.message ?? null}
      />
    </section>
  );
}
