import { QuoteBoundBudgetSummary } from "@/components/quote-bound-budget-summary";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { buildLoginReturnPath } from "@/modules/auth/login-return";
import { requireProjectPageAccess } from "@/modules/auth/page-session";
import {
  newSalesCommandRequestId,
  readSalesCommandSigningConfig,
  type CustomerSalesHandoffProgress,
  type CustomerSalesHandoffProgressState,
} from "@/modules/mvp/sales-command-claim";
import {
  loadControlledCurrentSalesHandoff,
  loadCustomerQuotePublicationState,
  loadCustomerSalesHandoffProgress,
} from "@/modules/mvp/sales-command-read";
import { buildCustomerQuotePrintHref } from "@/modules/mvp/customer-quote-print";
import { formatMinorAsYuan } from "@/modules/mvp/quote-draft-presentation";
import { buildCustomerPublishedQuoteChange } from "@/modules/mvp/customer-published-quote-change";
import type { CustomerQuotePublicationReadState } from "@/modules/mvp/quote-draft-service";
import {
  loadSurveyAppointmentState,
  type SurveyAppointmentReadState,
} from "@/modules/mvp/survey-appointment-service";
import { loadSurveyAttendance } from "@/modules/mvp/survey-attendance-service";
import { loadSurveyChecklist } from "@/modules/mvp/survey-checklist-service";
import { getChecklistUploadHref } from "@/modules/files/checklist-upload-navigation";
import { formatBusinessDateTimeLabel } from "@/modules/time/business-time";
import {
  loadCustomerSurveyDocumentReview,
} from "@/modules/mvp/survey-document-review-service";
import { loadCustomerFieldSurveyProgress } from "@/modules/mvp/survey-field-service";
import { loadPublishedSignedContractsForCustomer } from "@/modules/mvp/signed-contract-archive-service";
import {
  getCustomerSurveyDocumentReviewPresentation,
} from "@/modules/mvp/survey-document-review-presentation";
import {
  getLatestSurveyAppointment,
  getSurveyAppointmentStatusPresentation,
} from "@/modules/mvp/survey-appointment-presentation";
import {
  getLatestSalesHandoff,
  getLatestRequirement,
  hasProjectSalesAssignment,
  listSelectionRuns,
} from "@/modules/mvp/store";
import type { WorkbenchSalesHandoffView } from "@/modules/mvp/types";
import { getProjectDetails } from "@/modules/projects/service";
import { resolveProjectListReturnHref } from "@/modules/projects/list-filters";
import {
  buildProjectWorkbench,
  getBudgetAssessmentPresentation,
  getCustomerSalesProgressPresentation,
  getDataClassificationPresentation,
  getMissingFieldLabels,
  getProjectRecordStatusLabel,
  getRecommendationTypePresentation,
  getRequirementStatusPresentation,
  getSalesHandoffSelectionPresentation,
  getSalesStatusPresentation,
  getScenarioPresentation,
  getSelectionStatusPresentation,
} from "@/modules/workbench/presentation";
import {
  isCustomerAppointmentRespondable,
  resolveCustomerProjectNextAction,
} from "@/modules/workbench/customer-next-actions";
import { resolveCustomerJourney, selectionMatchesSurvey } from "@/modules/workbench/customer-journey";
import { loadCustomerFulfillmentSummary } from "@/modules/fulfillment/service";
import { SURVEY_VERIFICATION_FIELDS } from "@/modules/mvp/post-survey-selection-service";
import { buildCustomerProjectTimeline } from "@/modules/workbench/customer-project-timeline";
import { resolveSalesHandoffSelection } from "@/modules/workbench/selection-consistency";
import { loadVisibleWorkbenchSalesHandoff } from "@/modules/workbench/visibility";
import { AppError } from "@/server/http/errors";

import { CreateSalesHandoffForm } from "./project-actions";
import { DemoSalesAdvisorCard } from "./demo-sales-advisor-card";
import { demoSurveyTeam } from "@/modules/mvp/demo-survey-team";
import { QuoteConfirmationForm } from "./quote-confirmation-form";
import { QuoteResponseForm } from "./quote-response-form";
import { AdoptedConfigurationSummary } from "@/components/adopted-configuration-summary";
import { CustomerPublishedQuoteChangeSummary } from "@/components/customer-published-quote-change-summary";
import { StatusBadge } from "@/components/status-badge";
import { CustomerProjectTimeline } from "@/components/customer-project-timeline";
import { ProjectWorkbenchSummary } from "@/components/project-workbench-summary";
import { SelectionBasisSummary } from "@/components/selection-basis-summary";
import { CustomerSelectionHighlights } from "@/components/customer-selection-highlights";
import {
  ExcludedSelectionCandidateCard,
  SelectionComparisonCard,
} from "@/components/selection-comparison-card";
import { SurveyAppointmentResponseForm } from "./survey-appointment-response-form";

export const dynamic = "force-dynamic";

function mapCustomerProgressState(
  status: CustomerSalesHandoffProgress["status"],
  assigned: boolean,
): CustomerSalesHandoffProgressState {
  if (!status) {
    return "NONE";
  }
  if (status === "CLOSED") {
    return "CLOSED";
  }
  if (!assigned) {
    return "WAITING_ASSIGNMENT";
  }
  if (status === "PENDING_FOLLOW_UP") {
    return "WAITING_FOLLOW_UP";
  }
  return status;
}

export default async function CustomerProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams?: Promise<{
    baseline?: string | string[];
    comparison?: string | string[];
    returnTo?: string | string[];
  }>;
}) {
  const { projectId } = await params;
  const query = searchParams ? await searchParams : {};
  const firstQueryValue = (value: string | string[] | undefined) =>
    Array.isArray(value) ? value[0] : value;
  const baselineExtractionId = firstQueryValue(query.baseline);
  const comparisonExtractionId = firstQueryValue(query.comparison);
  const projectListHref = resolveProjectListReturnHref(query.returnTo);
  const authNextPath = buildLoginReturnPath(
    `/projects/${encodeURIComponent(projectId)}`,
    query,
    ["returnTo", "baseline", "comparison"],
  );
  const { actor, session } = await requireProjectPageAccess(
    projectId,
    PERMISSIONS.PROJECT_READ,
    authNextPath,
  );
  const canUseAdvisor = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.ADVISOR_USE,
  );
  const canCreateHandoff = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.SALES_HANDOFF_CREATE,
  );
  const canManageSales = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.SALES_MANAGE,
  );
  const canRespondToQuote = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.QUOTE_RESPOND,
  );
  const canRespondToAppointment = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.SURVEY_APPOINTMENT_RESPOND,
  );
  const canReadFiles = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.FILE_READ,
  );
  const canUploadFiles = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.FILE_UPLOAD,
  );
  const commandConfig = readSalesCommandSigningConfig();
  let project: Awaited<ReturnType<typeof getProjectDetails>>;
  let requirement: Awaited<ReturnType<typeof getLatestRequirement>>;
  let runs: Awaited<ReturnType<typeof listSelectionRuns>>;
  let salesHandoff: WorkbenchSalesHandoffView | null = null;
  let customerSalesProgress: CustomerSalesHandoffProgress | null = null;
  let customerQuotePublication:
    | CustomerQuotePublicationReadState
    | null = null;

  try {
    [project, requirement, runs] = await Promise.all([
      getProjectDetails(projectId),
      getLatestRequirement(projectId),
      listSelectionRuns(projectId),
    ]);
    if (commandConfig) {
      customerQuotePublication = await loadCustomerQuotePublicationState({
        actorUserId: session.user.id,
        authSessionId: session.session.id,
        requestId: newSalesCommandRequestId(),
        projectId,
        config: commandConfig,
      });
    }
    if (canManageSales) {
      salesHandoff = await loadVisibleWorkbenchSalesHandoff({
        allowed: true,
        load: async (): Promise<WorkbenchSalesHandoffView | null> =>
          commandConfig
            ? await loadControlledCurrentSalesHandoff({
                actorUserId: session.user.id,
                authSessionId: session.session.id,
                requestId: newSalesCommandRequestId(),
                projectId,
                projectName: project.name,
                config: commandConfig,
              })
            : await getLatestSalesHandoff(projectId),
      });
    } else if (canCreateHandoff) {
      if (commandConfig) {
        customerSalesProgress = await loadCustomerSalesHandoffProgress({
          actorUserId: session.user.id,
          authSessionId: session.session.id,
          requestId: newSalesCommandRequestId(),
          projectId,
          config: commandConfig,
        });
      } else {
        const latestHandoff = await getLatestSalesHandoff(projectId);
        const currentContext = resolveSalesHandoffSelection(
          requirement,
          runs,
        );
        const matchesCurrent =
          currentContext.isActionable &&
          latestHandoff?.boundRequirementId ===
            currentContext.run?.requirementId &&
          latestHandoff?.boundSelectionRunId === currentContext.run?.id;
        if (matchesCurrent && latestHandoff) {
          const assigned =
            latestHandoff.assignedToId !== null ||
            (await hasProjectSalesAssignment(projectId));
          customerSalesProgress = {
            projectId,
            handoffId: latestHandoff.id,
            progressState: mapCustomerProgressState(
              latestHandoff.status,
              assigned,
            ),
            status: latestHandoff.status,
            summary:
              latestHandoff.createdById === session.user.id
                ? latestHandoff.summary
                : null,
            updatedAt: latestHandoff.updatedAt,
          };
        }
      }
    }
  } catch (error) {
    if (error instanceof AppError && error.code === "PROJECT_NOT_FOUND") {
      notFound();
    }
    throw error;
  }
  const appointmentHandoffId =
    customerSalesProgress?.handoffId ?? salesHandoff?.id ?? null;
  let customerAppointmentState: SurveyAppointmentReadState | null = null;
  if (commandConfig) {
    customerAppointmentState = appointmentHandoffId
      ? await loadSurveyAppointmentState({
          identity: {
            actorUserId: session.user.id,
            authSessionId: session.session.id,
            requestId: newSalesCommandRequestId(),
          },
          projectId,
          handoffId: appointmentHandoffId,
          config: commandConfig,
        })
      : { state: "AVAILABLE", appointments: [] };
  }
  const customerAppointments =
    customerAppointmentState?.state === "AVAILABLE"
      ? customerAppointmentState.appointments
      : [];
  const latestCustomerAppointment =
    getLatestSurveyAppointment(customerAppointments);
  const appointmentConfirmed = latestCustomerAppointment?.status === "CONFIRMED";
  const latestCustomerAppointmentPresentation =
    latestCustomerAppointment
      ? getSurveyAppointmentStatusPresentation(
          latestCustomerAppointment.status,
        )
      : null;
  const canRespondToCurrentAppointment =
    isCustomerAppointmentRespondable({
      status: latestCustomerAppointment?.status,
      canRespond: canRespondToAppointment,
      handoffProgressState: customerSalesProgress?.progressState,
    });
  const customerAttendanceState =
    commandConfig &&
    latestCustomerAppointment?.status === "CONFIRMED"
      ? await loadSurveyAttendance({
          identity: {
            actorUserId: session.user.id,
            authSessionId: session.session.id,
            requestId: newSalesCommandRequestId(),
          },
          projectId,
          appointmentId: latestCustomerAppointment.id,
          config: commandConfig,
        })
      : null;
  const customerChecklistState =
    commandConfig &&
    customerAttendanceState?.state === "AVAILABLE" &&
    customerAttendanceState.record &&
    appointmentHandoffId
      ? await loadSurveyChecklist({
          identity: {
            actorUserId: session.user.id,
            authSessionId: session.session.id,
            requestId: newSalesCommandRequestId(),
          },
          projectId,
          handoffId: appointmentHandoffId,
          attendanceId: customerAttendanceState.record.id,
          config: commandConfig,
        })
      : null;
  const customerDocumentReviewState =
    commandConfig &&
    customerAttendanceState?.state === "AVAILABLE" &&
    customerAttendanceState.record &&
    appointmentHandoffId
      ? await loadCustomerSurveyDocumentReview({
          identity: {
            actorUserId: session.user.id,
            authSessionId: session.session.id,
            requestId: newSalesCommandRequestId(),
          },
          projectId,
          handoffId: appointmentHandoffId,
          attendanceId: customerAttendanceState.record.id,
          config: commandConfig,
        })
      : null;
  const customerFieldSurvey = await loadCustomerFieldSurveyProgress(projectId);
  const customerSignedContracts = await loadPublishedSignedContractsForCustomer(projectId);

  const checklistUploadHref = getChecklistUploadHref({
    projectId,
    projectStatus: project.status,
    canReadFiles,
    canUploadFiles,
    checklist: customerChecklistState,
    projectListReturnTo:
      projectListHref === "/projects" ? undefined : projectListHref,
  });
  const projectTimeline = buildCustomerProjectTimeline({
    quoteState: customerQuotePublication,
    appointmentState: customerAppointmentState,
    attendanceState: customerAttendanceState,
    checklistState: customerChecklistState,
  });
  const scenario = getScenarioPresentation(project.projectType);
  const projectRecordStatus = getProjectRecordStatusLabel(project.status);
  const classification = getDataClassificationPresentation(
    project.dataClassification,
  );
  const workbench = buildProjectWorkbench({
    projectStatus: project.status,
    requirement,
    selectionRuns: runs,
    salesHandoff,
    customerSalesProgress,
    salesVisible: canManageSales,
    canRequestSalesFollowUp: canCreateHandoff,
  });
  const salesHandoffSelection = resolveSalesHandoffSelection(
    requirement,
    runs,
    salesHandoff
      ? {
          boundRequirementId:
            salesHandoff.boundRequirementId ?? null,
          boundSelectionRunId:
            salesHandoff.boundSelectionRunId ?? null,
        }
      : null,
  );
  const currentSelectionContext = resolveSalesHandoffSelection(
    requirement,
    runs,
  );
  const salesHandoffMatchesCurrentSelection =
    Boolean(currentSelectionContext.run) &&
    salesHandoff?.boundRequirementId ===
      currentSelectionContext.run?.requirementId &&
    salesHandoff?.boundSelectionRunId === currentSelectionContext.run?.id;
  const actionHref =
    workbench.nextAction.target === "advisor" && canUseAdvisor
      ? `/projects/${projectId}/advisor`
      : workbench.nextAction.target === "sales" && canManageSales
        ? "/admin/sales"
        : workbench.nextAction.target === "sales" && canCreateHandoff
          ? "#sales-handoff"
          : null;
  const customerPublishedQuote =
    customerQuotePublication?.state === "PUBLISHED"
      ? customerQuotePublication.quote
      : null;
  const customerQuoteUnavailable =
    customerQuotePublication?.state === "UNAVAILABLE";
  const currentTime = new Date();
  const customerQuoteExpired = customerPublishedQuote
    ? !(customerPublishedQuote.validUntil.getTime() > currentTime.getTime())
    : false;
  const customerPublishedQuoteChange =
    buildCustomerPublishedQuoteChange(customerPublishedQuote);
  const boundQuoteRequirement = customerPublishedQuote?.boundRequirement;
  const quoteMatchesCurrentRequirement = !boundQuoteRequirement ||
    (boundQuoteRequirement.requirementId === requirement?.id && boundQuoteRequirement.requirementVersion === requirement?.version);
  const currentQuoteConfirmation = quoteMatchesCurrentRequirement ? customerPublishedQuote?.confirmation : null;
  const currentSignedContract = currentQuoteConfirmation
    ? customerSignedContracts.find(
        (archive) =>
          archive.quotePublicationId === customerPublishedQuote?.publicationId &&
          archive.quoteConfirmationId === currentQuoteConfirmation.id &&
          archive.quoteVersionId === currentQuoteConfirmation.versionId,
      )
    : undefined;
  const customerNextAction = !canManageSales
    ? resolveCustomerProjectNextAction({
        projectId,
        projectStatus: project.status,
        requirement,
        selectionRuns: runs,
        currentHandoff: customerSalesProgress,
        handoffProgressLoaded: canCreateHandoff,
        quote: !quoteMatchesCurrentRequirement ? { state: "NOT_PUBLISHED" } :
          customerQuotePublication ?? { state: "UNAVAILABLE" },
        latestAppointment: latestCustomerAppointment,
        checklist: customerChecklistState,
        canUseAdvisor,
        canCreateHandoff,
        canRespondToQuote,
        canRespondToAppointment,
      })
    : null;
  const hasPostSurveySelection = selectionMatchesSurvey(currentSelectionContext.run, requirement, customerFieldSurvey);
  const fulfillmentSummary = currentSignedContract && !canManageSales
    ? await loadCustomerFulfillmentSummary(actor, projectId, currentSignedContract.id)
    : null;
  const customerJourney = customerNextAction ? resolveCustomerJourney({
    projectId, archived: project.status === "ARCHIVED", fallback: customerNextAction,
    appointmentStatus: latestCustomerAppointment?.status,
    hasCurrentHandoff: Boolean(customerSalesProgress?.handoffId),
    canArrangeAppointment: customerAppointmentState?.state === "AVAILABLE" &&
      ["WAITING_FOLLOW_UP", "IN_FOLLOW_UP", "CUSTOMER_RESPONDED"].some((state) => state === customerSalesProgress?.progressState),
    survey: customerFieldSurvey,
    postSurveySelection: hasPostSurveySelection,
    quote: customerPublishedQuote && quoteMatchesCurrentRequirement ? {
      validUntil: customerPublishedQuote.validUntil, confirmed: Boolean(currentQuoteConfirmation),
      responsePending: customerPublishedQuote.response?.responseType === "ADJUSTMENT_REQUESTED" &&
        customerPublishedQuote.response.handlingState === "PENDING",
    } : null,
    canConfirmQuote: canRespondToQuote,
    currentContract: Boolean(currentSignedContract),
    fulfillment: fulfillmentSummary,
    now: currentTime,
  }) : null;
  const displayedNextAction = customerJourney?.action ?? workbench.nextAction;
  const displayedActionHref = customerJourney ? customerJourney.action.href : actionHref;
  const downstream = Boolean(customerFieldSurvey || latestCustomerAppointment || (customerPublishedQuote && quoteMatchesCurrentRequirement));
  const displayedWorkbench = customerJourney && downstream ? {
    ...workbench, steps: workbench.steps.map((step) =>
      step.id === "sales" ? { ...step, title: customerJourney.stage, detail: customerJourney.action.description } : step),
  } : workbench;

  const showDemoAdvisor =
    !canManageSales &&
    canCreateHandoff &&
    project.dataClassification === "DEMO_MOCK" &&
    project.projectType === "OLD_BUILDING_ADDITION" &&
    (currentSelectionContext.isActionable || customerSalesProgress?.handoffId != null);
  const hasCustomerHandoff = customerSalesProgress?.handoffId != null;

  return (
    <main className="mx-auto min-h-screen w-full max-w-6xl px-6 py-10">
      <Link className="text-sm text-cyan-800" href={projectListHref}>← 返回项目列表</Link>
      <header className={`mt-4 rounded-2xl border border-slate-200 bg-white p-6 ${showDemoAdvisor ? "grid gap-5 lg:grid-cols-[minmax(0,1fr)_21rem]" : ""}`}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm text-slate-500">{project.projectCode}</p>
              <h1 className="mt-2 text-3xl font-semibold">{project.name}</h1>
              <p className="mt-2 text-slate-600">{project.address}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <StatusBadge label={scenario.label} tone={scenario.tone} />
              <StatusBadge label={projectRecordStatus} tone="neutral" />
              <StatusBadge
                label={classification.label}
                tone={classification.tone}
              />
            </div>
          </div>
          <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-600">
            {scenario.description}
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            {canUseAdvisor ? (
              <Link className="admin-button" href={`/projects/${projectId}/advisor`}>AI 需求顾问</Link>
            ) : null}
            <Link className="admin-button-secondary" href={`/projects/${projectId}/files`}>项目资料</Link>
            <Link
              className="admin-button-secondary"
              href={`/reports/customer/${projectId}`}
            >
              资料核对报告
            </Link>
          </div>
        </div>
        {showDemoAdvisor ? (
          <DemoSalesAdvisorCard
            projectId={projectId}
            canRequest={project.status !== "ARCHIVED" && currentSelectionContext.isActionable && !hasCustomerHandoff}
            nextAction={latestCustomerAppointment
              ? { href: "#survey-appointment", label: canRespondToCurrentAppointment ? "查看并确认勘察时间" : "查看勘察安排" }
              : hasCustomerHandoff
                ? { href: "#customer-sales-progress", label: "查看跟进进度" }
                : null}
          />
        ) : null}
      </header>

      <div className="mt-6">
        <ProjectWorkbenchSummary
          actionHref={displayedActionHref}
          mobileTouchTarget={!canManageSales}
          nextAction={displayedNextAction}
          currentOwner={customerJourney?.owner}
          workbench={displayedWorkbench}
        />
      </div>

      <CustomerProjectTimeline timeline={projectTimeline} />

      <div className="mt-6 grid min-w-0 gap-6 lg:grid-cols-[1.2fr_1fr]">
        <section className="min-w-0 space-y-6">
          <article className="rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-xl font-semibold">客户原始需求</h2>
              {requirement ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-slate-100 px-3 py-1 text-xs">
                    v{requirement.version}
                  </span>
                  <StatusBadge
                    label={getRequirementStatusPresentation(requirement.status).label}
                    tone={getRequirementStatusPresentation(requirement.status).tone}
                  />
                </div>
              ) : null}
            </div>
            <p className="mt-2 text-sm text-slate-600">按客户提交的需求版本显示。现场专业复核数据见下方。</p>
            {!requirement ? (
              <p className="mt-4 text-slate-500">尚未建立需求，请先从 AI 顾问开始。</p>
            ) : (
              <>
                <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                  <div><dt className="text-slate-500">建筑用途</dt><dd>{requirement.fields.buildingUse ?? "待确认"}</dd></div>
                  <div><dt className="text-slate-500">楼层</dt><dd>{requirement.fields.floorCount ?? "待确认"}</dd></div>
                  <div><dt className="text-slate-500">实际停靠站数</dt><dd>{requirement.fields.stopCount ? `${requirement.fields.stopCount} 站` : "待确认"}</dd></div>
                  <div><dt className="text-slate-500">层高</dt><dd>{requirement.fields.floorHeight ? `${requirement.fields.floorHeight} m` : "待确认"}</dd></div>
                  <div><dt className="text-slate-500">建筑总高</dt><dd>{requirement.fields.buildingHeight ? `${requirement.fields.buildingHeight} m` : "待确认"}</dd></div>
                  <div><dt className="text-slate-500">井道净宽</dt><dd>{requirement.fields.shaftWidthMm !== undefined ? `${requirement.fields.shaftWidthMm} mm` : "待现场测量"}</dd></div>
                  <div><dt className="text-slate-500">井道净深</dt><dd>{requirement.fields.shaftDepthMm !== undefined ? `${requirement.fields.shaftDepthMm} mm` : "待现场测量"}</dd></div>
                  <div><dt className="text-slate-500">底坑深度</dt><dd>{requirement.fields.pitDepthMm !== undefined ? `${requirement.fields.pitDepthMm} mm` : "待现场测量"}</dd></div>
                  <div><dt className="text-slate-500">顶层高度</dt><dd>{requirement.fields.overheadMm !== undefined ? `${requirement.fields.overheadMm} mm` : "待现场测量"}</dd></div>
                  <div><dt className="text-slate-500">预算上限</dt><dd>{requirement.fields.budgetMax ? `¥${requirement.fields.budgetMax.toLocaleString("zh-CN")}` : "待确认"}</dd></div>
                  <div><dt className="text-slate-500">外装条件</dt><dd>{requirement.fields.externalInstallationAllowed === undefined ? "待确认" : requirement.fields.externalInstallationAllowed ? "可以考虑" : "不允许"}</dd></div>
                  <div><dt className="text-slate-500">轮椅通行需求</dt><dd>{requirement.fields.wheelchairAccessRequired === undefined ? "待确认" : requirement.fields.wheelchairAccessRequired ? "需要" : "不需要"}</dd></div>
                  <div><dt className="text-slate-500">专业审核</dt><dd>{requirement.professionalReviewRequired ? "需要" : "不需要"}</dd></div>
                </dl>
                {requirement.missingFields.length > 0 ? (
                  <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                    待补充：
                    {getMissingFieldLabels(requirement.missingFields).join("、")}
                  </p>
                ) : null}
              </>
            )}
          </article>

          <article className="rounded-2xl border border-slate-200 bg-white p-6">
            <h2 className="text-xl font-semibold">{canManageSales ? "初步推荐历史" : "初步推荐"}</h2>
            {!salesHandoffSelection.isActionable &&
            runs.length > 0 &&
            requirement ? (
              <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950">
                {
                  getSalesHandoffSelectionPresentation(
                    salesHandoffSelection.state,
                  ).description
                }
              </p>
            ) : null}
            {runs.length === 0 ? (
              <p className="mt-4 text-slate-500">尚无选型结果。</p>
            ) : (
              <div className="mt-4 space-y-5">
                {(() => {
                  function renderRun(run: (typeof runs)[number]) {
                  const activeRun = canManageSales ? salesHandoffSelection.run : currentSelectionContext.run;
                  const isCurrent = run.id === activeRun?.id;
                  const compact = !canManageSales;
                  const candidates = [
                    ...run.result.recommendations,
                    ...run.result.alternatives,
                    ...run.result.improvementCandidates,
                    ...(run.result.overBudgetCandidates ?? []),
                  ];
                  const budgetUnknownCandidates =
                    run.result.budgetUnknownCandidates ?? [];
                  const unmetCandidates =
                    run.result.unmetCandidates ?? [];
                  const unknownCandidates =
                    run.result.unknownCandidates ?? [];
                  const excludedCandidates =
                    run.result.excludedCandidates ?? [];
                  const shownCandidateCount =
                    candidates.length +
                    budgetUnknownCandidates.length +
                    unmetCandidates.length +
                    unknownCandidates.length +
                    excludedCandidates.length;
                  const content = (
                  <section
                    className="rounded-xl bg-slate-50 p-4"
                    data-selection-current={isCurrent ? "true" : "false"}
                    data-selection-run-id={run.id}
                    key={run.id}
                  >
                    {run.result.recommendations.length === 0 &&
                    (excludedCandidates.length > 0 ||
                      (run.result.overBudgetCandidates ?? []).length > 0) ? (
                      <div
                        className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950"
                        data-selection-no-recommendation
                      >
                        <p className="font-semibold">本次没有推荐型号</p>
                        {excludedCandidates.length > 0 ? (
                          <p>
                            {excludedCandidates.length} 款因实测尺寸冲突被排除（现场实测尺寸与候选要求不一致）。
                          </p>
                        ) : null}
                        {(run.result.overBudgetCandidates ?? []).length > 0 ? (
                          <p>
                            {(run.result.overBudgetCandidates ?? [])
                              .map((candidate) => {
                                const price = candidate.product.price;
                                const low = price?.minimumAmount ?? price?.maximumAmount;
                                const high = price?.maximumAmount ?? price?.minimumAmount;
                                const priceText =
                                  price && low !== undefined
                                    ? price.priceScope === "WHOLE_ITEM"
                                      ? `整项参考价 ¥${low.toLocaleString("zh-CN")}${high !== undefined && high !== low ? `–¥${high.toLocaleString("zh-CN")}` : ""}（${price.validityStatus ?? "参考"}）`
                                      : `参考价 ¥${low.toLocaleString("zh-CN")} 起（非整项口径）`
                                    : "价格待核实";
                                return `${candidate.product.modelCode}${candidate.product.configurationCode ? ` ${candidate.product.configurationCode}` : ""}：${priceText}`;
                              })
                              .join("；")}
                            —— 超出参考预算，不作为推荐。
                          </p>
                        ) : null}
                        <p className="mt-1">
                          下一步：补充现场测量、调整需求条件，或提交销售跟进由顾问协助确认。
                        </p>
                      </div>
                    ) : null}                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold">初步匹配结果</p>
                        <StatusBadge
                          label={
                            isCurrent
                              ? "当前需求选型"
                              : "历史选型"
                          }
                          tone={
                            isCurrent
                              ? "success"
                              : "neutral"
                          }
                        />
                        <StatusBadge
                          label={getSelectionStatusPresentation(run.status).label}
                          tone={getSelectionStatusPresentation(run.status).tone}
                        />
                      </div>
                      <span className="text-xs text-slate-500">{run.createdAt.toLocaleString("zh-CN")}</span>
                    </div>
                    {compact && isCurrent ? (
                      <CustomerSelectionHighlights result={run.result} />
                    ) : null}
                    {compact ? (
                      <details className="mt-4 rounded-xl border border-slate-200 bg-white px-3 py-2" data-selection-technical-details>
                        <summary className="min-h-10 cursor-pointer py-2 text-sm font-medium text-cyan-800">查看全部型号和技术明细</summary>
                        {renderTechnicalDetails()}
                      </details>
                    ) : renderTechnicalDetails()}
                  </section>
                  );

                  function renderTechnicalDetails() {
                    return <>
                    <SelectionBasisSummary run={run} />
                    {shownCandidateCount === 0 ? (
                      <p className="mt-3 text-sm text-slate-600">
                        当前没有满足全部硬约束或预算条件的 DEMO 产品。
                      </p>
                    ) : null}
                    {candidates.length > 0 ? (
                      <div
                        className="mt-3 space-y-3"
                        data-selection-group="comparable"
                      >
                        {candidates.length > 1 ? (
                          <div
                            className="min-w-0 max-w-full overflow-x-auto rounded-lg border border-slate-200 bg-white"
                            data-recommendation-table-scroll
                          >
                            <table className="w-full min-w-[720px] text-left text-sm">
                              <thead className="bg-slate-50 text-slate-600">
                                <tr>
                                  <th className="px-3 py-2">方案</th>
                                  <th className="px-3 py-2">预算</th>
                                  <th className="px-3 py-2">载重 / 速度</th>
                                  <th className="px-3 py-2">最大楼层 / 停靠站 / 行程</th>
                                  <th className="px-3 py-2">适用场景</th>
                                  <th className="px-3 py-2">数据状态</th>
                                </tr>
                              </thead>
                              <tbody>
                                {candidates.map((candidate) => (
                                  <tr
                                    className="border-t border-slate-100"
                                    key={`compare-${run.id}-${candidate.product.productId}`}
                                  >
                                    <td className="px-3 py-2">
                                      {candidate.product.modelCode}
                                      {candidate.product.configurationCode
                                        ? ` · 配置 ${candidate.product.configurationCode}`
                                        : ""}
                                      {" "}·{" "}
                                      {
                                        getRecommendationTypePresentation(
                                          candidate.recommendationType,
                                        ).label
                                      }
                                    </td>
                                    <td className="px-3 py-2">
                                      {
                                        getBudgetAssessmentPresentation(
                                          candidate.budgetAssessment,
                                        ).label
                                      }
                                    </td>
                                    <td className="px-3 py-2">
                                      {candidate.product.specification.capacityKg ?? "待确认"} kg / {candidate.product.specification.speedMps ?? "待确认"} m/s
                                    </td>
                                    <td className="px-3 py-2">
                                      {candidate.product.specification.maxFloors ?? "待确认"} 层 / {candidate.product.specification.maxStops ?? "待确认"} 站 / {candidate.product.specification.maxTravelM ?? "待确认"} m
                                    </td>
                                    <td className="px-3 py-2">
                                      {candidate.product.applicableScenarios
                                        .map(
                                          (item) =>
                                            getScenarioPresentation(item).label,
                                        )
                                        .join("、") || "待确认"}
                                    </td>
                                    <td className="px-3 py-2">
                                      {
                                        getDataClassificationPresentation(
                                          candidate.dataClassification,
                                        ).label
                                      }
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : null}
                        {candidates.map((candidate) => (
                          <SelectionComparisonCard
                            candidate={candidate}
                            key={`${run.id}-${candidate.product.productId}-${candidate.recommendationType}`}
                          />
                        ))}
                      </div>
                    ) : null}
                    {unmetCandidates.length > 0 ? (
                      <div
                        className="mt-3 space-y-3"
                        data-selection-group="unmet"
                      >
                        <div>
                          <p className="text-sm font-semibold text-rose-950">
                            不满足已记录需求
                          </p>
                          <p className="mt-1 text-xs leading-5 text-rose-900">
                            以下候选明确不满足已记录需求，不进入首推或备选，也不据此判为预算内或值得比较。
                          </p>
                        </div>
                        {unmetCandidates.map((candidate) => (
                          <SelectionComparisonCard
                            candidate={candidate}
                            key={`unmet-${run.id}-${candidate.product.productId}`}
                          />
                        ))}
                      </div>
                    ) : null}
                    {unknownCandidates.length > 0 ? (
                      <div
                        className="mt-3 space-y-3"
                        data-selection-group="unknown-spec"
                      >
                        <div>
                          <p className="text-sm font-semibold text-amber-950">
                            关键规格未知
                          </p>
                          <p className="mt-1 text-xs leading-5 text-amber-900">
                            关键规格或需求覆盖来源尚未确认，不冒充满足，不进入首推或备选。
                          </p>
                        </div>
                        {unknownCandidates.map((candidate) => (
                          <SelectionComparisonCard
                            candidate={candidate}
                            key={`unknown-${run.id}-${candidate.product.productId}`}
                          />
                        ))}
                      </div>
                    ) : null}
                    {budgetUnknownCandidates.length > 0 ? (
                      <div
                        className="mt-3 space-y-3"
                        data-selection-group="budget-unknown"
                      >
                        <div>
                          <p className="text-sm font-semibold text-slate-800">
                            总预算暂不可判断
                          </p>
                          <p className="mt-1 text-xs leading-5 text-slate-600">
                            缺少明确人民币整项报价来源、币种不符或总价证据冲突时，不判预算内或值得比较，不自行换汇或取低价。
                          </p>
                        </div>
                        {budgetUnknownCandidates.map((candidate) => (
                          <SelectionComparisonCard
                            candidate={candidate}
                            key={`budget-unknown-${run.id}-${candidate.product.productId}`}
                          />
                        ))}
                      </div>
                    ) : null}
                    {excludedCandidates.length > 0 ? (
                      <div
                        className="mt-3 space-y-3"
                        data-selection-group="excluded"
                      >
                        <div>
                          <p className="text-sm font-semibold text-rose-950">
                            因现场尺寸冲突排除
                          </p>
                          <p className="mt-1 text-xs leading-5 text-rose-900">
                            有来源的现场记录与候选尺寸存在明确冲突时仅保留排除证据，不输出工程适配结论。
                          </p>
                        </div>
                        {excludedCandidates.map((candidate) => (
                          <ExcludedSelectionCandidateCard
                            candidate={candidate}
                            key={`excluded-${run.id}-${candidate.product.productId}`}
                          />
                        ))}
                      </div>
                    ) : null}
                    {run.result.missingInformation.length > 0 ? (
                      <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-950">
                        尚缺信息：
                        {getMissingFieldLabels(
                          run.result.missingInformation,
                        ).join("、")}
                      </p>
                    ) : null}
                    <p className="mt-3 text-xs leading-5 text-slate-500">
                      {run.result.riskWarnings.join("；")} 规则版本：{run.rulesVersion}
                    </p>
                    </>;
                  }
                  return compact && !isCurrent ? (
                    <details key={run.id} className="rounded-xl border border-slate-200 px-3 py-2" data-selection-history={run.id}>
                      <summary className="min-h-10 cursor-pointer py-2 text-sm font-medium text-slate-700">历史选型 · {run.createdAt.toLocaleString("zh-CN")}</summary>
                      {content}
                    </details>
                  ) : content;
                  }

                  if (canManageSales) return runs.map(renderRun);
                  const current = currentSelectionContext.run;
                  const past = runs.filter((run) => run.id !== current?.id);
                  return (
                    <>
                      {current ? renderRun(current) : null}
                      {past.length > 0 ? (
                        <details className="rounded-xl border border-slate-200 p-3" data-selection-history-list>
                          <summary className="min-h-10 cursor-pointer py-2 text-sm font-medium text-slate-700">
                            查看历史选型（{past.length}）
                          </summary>
                          <div className="mt-2 space-y-2">{past.map(renderRun)}</div>
                        </details>
                      ) : null}
                    </>
                  );
                })()}
              </div>
            )}
          </article>
        </section>

        <aside className="min-w-0 space-y-6">
          {customerQuoteUnavailable ? (
            <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-amber-950">
                  报价暂不可用
                </h2>
                <StatusBadge label="暂不可用" tone="warning" />
              </div>
              <p className="mt-3 text-sm leading-6 text-amber-900">
                当前项目需求、选型和销售交接进度仍可正常查看。报价发布功能尚未就绪，请稍后刷新页面重试。
              </p>
            </section>
          ) : null}
          {customerPublishedQuote ? (
            <section
              className="scroll-mt-6 rounded-2xl border border-emerald-200 bg-white p-5"
              id="published-quote"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">已发布报价</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    label={
                      customerQuoteExpired
                        ? "已过期"
                        : "当前有效"
                    }
                    tone={
                      customerQuoteExpired
                        ? "warning"
                        : "success"
                    }
                  />
                  <Link
                    className="rounded-lg border border-cyan-800 px-3 py-2 text-sm font-semibold text-cyan-900 hover:bg-cyan-50"
                    data-quote-print-link="true"
                    href={buildCustomerQuotePrintHref(
                      projectId,
                      customerPublishedQuote.publicationId,
                    )}
                  >
                    打印报价单
                  </Link>
                </div>
              </div>
              <p className="mt-2 text-sm text-slate-500">
                报价版本 v{customerPublishedQuote.version} ·{" "}
                {customerPublishedQuote.dataClassification}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {`发布时间：${formatBusinessDateTimeLabel(
                  customerPublishedQuote.publishedAt,
                )}`}
              </p>
              <p
                className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700"
                data-published-quote-scope
              >
                {customerPublishedQuote.scope}
              </p>
              {customerPublishedQuote.selectedConfiguration ? (
                <AdoptedConfigurationSummary
                  className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4"
                  configuration={
                    customerPublishedQuote.selectedConfiguration
                  }
                  dataScope="CUSTOMER"
                />
              ) : null}
              <div
                className="mt-4 min-w-0 max-w-full rounded-xl border border-slate-200"
                data-quote-lines-scroll
              >
                <table className="w-full text-left text-sm max-lg:block">
                  <thead className="bg-slate-50 text-slate-600 max-lg:sr-only">
                    <tr>
                      <th
                        className="px-3 py-2 font-medium"
                        data-quote-line-header="category"
                      >
                        费用分类
                      </th>
                      <th
                        className="px-3 py-2 font-medium"
                        data-quote-line-header="description"
                      >
                        说明
                      </th>
                      <th
                        className="px-3 py-2 text-right font-medium"
                        data-quote-line-header="amount"
                      >
                        金额
                      </th>
                    </tr>
                  </thead>
                  <tbody className="max-lg:block">
                    {customerPublishedQuote.lines.map((line) => (
                      <tr
                        className="border-t border-slate-200 max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:items-start max-lg:first:border-t-0"
                        data-quote-line-row={line.category}
                        key={line.category}
                      >
                        <td
                          className="px-3 py-2 max-lg:font-semibold"
                          data-quote-line-cell="category"
                        >
                          {
                            {
                              EQUIPMENT: "设备费用",
                              INSTALLATION: "安装费用",
                              CIVIL_SHAFT: "土建或井道费用",
                              TAX: "税费",
                            }[line.category]
                          }
                        </td>
                        <td
                          className="break-words px-3 py-2 max-lg:col-span-2 max-lg:row-start-2 max-lg:pt-0"
                          data-quote-line-cell="description"
                        >
                          {line.description}
                        </td>
                        <td
                          className="px-3 py-2 text-right tabular-nums max-lg:col-start-2 max-lg:row-start-1 max-lg:font-semibold"
                          data-quote-line-cell="amount"
                        >
                          {formatMinorAsYuan(line.amountMinor)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <dl
                className="mt-4 grid gap-2 rounded-xl bg-emerald-50 p-3 text-sm sm:grid-cols-3"
                data-published-quote-totals
              >
                <div>
                  <dt className="text-xs text-emerald-800">小计</dt>
                  <dd className="font-semibold">
                    {formatMinorAsYuan(
                      customerPublishedQuote.subtotalAmountMinor,
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-emerald-800">税费</dt>
                  <dd className="font-semibold">
                    {formatMinorAsYuan(
                      customerPublishedQuote.taxAmountMinor,
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-emerald-800">总价</dt>
                  <dd className="font-semibold">
                    {formatMinorAsYuan(
                      customerPublishedQuote.totalAmountMinor,
                    )}
                  </dd>
                </div>
              </dl>
              {customerPublishedQuote.selectedConfiguration === null ? (
                <p
                  className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
                  data-quote-no-config-notice
                >
                  本版报价未指定设备配置：仅供参考，不代表已选定方案或工程适配结论。
                </p>
              ) : null}
              <QuoteBoundBudgetSummary
                budget={customerPublishedQuote.boundRequirement}
                totalAmountMinor={customerPublishedQuote.totalAmountMinor}
                currency={customerPublishedQuote.currency}
              />
              {customerPublishedQuoteChange ? (
                <CustomerPublishedQuoteChangeSummary
                  change={customerPublishedQuoteChange.change}
                  currentVersion={customerPublishedQuote.version}
                  sourceVersion={
                    customerPublishedQuoteChange.sourceVersion
                  }
                />
              ) : null}
              {customerPublishedQuote.customerFacingNote ? (
                <section
                  className="mt-4 rounded-xl border border-emerald-200 bg-white p-4"
                  data-published-quote-customer-facing-note
                >
                  <p className="text-xs font-medium text-emerald-800">
                    随本版报价发布
                  </p>
                  <h3 className="mt-1 text-base font-semibold text-slate-950">
                    报价说明
                  </h3>
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">
                    {customerPublishedQuote.customerFacingNote}
                  </p>
                </section>
              ) : null}
              <p className="mt-3 text-xs leading-5 text-slate-500">
                {`有效期至：${formatBusinessDateTimeLabel(
                  customerPublishedQuote.validUntil,
                )}。本页不展示内部备注、审核意见或未发布版本。`}
              </p>
              {!quoteMatchesCurrentRequirement && (
                <p className="mt-2 text-sm text-amber-900">历史报价对应旧需求版本。当前需求需重新核对报价。</p>
              )}
              {canRespondToQuote && quoteMatchesCurrentRequirement ? (
                <>
                  <QuoteResponseForm
                    currentResponse={customerPublishedQuote.response}
                    expired={customerQuoteExpired}
                    key={`response-${customerPublishedQuote.publicationId}`}
                    projectId={projectId}
                    publicationId={
                      customerPublishedQuote.publicationId
                    }
                  />
                  <QuoteConfirmationForm
                    currentConfirmation={
                      customerPublishedQuote.confirmation ?? null
                    }
                    expired={customerQuoteExpired}
                    key={`confirmation-${customerPublishedQuote.publicationId}`}
                    projectId={projectId}
                    publicationId={
                      customerPublishedQuote.publicationId
                    }
                    selectedConfiguration={
                      customerPublishedQuote.selectedConfiguration
                    }
                    totalAmountMinor={
                      customerPublishedQuote.totalAmountMinor
                    }
                    version={customerPublishedQuote.version}
                  />
                </>
              ) : null}
            </section>
          ) : null}
          <section
            className="rounded-2xl border border-slate-200 bg-white p-5"
            data-customer-journey
            id="journey"
          >
            <h2 className="text-lg font-semibold">办理进度</h2>
            {customerJourney ? (
              <p className="mt-2 text-sm text-slate-700" data-journey-next>
                当前阶段：{customerJourney.stage} · 负责方：{customerJourney.owner}
              </p>
            ) : null}
            <ol className="mt-3 grid gap-2 text-sm">
              <li data-journey-stage="SURVEY">
                <span className="font-medium">勘察安排：</span>
                {customerFieldSurvey
                  ? "已派工，现场进度见下方。"
                  : appointmentConfirmed
                    ? "预约已确认，等待销售派工与勘察。"
                    : latestCustomerAppointment?.status === "PROPOSED"
                      ? "等待客户确认预约时间。"
                      : "等待销售提出勘察预约。"}
              </li>
              <li data-journey-stage="DOC_REVIEW">
                <span className="font-medium">资料核对：</span>
                {customerFieldSurvey
                  ? `${customerFieldSurvey.statusLabel} · 勘察人员 ${customerFieldSurvey.surveyorName}`
                  : "尚未派工。"}
              </li>
              <li data-journey-stage="PLAN">
                <span className="font-medium">选型方案：</span>
                {hasPostSurveySelection
                  ? "已基于勘察结果生成勘察后方案。"
                  : "勘察资料核对后可基于实测结果重新选型。"}
              </li>
              <li data-journey-stage="QUOTE">
                <span className="font-medium">报价：</span>
                {customerPublishedQuote
                  ? customerPublishedQuote.confirmation
                    ? `你已确认报价版本 v${customerPublishedQuote.version}。`
                    : `已发布报价版本 v${customerPublishedQuote.version}。`
                  : "等待销售发布报价。"}
              </li>
              <li data-journey-stage="CONTRACT">
                <span className="font-medium">合同归档：</span>
                {currentSignedContract
                  ? "当前报价对应的已签合同已归档并发布。"
                  : customerSignedContracts.length > 0
                    ? "下方有历史合同，当前报价尚未归档。"
                    : "待销售归档已签合同并发布。"}
              </li>
            </ol>
          </section>
          {customerSignedContracts.length > 0 ? (
            <section
              className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5"
              data-customer-signed-contract
              id="signed-contract"
            >
              <h2 className="text-lg font-semibold">已签合同</h2>
              <Link className="mt-2 inline-flex text-sm text-cyan-800 underline" href={`/projects/${projectId}/fulfillment`}>
                工程履约与售后维保
              </Link>
              <ul className="mt-3 divide-y divide-slate-200 text-sm">
                {customerSignedContracts.map((archive) => (
                  <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={archive.id}>
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <p className="font-medium">{archive.displayName}</p>
                      {archive.id !== currentSignedContract?.id ? (
                        <p className="mt-1 text-xs text-slate-600">历史报价合同</p>
                      ) : null}
                      {archive.publishedAt ? (
                        <p className="mt-1 text-xs text-slate-600">
                          发布时间 {archive.publishedAt.toLocaleString("zh-CN")}
                        </p>
                      ) : null}
                    </div>
                    <a
                      aria-label={`下载合同：${archive.displayName}`}
                      className="admin-button-secondary inline-flex items-center"
                      href={`/api/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(archive.fileId)}/versions/${encodeURIComponent(archive.fileVersionId)}/content`}
                    >
                      下载合同
                    </a>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-slate-500">
                已签合同按已确认的报价版本归档，仅展示经销售发布给客户的版本。
              </p>
            </section>
          ) : null}
          {customerFieldSurvey ? (
            <section className="rounded-2xl border border-slate-200 bg-white p-5" data-verified-survey-data>
              <h2 className="text-lg font-semibold">最新已核实勘察数据</h2>
              {customerFieldSurvey.verifiedMeasurements.length ? (
                <>
                  <p className="mt-2 text-sm text-slate-600">来源：现场勘察报告 v{customerFieldSurvey.reportVersion} · 专业复核</p>
                  <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                    {SURVEY_VERIFICATION_FIELDS.map((field) => {
                      const measurement = customerFieldSurvey.verifiedMeasurements.find((item) => item.fieldKey === field.key);
                      return <div key={field.key}><dt className="text-slate-600">{field.label}</dt>
                        <dd>{measurement ? `${measurement.valueNumber} ${field.unit}` : "待核实"}</dd></div>;
                    })}
                  </dl>
                </>
              ) : <p className="mt-2 text-sm text-slate-600">当前报告尚无可展示的专业复核数据。</p>}
            </section>
          ) : null}
          {customerFieldSurvey ? (
            <section
              className="scroll-mt-6 rounded-2xl border border-violet-200 bg-white p-5"
              data-field-survey-progress
              data-field-survey-status={customerFieldSurvey.statusLabel}
              id="field-survey"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">现场勘察</h2>
                <StatusBadge
                  label={customerFieldSurvey.statusLabel}
                  tone={customerFieldSurvey.statusTone}
                />
              </div>
              <p className="mt-2 text-sm text-slate-700">
                勘察人员：{customerFieldSurvey.surveyorName}
              </p>
              {customerFieldSurvey.surveyUnit ? (
                <p className="mt-1 text-sm text-slate-700">
                  勘察单位：{customerFieldSurvey.surveyUnit}
                </p>
              ) : null}
              {customerFieldSurvey.arrivedAt ? (
                <p className="mt-1 text-sm text-slate-700">
                  {`实际到场：${formatBusinessDateTimeLabel(customerFieldSurvey.arrivedAt)}`}
                </p>
              ) : null}
              {customerFieldSurvey.submittedAt ? (
                <p className="mt-1 text-sm text-slate-700">
                  {`提交时间：${formatBusinessDateTimeLabel(customerFieldSurvey.submittedAt)}`}
                </p>
              ) : null}
              <p className="mt-2 text-sm text-slate-700">
                {customerFieldSurvey.description}
              </p>
              {customerFieldSurvey.pendingMaterials ? (
                <p className="mt-1 text-sm text-slate-700">
                  报告提交时记录的待补资料：{customerFieldSurvey.pendingMaterials}
                </p>
              ) : null}
              {customerFieldSurvey.nextStep ? (
                <p className="mt-1 text-sm text-slate-700">
                  报告 v{customerFieldSurvey.reportVersion} 提交时记录：{customerFieldSurvey.nextStep}
                </p>
              ) : null}
              {customerFieldSurvey.revisedFromReview ? (
                <p className="mt-1 text-sm text-amber-900">
                  审核意见：{customerFieldSurvey.revisedFromReview}
                </p>
              ) : null}
              <p className="mt-2 text-xs leading-5 text-slate-500">
                现场勘察进度仅说明当前安排与资料审核状态，不构成工程结论或正式报价。
              </p>
            </section>
          ) : null}
          {customerAppointments.length > 0 ? (
            <section
              className="scroll-mt-6 rounded-2xl border border-cyan-200 bg-white p-5"
              id="survey-appointment"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">勘察预约</h2>
                <StatusBadge
                  label={
                    latestCustomerAppointmentPresentation?.label ??
                    "尚未预约"
                  }
                  tone={
                    latestCustomerAppointmentPresentation?.tone ??
                    "neutral"
                  }
                />
              </div>
              {latestCustomerAppointment ? (
                <div className="mt-3 rounded-xl bg-cyan-50 p-4 text-sm">
                  <p className="font-medium text-cyan-950">
                    {`预约安排：${formatBusinessDateTimeLabel(
                      latestCustomerAppointment.proposedAt,
                    )}`}
                  </p>
                  {showDemoAdvisor ? (
                    <p className="mt-1 text-sm text-cyan-900">拟安排：{demoSurveyTeam.surveyorLabel}</p>
                  ) : null}
                  <p className="mt-1 text-xs text-cyan-900">
                    {`提出时间：${formatBusinessDateTimeLabel(
                      latestCustomerAppointment.createdAt,
                    )}`}
                  </p>
                  {latestCustomerAppointment.respondedAt ? (
                    <p className="mt-1 text-xs text-cyan-900">
                      {`客户回应：${formatBusinessDateTimeLabel(
                        latestCustomerAppointment.respondedAt,
                      )}`}
                    </p>
                  ) : null}
                  <p className="mt-1 text-xs leading-5 text-slate-600">
                    {latestCustomerAppointmentPresentation?.description}
                  </p>
                  {latestCustomerAppointment.note ? (
                    <p className="mt-2 text-xs text-slate-600">
                      已提交说明：{latestCustomerAppointment.note}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {latestCustomerAppointment &&
              canRespondToCurrentAppointment ? (
                <SurveyAppointmentResponseForm
                  appointmentId={latestCustomerAppointment.id}
                  projectId={projectId}
                />
              ) : null}
              {customerAppointments.length > 1 ? (
                <details className="mt-3 text-xs text-slate-500">
                  <summary className="cursor-pointer font-medium">
                    预约历史（{customerAppointments.length}）
                  </summary>
                  <ul className="mt-2 space-y-1">
                    {customerAppointments.map((appointment) => (
                      <li className="rounded-md bg-cyan-50 px-2 py-1" key={appointment.id}>
                        <span>
                          {`预约安排：${formatBusinessDateTimeLabel(
                            appointment.proposedAt,
                          )}`}{" "}
                          ·{" "}
                          {
                            getSurveyAppointmentStatusPresentation(
                              appointment.status,
                            ).label
                          }
                        </span>
                        <span className="mt-1 block text-slate-500">
                          {`提出时间：${formatBusinessDateTimeLabel(
                            appointment.createdAt,
                          )}`}
                        </span>
                        {appointment.respondedAt ? (
                          <span className="mt-1 block text-slate-500">
                            {`客户回应：${formatBusinessDateTimeLabel(
                              appointment.respondedAt,
                            )}`}
                          </span>
                        ) : null}
                        {appointment.note ? (
                          <span className="mt-1 block text-slate-500">
                            已提交说明：{appointment.note}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {latestCustomerAppointment?.status === "RESCHEDULE_REQUESTED" ? (
                <p
                  className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-2 text-sm text-blue-900"
                  data-appointment-reschedule-waiting
                >
                  你已请求改期，等待销售重新安排时间并提出新的预约（负责人：销售）。
                </p>
              ) : null}
              <p className="mt-3 text-xs leading-5 text-slate-500">
                预约仅记录安排，不自动生成勘察结论、工程确认或报价依据。
              </p>
              {customerAttendanceState?.state === "UNAVAILABLE" ? (
                <p className="mt-2 text-xs text-slate-500">
                  到场记录暂不可用，其他项目进度仍可查看。
                </p>
              ) : customerAttendanceState?.state === "AVAILABLE" &&
                customerAttendanceState.record ? (
                <div
                  className="mt-4 scroll-mt-6 rounded-xl border border-orange-200 bg-orange-50 p-4"
                  id="survey-attendance"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-orange-950">现场进展</p>
                    <StatusBadge label="已到场" tone="success" />
                  </div>
                  <p className="mt-2 text-sm text-slate-700">
                    {`实际到场：${formatBusinessDateTimeLabel(
                      customerAttendanceState.record.arrivedAt,
                    )}`}
                  </p>
                  <p className="mt-2 text-sm text-slate-700">
                    待补资料：
                    {customerAttendanceState.record.pendingMaterials || "无"}
                  </p>
                  <p className="mt-2 text-sm text-slate-700">
                    下一步：{customerAttendanceState.record.nextStep}
                  </p>
                  <p className="mt-2 text-xs leading-5 text-slate-500">
                    现场进展仅代表勘察安排进度，不构成工程结论、专业确认或正式报价。
                  </p>
                  {customerChecklistState?.state === "UNAVAILABLE" ? (
                    <p className="mt-2 text-xs text-slate-500">
                      待补资料清单暂不可用，到场记录仍可查看。
                    </p>
                  ) : customerChecklistState?.state === "AVAILABLE" ? (
                    <div
                      className="mt-3 scroll-mt-6 rounded-lg bg-white p-3"
                      id="survey-checklist"
                    >
                      <p className="text-sm font-medium">待补资料</p>
                      {customerChecklistState.items.length > 0 ? (
                        <ul className="mt-2 space-y-2">
                          {customerChecklistState.items.map((item) => (
                            <li
                              className="flex flex-wrap items-center justify-between gap-2"
                              key={item.id}
                            >
                              <span className="text-sm">{item.label}</span>
                              <span className="text-xs text-slate-500">
                                {item.status === "RECEIVED" &&
                                item.receivedAt
                                  ? `已收到：${formatBusinessDateTimeLabel(
                                      item.receivedAt,
                                    )}`
                                  : "待补"}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-2 text-xs text-slate-500">
                          当前没有待补资料。
                        </p>
                      )}
                      {checklistUploadHref ? (
                        <div className="mt-3 rounded-lg border border-cyan-200 bg-cyan-50 p-3">
                          <Link
                            className="admin-button inline-flex max-sm:min-h-11 max-sm:items-center"
                            data-checklist-upload-link
                            href={checklistUploadHref}
                          >
                            上传补充资料
                          </Link>
                          <p className="mt-2 text-xs leading-5 text-slate-600">
                            上传仅提交文件版本，待补项仍由销售负责人登记收到。
                          </p>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {customerDocumentReviewState?.state === "UNAVAILABLE" ? (
                    <p className="mt-2 text-xs text-slate-500">
                      资料完整性审核暂不可用，其他项目进度仍可查看。
                    </p>
                  ) : customerDocumentReviewState?.state === "AVAILABLE" ? (
                    <div className="mt-3 rounded-lg border border-cyan-200 bg-white p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-medium">资料完整性审核</p>
                        <StatusBadge
                          label={
                            getCustomerSurveyDocumentReviewPresentation(
                              customerDocumentReviewState.progress.status,
                            ).label
                          }
                          tone={
                            getCustomerSurveyDocumentReviewPresentation(
                              customerDocumentReviewState.progress.status,
                            ).tone
                          }
                        />
                      </div>
                      <p className="mt-2 text-xs leading-5 text-slate-600">
                        {
                          getCustomerSurveyDocumentReviewPresentation(
                            customerDocumentReviewState.progress.status,
                          ).description
                        }
                      </p>
                      {customerDocumentReviewState.progress
                        .publicRequirement ? (
                        <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-950">
                          补充要求：
                          {
                            customerDocumentReviewState.progress
                              .publicRequirement
                          }
                        </p>
                      ) : null}
                      {customerDocumentReviewState.progress.submittedAt ? (
                        <p className="mt-2 text-xs text-slate-500">
                          送审时间：
                          {customerDocumentReviewState.progress.submittedAt.toLocaleString(
                            "zh-CN",
                          )}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}
          {!canManageSales && canCreateHandoff && customerSalesProgress ? (
            <section id="customer-sales-progress" className="scroll-mt-6 rounded-2xl border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">{downstream ? "历史销售交接" : "销售交接进度"}</h2>
                {!downstream && <StatusBadge
                  label={
                    getCustomerSalesProgressPresentation(
                      customerSalesProgress.progressState,
                    ).label
                  }
                  tone={
                    getCustomerSalesProgressPresentation(
                      customerSalesProgress.progressState,
                    ).tone
                  }
                />}
              </div>
              {!downstream && <p className="mt-3 text-sm leading-6 text-slate-700">
                {
                  getCustomerSalesProgressPresentation(
                    customerSalesProgress.progressState,
                  ).description
                }
              </p>}
              {customerSalesProgress.summary ? (
                <p className="mt-3 rounded-lg bg-slate-50 p-3 text-sm leading-6 text-slate-700">
                  已提交摘要：{customerSalesProgress.summary}
                </p>
              ) : null}
              {customerSalesProgress.updatedAt ? (
                <p className="mt-3 text-xs text-slate-500">
                  最近更新：
                  {customerSalesProgress.updatedAt.toLocaleString("zh-CN")}
                </p>
              ) : null}
              <p className="mt-3 text-xs leading-5 text-slate-500">
                此处不展示销售内部备注或未经发布的销售结论。
              </p>
            </section>
          ) : null}
          {canManageSales ? (
            <section
              className="rounded-2xl border border-slate-200 bg-white p-5"
              id="sales-progress"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">销售进展</h2>
                {salesHandoff ? (
                  <StatusBadge
                    label={
                      getSalesStatusPresentation(salesHandoff.status).label
                    }
                    tone={getSalesStatusPresentation(salesHandoff.status).tone}
                  />
                ) : (
                  <StatusBadge label="尚未提交" tone="neutral" />
                )}
              </div>
              {salesHandoff ? (
                <>
                  <p className="mt-3 text-sm leading-6 text-slate-700">
                    {salesHandoff.summary ?? "暂无销售交接摘要。"}
                  </p>
                  {salesHandoff.budgetConcern ? (
                    <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
                      预算事项：{salesHandoff.budgetConcern}
                    </p>
                  ) : null}
                  <p className="mt-3 text-xs text-slate-500">
                    最近更新：{salesHandoff.updatedAt.toLocaleString("zh-CN")}
                  </p>
                </>
              ) : (
                <p className="mt-3 text-sm leading-6 text-slate-600">
                  尚无销售交接记录。
                </p>
              )}
            </section>
          ) : null}
          {canCreateHandoff ? (
            <div id="sales-handoff">
              <CreateSalesHandoffForm
                initialBaselineExtractionId={baselineExtractionId}
                initialComparisonExtractionId={comparisonExtractionId}
                disabledReason={
                  !currentSelectionContext.isActionable
                    ? getSalesHandoffSelectionPresentation(
                        currentSelectionContext.state,
                      ).description
                    : !canManageSales &&
                        customerSalesProgress &&
                        customerSalesProgress.progressState !== "NONE"
                      ? getCustomerSalesProgressPresentation(
                          customerSalesProgress.progressState,
                        ).description
                    : salesHandoffMatchesCurrentSelection &&
                        salesHandoff?.status === "CLOSED"
                      ? "销售交接已关闭，历史记录只读，不能继续修改交接摘要。"
                    : salesHandoffMatchesCurrentSelection
                      ? "当前需求与选型已有销售交接，销售团队会按当前进度继续处理。"
                      : null
                }
                projectId={projectId}
              />
            </div>
          ) : null}
          <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm leading-6 text-amber-900">
            <h2 className="font-semibold">专业边界</h2>
            <p className="mt-2">
              当前页面展示的是 DEMO_MOCK 的初步建议，不替代现场勘察、结构评估、正式技术审核或销售报价。
            </p>
          </section>
        </aside>
      </div>
    </main>
  );
}
