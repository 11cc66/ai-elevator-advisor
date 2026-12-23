import Link from "next/link";
import { redirect } from "next/navigation";

import { ContractPreparationReviewSheet } from "@/components/contract-preparation-review-sheet";
import { loadActor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { requirePageSession } from "@/modules/auth/page-session";
import {
  loadContractPreparationReviews,
  loadSalesQuoteConfirmationState,
} from "@/modules/mvp/quote-draft-service";
import {
  isContractPreparationReviewCommandUnavailable,
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
  type ContractPreparationReviewSubmission,
} from "@/modules/mvp/sales-command-claim";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "内部合同准备核对单",
};

function SheetUnavailable({
  message,
  backHref,
  backLabel,
}: {
  message: string;
  backHref: string;
  backLabel: string;
}) {
  return (
    <section
      className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-amber-950"
      data-contract-preparation-sheet-unavailable
    >
      <h1 className="text-xl font-semibold">合同准备核对单暂不可用</h1>
      <p className="mt-2 text-sm leading-6">{message}</p>
      <Link
        className="admin-button-secondary mt-4 inline-flex"
        href={backHref}
      >
        {backLabel}
      </Link>
    </section>
  );
}

export default async function ContractPreparationReviewSheetPage({
  params,
  searchParams,
}: {
  params: Promise<{ submissionId: string }>;
  searchParams: Promise<{ projectId?: string }>;
}) {
  const { submissionId } = await params;
  const { projectId } = await searchParams;
  const returnPath =
    `/admin/contract-preparation-reviews/${encodeURIComponent(
      submissionId,
    )}/sheet` +
    (projectId
      ? `?projectId=${encodeURIComponent(projectId)}`
      : "");
  const session = await requirePageSession(returnPath);
  if (!projectId) {
    redirect("/admin/forbidden");
  }
  const actor = await loadActor(session.user.id);
  const canReview = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.QUOTE_REVIEW,
  );
  const canManageSales = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.SALES_MANAGE,
  );
  if (!canReview && !canManageSales) {
    redirect("/admin/forbidden");
  }
  const config = readSalesCommandSigningConfig();
  if (!config) {
    return (
      <SheetUnavailable
        backHref="/admin"
        backLabel="返回管理后台"
        message="合同准备核对单命令尚未配置，系统不会回退到直接数据库读取。"
      />
    );
  }

  const identity = {
    actorUserId: session.user.id,
    authSessionId: session.session.id,
    requestId: newSalesCommandRequestId(),
  };
  let submission: ContractPreparationReviewSubmission | null = null;
  let confirmedAt: Date | null = null;
  let backHref = "/admin/forbidden";
  let backLabel = "返回";
  let readUnavailable = false;

  if (canReview) {
    try {
      const reviews = await loadContractPreparationReviews({
        identity: {
          ...identity,
          requestId: newSalesCommandRequestId(),
        },
        config,
      });
      const found = reviews.find(
        (candidate) =>
          candidate.submissionId === submissionId &&
          candidate.projectId === projectId,
      );
      if (found) {
        submission = found;
        confirmedAt = found.confirmedAt;
        backHref =
          `/admin/contract-preparation-reviews/${encodeURIComponent(
            submissionId,
          )}?projectId=${encodeURIComponent(projectId)}`;
        backLabel = "返回合同准备复核详情";
      }
    } catch (error) {
      if (!isContractPreparationReviewCommandUnavailable(error)) {
        throw error;
      }
      readUnavailable = true;
    }
  }

  if (!submission && canManageSales) {
    const confirmationState = await loadSalesQuoteConfirmationState({
      identity: {
        ...identity,
        requestId: newSalesCommandRequestId(),
      },
      config,
    });
    if (confirmationState.state === "UNAVAILABLE") {
      readUnavailable = true;
    } else {
      for (const confirmation of confirmationState.confirmations) {
        if (confirmation.projectId !== projectId) {
          continue;
        }
        const found =
          confirmation.contractPreparation?.reviewSubmissions.find(
            (candidate) =>
              candidate.submissionId === submissionId &&
              candidate.projectId === projectId,
          );
        if (!found) {
          continue;
        }
        submission = found;
        confirmedAt = confirmation.createdAt;
        backHref =
          `/admin/sales/${encodeURIComponent(
            confirmation.handoffId,
          )}/quote?projectId=${encodeURIComponent(projectId)}` +
          `&quoteConfirmationId=${encodeURIComponent(
            confirmation.confirmationId,
          )}#contract-preparation`;
        backLabel = "返回销售报价与合同准备";
        break;
      }
    }
  }

  if (!submission) {
    if (readUnavailable) {
      return (
        <SheetUnavailable
          backHref="/admin"
          backLabel="返回管理后台"
          message="合同准备核对单读取命令暂不可用，当前不会绕过受控读取返回数据。"
        />
      );
    }
    redirect("/admin/forbidden");
  }

  return (
    <ContractPreparationReviewSheet
      backHref={backHref}
      backLabel={backLabel}
      confirmedAt={confirmedAt}
      submission={submission}
    />
  );
}
