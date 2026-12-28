import { parseQuoteBoundBudget, type QuoteBoundBudget } from "./quote-bound-budget";
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";

import {
  QUOTE_CUSTOMER_FACING_NOTE_MAX_LENGTH,
  QUOTE_RESPONSE_ADJUSTMENT_NOTE_MAX_LENGTH,
  contractPreparationReviewDecisionSchema,
  quoteContractPreparationItemStatusSchema,
  quoteResponseTypeSchema,
} from "@elevator/contracts";
import type {
  ContractPreparationDraftCreateInput,
  ContractPreparationReviewDecisionInput,
  ContractPreparationReviewSubmitInput,
  QuoteContractPreparationItemUpdateInput,
  QuotePublishInput,
  ProjectReviewerRole,
  QuoteDraftSaveInput,
  QuoteReviewInput,
  QuoteConfirmationCreateInput,
  QuoteResponseInput,
  QuoteResponseType,
  QuoteRevisionCreateInput,
  SalesFollowUpInput,
  SalesHandoffReassignInput,
  SalesHandoffReviewShareMode,
  SurveyChecklistAddInput,
  SurveyChecklistReceiveInput,
  SurveyAppointmentAction,
  SurveyAttendanceRecordInput,
  SurveyAppointmentProposalInput,
  SurveyAppointmentResponseInput,
  SurveyDocumentReviewDecision,
  SurveyDocumentReviewInput,
  SurveyDocumentReviewSubmitInput,
} from "@elevator/contracts";
import { Prisma } from "@prisma/client";

import { AppError } from "@/server/http/errors";
import { prisma } from "@/server/prisma";

import {
  calculateQuoteDraftTotals,
  normalizeQuoteDraftLines,
  type NormalizedQuoteDraftLine,
} from "./quote-draft";

const IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const REQUEST_PATTERN = /^[A-Za-z0-9_-]{16,100}$/;
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const SESSION_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;
const QUOTE_PUBLICATION_COMMAND_NAMES = [
  "app_sales_publish_quote_v1",
  "app_get_customer_quote_publication_v1",
] as const;
const QUOTE_REVISION_COMMAND_NAMES = [
  "app_sales_create_quote_revision_v1",
] as const;
const CUSTOMER_QUOTE_PENDING_LIST_COMMAND_NAMES = [
  "app_list_customer_quote_pending_v1",
] as const;
const QUOTE_RESPONSE_COMMAND_NAMES = [
  "app_create_customer_quote_response_v1",
  "app_list_sales_quote_responses_v1",
] as const;
const QUOTE_CONFIRMATION_COMMAND_NAMES = [
  "app_create_customer_quote_confirmation_v1",
  "app_list_sales_quote_confirmations_v1",
] as const;
const CONTRACT_PREPARATION_COMMAND_NAMES = [
  "app_sales_create_contract_preparation_draft_v1",
] as const;
const CONTRACT_PREPARATION_ITEM_COMMAND_NAMES = [
  "app_sales_record_contract_preparation_item_followup_v1",
] as const;
const CONTRACT_PREPARATION_REVIEW_COMMAND_NAMES = [
  "app_sales_submit_contract_preparation_review_v1",
  "app_sales_decide_contract_preparation_review_v1",
  "app_list_contract_preparation_reviews_v1",
] as const;
const SALES_HANDOFF_REASSIGN_COMMAND_NAMES = [
  "app_sales_reassign_handoff_v1",
] as const;
const SALES_QUOTE_RESPONSE_FOLLOW_UP_COMMAND_NAMES = [
  "app_append_sales_quote_response_followup_v1",
] as const;
const SURVEY_APPOINTMENT_COMMAND_NAMES = [
  "app_sales_propose_survey_appointment_v1",
  "app_customer_respond_survey_appointment_v1",
  "app_list_survey_appointments_v1",
] as const;
const SURVEY_ATTENDANCE_COMMAND_NAMES = [
  "app_sales_record_survey_attendance_v1",
  "app_get_survey_attendance_v1",
] as const;
const SURVEY_CHECKLIST_COMMAND_NAMES = [
  "app_sales_add_survey_checklist_item_v1",
  "app_sales_mark_survey_checklist_received_v1",
  "app_get_survey_attendance_checklist_v1",
] as const;
const SURVEY_DOCUMENT_REVIEW_COMMAND_NAMES = [
  "app_sales_submit_survey_document_review_v1",
  "app_sales_review_survey_document_review_v1",
  "app_get_survey_document_review_v1",
  "app_get_customer_survey_document_review_v1",
  "app_list_survey_document_reviews_v1",
] as const;

export interface SalesCommandSigningConfig {
  keyId: string;
  secret: Uint8Array;
  now?: () => Date;
  createNonce?: () => string;
}

export interface SalesCommandIdentity {
  actorUserId: string;
  authSessionId: string;
  requestId: string;
}

export interface SalesActorClaim {
  version: "2";
  keyId: string;
  actorUserId: string;
  authSessionId: string;
  requestId: string;
  operation: string;
  projectId: string | null;
  objectId: string;
  issuedAtEpoch: string;
  expiresAtEpoch: string;
  nonce: string;
  payloadDigest: string;
}

export interface SignedSalesActorClaim {
  claim: SalesActorClaim;
  signature: Buffer;
  payloadCanonical: string;
  claimCanonical: string;
}

export interface SalesHandoffCreateCommandResult {
  outcome: "OK";
  handoffId: string;
  contextState: string;
  snapshotState: SalesHandoffReviewSnapshotState;
  itemCount: number;
  replayed: boolean;
}

export type SalesHandoffReviewSnapshotState =
  | "NOT_SHARED"
  | "SNAPSHOT_EMPTY"
  | "SNAPSHOT_ITEMS"
  | "LEGACY_NO_SNAPSHOT";

export interface SalesHandoffReviewPreview {
  baselineExtractionId: string;
  comparisonExtractionId: string;
  snapshotDigest: string;
  snapshotState: "SNAPSHOT_EMPTY" | "SNAPSHOT_ITEMS";
  items: Array<{
    fieldKey: string;
    fieldLabel: string;
    reviewStatus: string;
  }>;
}

export interface SalesHandoffReviewSummary {
  snapshotState: SalesHandoffReviewSnapshotState;
  items: Array<{
    fieldLabel: string;
    reviewStatus: string;
  }>;
}

export interface ProjectCreateCommandResult {
  outcome: "OK";
  projectId: string;
  projectCode: string;
  customerId: string;
  replayed: boolean;
}

export interface SalesFollowUpCommandResult {
  outcome: "OK";
  noteId: string;
  statusAfter: string;
  quoteResponseId?: string;
  quotePublicationId?: string;
  handledAt?: Date;
  replayed: boolean;
}

export interface SalesAssignmentCommandResult {
  outcome: "OK";
  handoffId: string;
  assignedUserId: string;
  replayed: boolean;
}

export interface SalesHandoffReassignCommandResult {
  outcome: "OK";
  projectId: string;
  handoffId: string;
  previousAssigneeId: string;
  assignedUserId: string;
  assignmentVersion: string;
  reason: string;
  createdAt: Date;
  replayed: boolean;
}

export interface SalesQualificationCommandResult {
  outcome: "OK";
  salesUserId: string;
  replayed: boolean;
}

export interface SurveyorQualificationCommandResult {
  outcome: "OK";
  surveyorUserId: string;
  replayed: boolean;
}

export interface ProjectReviewerAssignmentCommandResult {
  outcome: "OK";
  assignmentId: string;
  projectId: string;
  reviewerRole: ProjectReviewerRole;
  userId: string;
  replayed: boolean;
}

export interface ProjectReviewerRevocationCommandResult {
  outcome: "OK";
  assignmentId: string | null;
  projectId: string;
  reviewerRole: ProjectReviewerRole;
  userId: string;
  revoked: boolean;
  replayed: boolean;
}

export interface QuoteDraftSaveCommandResult {
  outcome: "OK";
  draftId: string;
  versionId: string;
  version: number;
  status: "DRAFT" | "INTERNAL_REVIEW_PENDING";
  replayed: boolean;
}

export interface QuoteDraftSubmitCommandResult {
  outcome: "OK";
  draftId: string;
  versionId: string;
  version: number;
  status: "INTERNAL_REVIEW_PENDING";
  replayed: boolean;
}

export interface QuoteReviewCommandResult {
  outcome: "OK";
  draftId: string;
  versionId: string;
  version: number;
  status: "INTERNAL_REVIEW_APPROVED" | "INTERNAL_REVIEW_REJECTED";
  decision: "APPROVED" | "REJECTED";
  reason: string | null;
  replayed: boolean;
}

export interface QuoteReviewRecord {
  id: string;
  reviewerUserId: string;
  reviewerName: string;
  decision: "APPROVED" | "REJECTED";
  reason: string | null;
  createdAt: Date;
}

export interface QuotePublicationRecord {
  id: string;
  publishedAt: Date;
  validUntil: Date;
}

export interface QuotePublishCommandResult {
  outcome: "OK";
  publicationId: string;
  versionId: string;
  version: number;
  validUntil: Date;
  replayed: boolean;
}

export interface QuoteRevisionCreateCommandResult {
  outcome: "OK";
  revisionId: string;
  draftId: string;
  versionId: string;
  version: number;
  status: QuoteVersionStatus;
  replayed: boolean;
}

export interface QuoteRevisionRecord {
  id: string;
  sourcePublicationId: string;
  sourceVersionId: string;
  sourceResponseId: string;
}

export interface CustomerQuoteResponse {
  id: string;
  publicationId: string;
  responseType: QuoteResponseType;
  adjustmentNote: string | null;
  createdAt: Date;
  handlingState: "PENDING" | "HANDLED";
  handledAt: Date | null;
}

export interface QuoteResponseCommandResult {
  outcome: "OK";
  responseId: string;
  publicationId: string;
  version: number;
  responseType: QuoteResponseType;
  adjustmentNote: string | null;
  createdAt: Date;
  replayed: boolean;
}

export interface QuoteConfirmationCommandResult {
  outcome: "OK";
  confirmationId: string;
  publicationId: string;
  versionId: string;
  version: number;
  createdAt: Date;
  replayed: boolean;
}

export interface SalesQuoteResponseRecord {
  responseId: string;
  projectId: string;
  projectName: string;
  handoffId: string;
  publicationId: string;
  versionId: string;
  version: number;
  responseType: QuoteResponseType;
  adjustmentNote: string | null;
  createdAt: Date;
  contextState: string;
  handlingState: "PENDING" | "HANDLED";
  handlingNoteId: string | null;
  handledAt: Date | null;
}

export interface CustomerQuoteConfirmation {
  id: string;
  publicationId: string;
  versionId: string;
  createdAt: Date;
}

export interface ContractPreparationPendingMaterial {
  id: string;
  label: string;
  sortOrder: number;
  status: "PENDING" | "VERIFIED";
  latestFollowupId: string | null;
  internalNote: string | null;
  updatedAt: Date | null;
  updatedByName: string | null;
}

export interface ContractPreparationDraftSnapshot {
  id: string;
  createdAt: Date;
  quotationVersion: number;
  scope: string;
  currency: string;
  subtotalAmountMinor: number;
  taxAmountMinor: number;
  totalAmountMinor: number;
  selectedConfiguration: QuoteSelectedConfiguration | null;
  lines: QuoteVersionLine[];
  canUpdateProgress: boolean;
  verifiedCount: number;
  pendingCount: number;
  pendingMaterials: ContractPreparationPendingMaterial[];
  reviewSubmissions: ContractPreparationReviewSubmission[];
}

export interface SalesQuoteConfirmationRecord {
  confirmationId: string;
  projectId: string;
  projectName: string;
  handoffId: string;
  publicationId: string;
  versionId: string;
  version: number;
  scope: string;
  currency: string;
  subtotalAmountMinor: number;
  taxAmountMinor: number;
  totalAmountMinor: number;
  selectedConfiguration: QuoteSelectedConfiguration | null;
  createdAt: Date;
  contextState: "CURRENT" | "HISTORICAL";
  handoffStatus:
    | "PENDING_FOLLOW_UP"
    | "IN_FOLLOW_UP"
    | "CUSTOMER_RESPONDED"
    | "CLOSED"
    | null;
  canCreateContractPreparation: boolean;
  contractPreparation: ContractPreparationDraftSnapshot | null;
}

export interface ContractPreparationDraftCreateCommandResult {
  outcome: "OK";
  preparationId: string;
  confirmationId: string;
  publicationId: string;
  versionId: string;
  version: number;
  createdAt: Date;
  replayed: boolean;
}

export interface ContractPreparationItemFollowupCommandResult {
  outcome: "OK";
  followupId: string;
  preparationId: string;
  itemId: string;
  status: "PENDING" | "VERIFIED";
  internalNote: string | null;
  createdAt: Date;
  replayed: boolean;
}

export type ContractPreparationReviewDecision =
  | "APPROVED"
  | "RETURNED";

export type ContractPreparationReviewContextState =
  | "CURRENT"
  | "HISTORICAL"
  | "CLOSED";

export type ContractPreparationReviewChecklistState =
  | "MATCHED"
  | "CHANGED";

export interface ContractPreparationReviewQuoteSnapshot {
  confirmationId: string;
  publicationId: string;
  versionId: string;
  quotationVersion: number;
  scope: string;
  currency: string;
  subtotalAmountMinor: number;
  taxAmountMinor: number;
  totalAmountMinor: number;
  customerFacingNote: string | null;
  selectedConfiguration: QuoteSelectedConfiguration | null;
  lines: QuoteVersionLine[];
}

export interface ContractPreparationReviewChecklistItem {
  itemId: string;
  label: string;
  sortOrder: number;
  latestFollowupId: string;
  status: "PENDING" | "VERIFIED";
  internalNote: string | null;
  updatedAt: Date;
  updatedByName: string;
}

export interface ContractPreparationReviewSubmission {
  submissionId: string;
  projectId: string;
  projectName: string;
  handoffId: string;
  preparationId: string;
  confirmationId: string;
  publicationId: string;
  versionId: string;
  requirementId: string;
  selectionRunId: string;
  submittedById: string;
  submittedByName: string;
  quotationVersion: number;
  quoteSnapshot: ContractPreparationReviewQuoteSnapshot;
  checklistSnapshot: ContractPreparationReviewChecklistItem[];
  createdAt: Date;
  confirmedAt: Date | null;
  decision: ContractPreparationReviewDecision | null;
  decisionReason: string | null;
  decidedAt: Date | null;
  reviewerUserId: string | null;
  reviewerName: string | null;
  contextState: ContractPreparationReviewContextState;
  checklistState: ContractPreparationReviewChecklistState;
  selfReview: boolean;
}

export interface ContractPreparationReviewSubmitCommandResult {
  outcome: "OK";
  submissionId: string;
  preparationId: string;
  publicationId: string;
  versionId: string;
  quotationVersion: number;
  createdAt: Date;
  replayed: boolean;
}

export interface ContractPreparationReviewDecisionCommandResult {
  outcome: "OK";
  decisionId: string;
  submissionId: string;
  preparationId: string;
  decision: ContractPreparationReviewDecision;
  reason: string | null;
  createdAt: Date;
  replayed: boolean;
}

export type ContractPreparationReviewState =
  | "NONE"
  | "PENDING"
  | "RETURNED"
  | "APPROVED"
  | "STALE"
  | "CLOSED"
  | "HISTORICAL";

export interface ContractPreparationReviewSummary {
  state: ContractPreparationReviewState;
  latestSubmission: ContractPreparationReviewSubmission | null;
  canSubmitReview: boolean;
  blockedReason: string | null;
}

export function summarizeContractPreparationReview(input: {
  preparation: ContractPreparationDraftSnapshot;
  contextState: SalesQuoteConfirmationRecord["contextState"];
  handoffStatus: SalesQuoteConfirmationRecord["handoffStatus"];
}): ContractPreparationReviewSummary {
  const submissions = [...input.preparation.reviewSubmissions].sort(
    (left, right) =>
      right.createdAt.getTime() - left.createdAt.getTime() ||
      right.submissionId.localeCompare(left.submissionId),
  );
  const latest = submissions[0] ?? null;
  if (input.handoffStatus === "CLOSED") {
    return {
      state: "CLOSED",
      latestSubmission: latest,
      canSubmitReview: false,
      blockedReason: "交接已关闭，合同准备复核记录保持只读。",
    };
  }
  if (
    input.contextState !== "CURRENT" ||
    (latest !== null && latest.contextState !== "CURRENT")
  ) {
    return {
      state: "HISTORICAL",
      latestSubmission: latest,
      canSubmitReview: false,
      blockedReason: "报价或确认上下文已变化，合同准备复核记录保持只读。",
    };
  }
  const checklistReady =
    input.preparation.pendingMaterials.length > 0 &&
    input.preparation.pendingCount === 0;
  const checklistBlockedReason =
    input.preparation.pendingMaterials.length === 0
      ? "当前没有可提交的核对项。"
      : "请先完成全部清单项核对，再提交内部复核。";
  if (!latest) {
    return {
      state: "NONE",
      latestSubmission: null,
      canSubmitReview: checklistReady,
      blockedReason: checklistReady ? null : checklistBlockedReason,
    };
  }
  if (latest.decision === "RETURNED") {
    return {
      state: "RETURNED",
      latestSubmission: latest,
      canSubmitReview: checklistReady,
      blockedReason: checklistReady ? null : checklistBlockedReason,
    };
  }
  if (latest.decision === "APPROVED") {
    if (latest.checklistState === "MATCHED") {
      return {
        state: "APPROVED",
        latestSubmission: latest,
        canSubmitReview: false,
        blockedReason: "当前清单已通过内部复核，无需重复提交。",
      };
    }
    return {
      state: "STALE",
      latestSubmission: latest,
      canSubmitReview: checklistReady,
      blockedReason: checklistReady ? null : checklistBlockedReason,
    };
  }
  if (latest.checklistState === "MATCHED") {
    return {
      state: "PENDING",
      latestSubmission: latest,
      canSubmitReview: false,
      blockedReason: "已提交内部复核，等待复核员处理。",
    };
  }
  return {
    state: "STALE",
    latestSubmission: latest,
    canSubmitReview: checklistReady,
    blockedReason: checklistReady ? null : checklistBlockedReason,
  };
}

export type SurveyAppointmentStatus =
  | "PROPOSED"
  | "CONFIRMED"
  | "RESCHEDULE_REQUESTED"
  | "EXPIRED";

export interface SurveyAppointmentRecord {
  id: string;
  proposedAt: Date;
  createdAt: Date;
  status: SurveyAppointmentStatus;
  responseAction: SurveyAppointmentAction | null;
  note: string | null;
  respondedAt: Date | null;
}

export interface SurveyAppointmentProposalResult {
  outcome: "OK";
  appointmentId: string;
  proposedAt: Date;
  createdAt: Date;
  replayed: boolean;
}

export interface SurveyAppointmentResponseResult {
  outcome: "OK";
  responseId: string;
  appointmentId: string;
  action: SurveyAppointmentAction;
  respondedAt: Date;
  replayed: boolean;
}

export interface SurveyAttendanceRecord {
  id: string;
  appointmentId: string;
  arrivedAt: Date;
  pendingMaterials: string;
  nextStep: string;
  requirementId: string;
  selectionRunId: string;
  recordedAt: Date;
}

export interface SurveyAttendanceCommandResult {
  outcome: "OK";
  attendanceId: string;
  appointmentId: string;
  arrivedAt: Date;
  recordedAt: Date;
  replayed: boolean;
}

export type SurveyAttendanceReadState =
  | { state: "AVAILABLE"; record: SurveyAttendanceRecord | null }
  | { state: "UNAVAILABLE" };

export type SurveyChecklistStatus = "PENDING" | "RECEIVED";

export interface SurveyChecklistItemRecord {
  id: string;
  label: string;
  status: SurveyChecklistStatus;
  createdAt: Date;
  receivedAt: Date | null;
  requirementId: string;
  selectionRunId: string;
}

export type SurveyChecklistReadState =
  | { state: "AVAILABLE"; items: SurveyChecklistItemRecord[] }
  | { state: "UNAVAILABLE" };

export interface SurveyChecklistAddResult {
  outcome: "OK";
  itemId: string;
  attendanceId: string;
  status: SurveyChecklistStatus;
  createdAt: Date;
  replayed: boolean;
}

export interface SurveyChecklistReceiveResult {
  outcome: "OK";
  itemId: string;
  attendanceId: string;
  status: "RECEIVED";
  receivedAt: Date;
  replayed: boolean;
}

export type SurveyDocumentReviewStatus =
  | "PENDING_REVIEW"
  | "RETURNED"
  | "COMPLETE";

export interface SurveyDocumentChecklistSnapshotItem {
  itemId: string;
  label: string;
  status: "RECEIVED";
  createdAt: Date;
  receivedAt: Date;
}

export interface SurveyDocumentReviewRecord {
  decision: SurveyDocumentReviewDecision;
  publicRequirement: string | null;
  reviewedAt: Date;
}

export interface SurveyDocumentSubmissionRecord {
  submissionId: string;
  version: number;
  status: SurveyDocumentReviewStatus;
  checklistSnapshot: SurveyDocumentChecklistSnapshotItem[];
  snapshotDigest: string;
  submittedAt: Date;
  review: SurveyDocumentReviewRecord | null;
}

export type SurveyDocumentReviewReadState =
  | {
      state: "AVAILABLE";
      submissions: SurveyDocumentSubmissionRecord[];
    }
  | { state: "UNAVAILABLE"; submissions: [] };

export interface SurveyDocumentSubmitResult {
  outcome: "OK";
  submissionId: string;
  version: number;
  status: "PENDING_REVIEW";
  submittedAt: Date;
  replayed: boolean;
}

export interface SurveyDocumentReviewCommandResult {
  outcome: "OK";
  submissionId: string;
  status: "RETURNED" | "COMPLETE";
  decision: SurveyDocumentReviewDecision;
  publicRequirement: string | null;
  reviewedAt: Date;
  replayed: boolean;
}

export type CustomerSurveyDocumentReviewStatus =
  | "NOT_SUBMITTED"
  | "PENDING_REVIEW"
  | "SUPPLEMENT_REQUIRED"
  | "COMPLETE";

export interface CustomerSurveyDocumentReview {
  status: CustomerSurveyDocumentReviewStatus;
  version: number | null;
  submittedAt: Date | null;
  reviewedAt: Date | null;
  publicRequirement: string | null;
  checklistItemCount: number;
}

export type CustomerSurveyDocumentReviewReadState =
  | { state: "AVAILABLE"; progress: CustomerSurveyDocumentReview }
  | { state: "UNAVAILABLE"; progress: null };

export interface PendingSurveyDocumentReview {
  submissionId: string;
  projectId: string;
  projectName: string;
  handoffId: string;
  attendanceId: string;
  version: number;
  status: "PENDING_REVIEW";
  requirementVersion: number;
  selectionRunId: string;
  salesName: string;
  arrivedAt: Date;
  pendingMaterials: string;
  nextStep: string;
  checklistSnapshot: SurveyDocumentChecklistSnapshotItem[];
  snapshotDigest: string;
  submittedAt: Date;
}

export interface QuoteSelectedConfiguration {
  productId: string;
  specificationVersion: number;
  brand: string;
  modelCode: string;
  configurationCode: string | null;
}

export interface QuoteVersionLine {
  category: "EQUIPMENT" | "INSTALLATION" | "CIVIL_SHAFT" | "TAX";
  description: string;
  amountMinor: number;
  sortOrder: number;
}

export interface QuoteRevisionVersionSnapshot {
  id: string;
  version: number;
  scope: string;
  totalAmountMinor: number;
  selectedConfiguration: QuoteSelectedConfiguration | null;
  lines: QuoteVersionLine[];
}

export interface CustomerQuoteRevisionSourceVersion {
  version: number;
  scope: string;
  totalAmountMinor: number;
  selectedConfiguration: QuoteSelectedConfiguration | null;
  lines: QuoteVersionLine[];
}

export interface CustomerPublishedQuote {
  boundRequirement?: QuoteBoundBudget | null;
  projectId: string;
  publicationId: string;
  version: number;
  scope: string;
  customerFacingNote: string | null;
  currency: string;
  subtotalAmountMinor: number;
  taxAmountMinor: number;
  totalAmountMinor: number;
  dataClassification: string;
  validUntil: Date;
  publishedAt: Date;
  response: CustomerQuoteResponse | null;
  confirmation?: CustomerQuoteConfirmation | null;
  selectedConfiguration: QuoteSelectedConfiguration | null;
  revisionSourceVersion: CustomerQuoteRevisionSourceVersion | null;
  lines: Array<{
    category: "EQUIPMENT" | "INSTALLATION" | "CIVIL_SHAFT" | "TAX";
    description: string;
    amountMinor: number;
    sortOrder: number;
  }>;
}

export interface PendingQuoteReview {
  draftId: string;
  versionId: string;
  version: number;
  projectId: string;
  projectName: string;
  handoffId: string;
  requirementId: string;
  requirementVersion: number;
  selectionRunId: string;
  salesUserId: string;
  salesName: string;
  scope: string;
  customerFacingNote: string | null;
  subtotalAmountMinor: number;
  taxAmountMinor: number;
  totalAmountMinor: number;
  selectedConfiguration: QuoteSelectedConfiguration | null;
  revision: QuoteRevisionRecord | null;
  revisionSourceVersion: QuoteRevisionVersionSnapshot | null;
  submittedAt: Date;
  lines: Array<{
    category: "EQUIPMENT" | "INSTALLATION" | "CIVIL_SHAFT" | "TAX";
    description: string;
    amountMinor: number;
    sortOrder: number;
  }>;
}

export interface QuoteDraftView {
  id: string;
  projectId: string;
  projectName: string;
  handoffId: string;
  requirementId: string;
  requirementVersion: number;
  selectionRunId: string;
  selectionStatus: string;
  summary: string | null;
  currentVersion: {
    id: string;
    version: number;
    status:
      | "DRAFT"
      | "INTERNAL_REVIEW_PENDING"
      | "INTERNAL_REVIEW_REJECTED"
      | "INTERNAL_REVIEW_APPROVED"
      | "SUPERSEDED";
    scope: string;
    customerFacingNote: string | null;
    currency: string;
    subtotalAmountMinor: number;
    taxAmountMinor: number;
    totalAmountMinor: number;
    createdAt: Date;
    submittedAt: Date | null;
    selectedConfiguration: QuoteSelectedConfiguration | null;
    review: QuoteReviewRecord | null;
    publication: QuotePublicationRecord | null;
    revision: QuoteRevisionRecord | null;
    revisionSourceVersion: QuoteRevisionVersionSnapshot | null;
    lines: Array<{
      category: "EQUIPMENT" | "INSTALLATION" | "CIVIL_SHAFT" | "TAX";
      description: string;
      amountMinor: number;
      sortOrder: number;
    }>;
  } | null;
  versions: Array<{
    id: string;
    version: number;
    status:
      | "DRAFT"
      | "INTERNAL_REVIEW_PENDING"
      | "INTERNAL_REVIEW_REJECTED"
      | "INTERNAL_REVIEW_APPROVED"
      | "SUPERSEDED";
    customerFacingNote: string | null;
    totalAmountMinor: number;
    createdAt: Date;
    submittedAt: Date | null;
    selectedConfiguration: QuoteSelectedConfiguration | null;
    review: QuoteReviewRecord | null;
    publication: QuotePublicationRecord | null;
    revision: QuoteRevisionRecord | null;
  }>;
}

type QuoteVersionStatus =
  | "DRAFT"
  | "INTERNAL_REVIEW_PENDING"
  | "INTERNAL_REVIEW_REJECTED"
  | "INTERNAL_REVIEW_APPROVED"
  | "SUPERSEDED";

export type CustomerSalesHandoffProgressState =
  | "NONE"
  | "WAITING_ASSIGNMENT"
  | "WAITING_FOLLOW_UP"
  | "IN_FOLLOW_UP"
  | "CUSTOMER_RESPONDED"
  | "CLOSED";

export interface CustomerSalesHandoffProgress {
  projectId: string;
  handoffId: string | null;
  progressState: CustomerSalesHandoffProgressState;
  status:
    | "PENDING_FOLLOW_UP"
    | "IN_FOLLOW_UP"
    | "CUSTOMER_RESPONDED"
    | "CLOSED"
    | null;
  summary: string | null;
  updatedAt: Date | null;
}

export interface SalesHandoffCommandReadRecord {
  id: string;
  projectId: string;
  projectName: string;
  boundRequirementId: string | null;
  boundSelectionRunId: string | null;
  assignedToId: string | null;
  assignmentVersion: string | null;
  status:
    | "PENDING_FOLLOW_UP"
    | "IN_FOLLOW_UP"
    | "CUSTOMER_RESPONDED"
    | "CLOSED";
  summary: string | null;
  budgetConcern: string | null;
  createdAt: Date;
  updatedAt: Date;
  currentSelectionStatus: string | null;
  notes: Array<{
    id: string;
    contactStatus: string;
    note: string;
    statusAfter: string | null;
    createdAt: Date;
  }>;
  contextState: string;
  currentRequirementId: string | null;
  currentSelectionRunId: string | null;
}

interface SalesHandoffCreateCommandRow {
  outcome: string;
  handoffId: string | null;
  contextState: string | null;
  snapshotState: string | null;
  itemCount: number | null;
  replayed: boolean;
}

interface SalesHandoffReviewPreviewCommandRow {
  outcome: string;
  payload: unknown;
}

interface SalesHandoffReviewLockCommandRow {
  outcome: string;
}

interface SalesHandoffReviewSummaryCommandRow {
  outcome: string;
  payload: unknown;
}

interface ProjectCreateCommandRow {
  outcome: string;
  projectId: string | null;
  projectCode: string | null;
  customerId: string | null;
  replayed: boolean;
}

interface SalesFollowUpCommandRow {
  outcome: string;
  noteId: string | null;
  statusAfter: string | null;
  handledAt: Date | null;
  replayed: boolean;
}

interface SalesAssignmentCommandRow {
  outcome: string;
  handoffId: string | null;
  assignedUserId: string | null;
  replayed: boolean;
}

interface SalesHandoffReassignCommandRow {
  outcome: string;
  projectId: string | null;
  handoffId: string | null;
  previousAssigneeId: string | null;
  assignedUserId: string | null;
  assignmentVersion: string | null;
  reason: string | null;
  createdAt: Date | null;
  replayed: boolean;
}

interface SalesQualificationCommandRow {
  outcome: string;
  salesUserId: string | null;
  replayed: boolean;
}

interface SurveyorQualificationCommandRow {
  outcome: string;
  surveyorUserId: string | null;
  replayed: boolean;
}

interface ProjectReviewerAssignmentCommandRow {
  outcome: string;
  assignmentId: string | null;
  projectId: string | null;
  reviewerRole: string | null;
  userId: string | null;
  replayed: boolean;
}

interface ProjectReviewerRevocationCommandRow
  extends ProjectReviewerAssignmentCommandRow {
  revoked: boolean;
}

interface QuoteDraftSaveCommandRow {
  outcome: string;
  draftId: string | null;
  versionId: string | null;
  version: number | null;
  status: string | null;
  replayed: boolean;
}

interface QuoteDraftSubmitCommandRow {
  outcome: string;
  draftId: string | null;
  versionId: string | null;
  version: number | null;
  status: string | null;
  replayed: boolean;
}

interface QuoteReviewCommandRow {
  outcome: string;
  draftId: string | null;
  versionId: string | null;
  version: number | null;
  status: string | null;
  decision: string | null;
  reason: string | null;
  replayed: boolean;
}

interface QuotePublishCommandRow {
  outcome: string;
  publicationId: string | null;
  versionId: string | null;
  version: number | null;
  validUntil: Date | null;
  replayed: boolean;
}

interface QuoteRevisionCreateCommandRow {
  outcome: string;
  revisionId: string | null;
  draftId: string | null;
  versionId: string | null;
  version: number | null;
  status: string | null;
  replayed: boolean;
}

interface QuoteResponseCommandRow {
  outcome: string;
  responseId: string | null;
  publicationId: string | null;
  version: number | null;
  responseType: string | null;
  adjustmentNote: string | null;
  createdAt: Date | null;
  replayed: boolean;
}

interface QuoteConfirmationCommandRow {
  outcome: string;
  confirmationId: string | null;
  publicationId: string | null;
  versionId: string | null;
  version: number | null;
  createdAt: Date | null;
  replayed: boolean;
}

interface ContractPreparationDraftCreateCommandRow {
  outcome: string;
  preparationId: string | null;
  confirmationId: string | null;
  publicationId: string | null;
  versionId: string | null;
  version: number | null;
  createdAt: Date | null;
  replayed: boolean;
}

interface ContractPreparationItemFollowupCommandRow {
  outcome: string;
  followupId: string | null;
  preparationId: string | null;
  itemId: string | null;
  status: string | null;
  internalNote: string | null;
  createdAt: Date | null;
  replayed: boolean;
}

interface ContractPreparationReviewSubmitCommandRow {
  outcome: string;
  submissionId: string | null;
  preparationId: string | null;
  publicationId: string | null;
  versionId: string | null;
  quotationVersion: number | null;
  createdAt: Date | null;
  replayed: boolean;
}

interface ContractPreparationReviewDecisionCommandRow {
  outcome: string;
  decisionId: string | null;
  submissionId: string | null;
  preparationId: string | null;
  decision: string | null;
  reason: string | null;
  createdAt: Date | null;
  replayed: boolean;
}

interface SurveyAppointmentProposalRow {
  outcome: string;
  appointmentId: string | null;
  proposedAt: Date | null;
  createdAt: Date | null;
  replayed: boolean;
}

interface SurveyAppointmentResponseRow {
  outcome: string;
  responseId: string | null;
  appointmentId: string | null;
  action: string | null;
  respondedAt: Date | null;
  replayed: boolean;
}

interface SalesReadCommandRow {
  outcome: string;
  payload: unknown;
}

interface SurveyAttendanceCommandRow {
  outcome: string;
  attendanceId: string | null;
  appointmentId: string | null;
  arrivedAt: Date | null;
  recordedAt: Date | null;
  replayed: boolean;
}

interface SurveyChecklistAddRow {
  outcome: string;
  itemId: string | null;
  attendanceId: string | null;
  status: string | null;
  createdAt: Date | null;
  replayed: boolean;
}

interface SurveyChecklistReceiveRow {
  outcome: string;
  itemId: string | null;
  attendanceId: string | null;
  status: string | null;
  receivedAt: Date | null;
  replayed: boolean;
}

interface SurveyDocumentSubmitRow {
  outcome: string;
  submissionId: string | null;
  version: number | null;
  status: string | null;
  submittedAt: Date | null;
  replayed: boolean;
}

interface SurveyDocumentReviewDecisionRow {
  outcome: string;
  submissionId: string | null;
  status: string | null;
  decision: string | null;
  publicRequirement: string | null;
  reviewedAt: Date | null;
  replayed: boolean;
}

function signingError(message: string): AppError {
  return new AppError("SALES_COMMAND_SIGNING_UNAVAILABLE", message, 503);
}

function isMissingNamedSalesCommand(
  error: unknown,
  commandNames: readonly string[],
  appErrorCode: string,
): boolean {
  if (
    error instanceof AppError &&
    error.code === appErrorCode
  ) {
    return true;
  }
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2010"
  ) {
    return false;
  }
  const meta = error.meta;
  if (!meta || typeof meta !== "object") {
    return false;
  }
  const databaseCode = "code" in meta ? meta.code : null;
  const databaseMessage = "message" in meta ? meta.message : null;
  if (
    String(databaseCode) !== "42883" ||
    typeof databaseMessage !== "string"
  ) {
    return false;
  }
  return commandNames.some((commandName) =>
    databaseMessage.includes(
      `function sales_command.${commandName}(`,
    ),
  );
}

export function isQuotePublicationCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    QUOTE_PUBLICATION_COMMAND_NAMES,
    "QUOTE_PUBLICATION_COMMAND_UNAVAILABLE",
  );
}

export function isQuoteRevisionCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    QUOTE_REVISION_COMMAND_NAMES,
    "QUOTE_REVISION_COMMAND_UNAVAILABLE",
  );
}

export function isCustomerQuotePendingListCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    CUSTOMER_QUOTE_PENDING_LIST_COMMAND_NAMES,
    "CUSTOMER_QUOTE_PENDING_LIST_COMMAND_UNAVAILABLE",
  );
}

export function isQuoteResponseCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    QUOTE_RESPONSE_COMMAND_NAMES,
    "QUOTE_RESPONSE_COMMAND_UNAVAILABLE",
  );
}

export function isQuoteConfirmationCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    QUOTE_CONFIRMATION_COMMAND_NAMES,
    "QUOTE_CONFIRMATION_COMMAND_UNAVAILABLE",
  );
}

export function isContractPreparationCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    CONTRACT_PREPARATION_COMMAND_NAMES,
    "CONTRACT_PREPARATION_COMMAND_UNAVAILABLE",
  );
}

export function isContractPreparationItemCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    CONTRACT_PREPARATION_ITEM_COMMAND_NAMES,
    "CONTRACT_PREPARATION_ITEM_COMMAND_UNAVAILABLE",
  );
}

export function isContractPreparationReviewCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    CONTRACT_PREPARATION_REVIEW_COMMAND_NAMES,
    "CONTRACT_PREPARATION_REVIEW_COMMAND_UNAVAILABLE",
  );
}

export function isSalesHandoffReassignCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    SALES_HANDOFF_REASSIGN_COMMAND_NAMES,
    "SALES_HANDOFF_REASSIGN_COMMAND_UNAVAILABLE",
  );
}

export function isSalesQuoteResponseFollowUpCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    SALES_QUOTE_RESPONSE_FOLLOW_UP_COMMAND_NAMES,
    "SALES_QUOTE_RESPONSE_FOLLOW_UP_UNAVAILABLE",
  );
}

export function isSurveyAppointmentCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    SURVEY_APPOINTMENT_COMMAND_NAMES,
    "SURVEY_APPOINTMENT_COMMAND_UNAVAILABLE",
  );
}

export function isSurveyAttendanceCommandUnavailable(error: unknown): boolean {
  return isMissingNamedSalesCommand(
    error,
    SURVEY_ATTENDANCE_COMMAND_NAMES,
    "SURVEY_ATTENDANCE_COMMAND_UNAVAILABLE",
  );
}

export function isSurveyChecklistCommandUnavailable(error: unknown): boolean {
  return isMissingNamedSalesCommand(
    error,
    SURVEY_CHECKLIST_COMMAND_NAMES,
    "SURVEY_CHECKLIST_COMMAND_UNAVAILABLE",
  );
}

export function isSurveyDocumentReviewCommandUnavailable(
  error: unknown,
): boolean {
  return isMissingNamedSalesCommand(
    error,
    SURVEY_DOCUMENT_REVIEW_COMMAND_NAMES,
    "SURVEY_DOCUMENT_REVIEW_COMMAND_UNAVAILABLE",
  );
}

function quotePublicationCommandUnavailable(): never {
  throw new AppError(
    "QUOTE_PUBLICATION_COMMAND_UNAVAILABLE",
    "报价发布命令尚未就绪。其他项目数据仍可查看，请稍后重试报价功能。",
    503,
  );
}

function quoteRevisionCommandUnavailable(): never {
  throw new AppError(
    "QUOTE_REVISION_COMMAND_UNAVAILABLE",
    "报价修订命令尚未就绪，当前请求已安全拒绝。",
    503,
  );
}

function customerQuotePendingListCommandUnavailable(): never {
  throw new AppError(
    "CUSTOMER_QUOTE_PENDING_LIST_COMMAND_UNAVAILABLE",
    "项目列表报价提示命令尚未就绪，项目列表仍可正常查看。",
    503,
  );
}

function quoteResponseCommandUnavailable(): never {
  throw new AppError(
    "QUOTE_RESPONSE_COMMAND_UNAVAILABLE",
    "客户报价回应命令尚未就绪，当前请求已安全拒绝。",
    503,
  );
}

function quoteConfirmationCommandUnavailable(): never {
  throw new AppError(
    "QUOTE_CONFIRMATION_COMMAND_UNAVAILABLE",
    "客户报价确认命令尚未就绪，当前请求已安全拒绝。",
    503,
  );
}

function contractPreparationCommandUnavailable(): never {
  throw new AppError(
    "CONTRACT_PREPARATION_COMMAND_UNAVAILABLE",
    "合同准备草稿命令尚未就绪，当前请求已安全拒绝。",
    503,
  );
}

function contractPreparationItemCommandUnavailable(): never {
  throw new AppError(
    "CONTRACT_PREPARATION_ITEM_COMMAND_UNAVAILABLE",
    "合同准备清单跟进命令尚未就绪，当前请求已安全拒绝。",
    503,
  );
}

function contractPreparationReviewCommandUnavailable(): never {
  throw new AppError(
    "CONTRACT_PREPARATION_REVIEW_COMMAND_UNAVAILABLE",
    "合同准备内部复核命令尚未就绪，当前请求已安全拒绝。",
    503,
  );
}

function salesHandoffReassignCommandUnavailable(): never {
  throw new AppError(
    "SALES_HANDOFF_REASSIGN_COMMAND_UNAVAILABLE",
    "销售负责人改派命令尚未就绪，当前请求已安全拒绝。",
    503,
  );
}

function salesQuoteResponseFollowUpUnavailable(): never {
  throw new AppError(
    "SALES_QUOTE_RESPONSE_FOLLOW_UP_UNAVAILABLE",
    "客户报价回应处理命令尚未就绪，当前请求已安全拒绝。",
    503,
  );
}

function surveyAppointmentCommandUnavailable(): never {
  throw new AppError(
    "SURVEY_APPOINTMENT_COMMAND_UNAVAILABLE",
    "勘察预约命令尚未就绪，其他项目数据仍可查看。",
    503,
  );
}

function surveyAttendanceCommandUnavailable(): never {
  throw new AppError(
    "SURVEY_ATTENDANCE_COMMAND_UNAVAILABLE",
    "到场记录命令尚未就绪，其他项目数据仍可查看。",
    503,
  );
}

function surveyChecklistCommandUnavailable(): never {
  throw new AppError(
    "SURVEY_CHECKLIST_COMMAND_UNAVAILABLE",
    "到场待补资料命令尚未就绪，其他项目数据仍可查看。",
    503,
  );
}

function surveyDocumentReviewCommandUnavailable(): never {
  throw new AppError(
    "SURVEY_DOCUMENT_REVIEW_COMMAND_UNAVAILABLE",
    "勘察资料送审命令尚未就绪，其他项目数据仍可查看。",
    503,
  );
}

function assertIdentifier(value: string, label: string): void {
  if (!IDENTIFIER_PATTERN.test(value)) {
    throw new AppError(
      "SALES_COMMAND_IDENTITY_INVALID",
      `${label} 不符合销售命令协议。`,
      400,
    );
  }
}

function assertRequestId(value: string): void {
  if (!REQUEST_PATTERN.test(value)) {
    throw new AppError(
      "SALES_COMMAND_REQUEST_ID_INVALID",
      "请求编号不符合销售命令协议。",
      400,
    );
  }
}

function compareCanonicalJsonKeys(left: string, right: string): number {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length - rightBytes.length ||
    Buffer.compare(leftBytes, rightBytes);
}

function assertWellFormedUnicode(value: string): void {
  if (value.includes("\u0000")) {
    throw new AppError(
      "SALES_COMMAND_PAYLOAD_INVALID",
      "销售命令载荷包含 PostgreSQL JSONB 无法表示的 NUL 字符。",
      400,
    );
  }
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (index + 1 >= value.length || next < 0xdc00 || next > 0xdfff) {
        throw new AppError(
          "SALES_COMMAND_PAYLOAD_INVALID",
          "销售命令载荷包含无效 Unicode 字符串。",
          400,
        );
      }
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      throw new AppError(
        "SALES_COMMAND_PAYLOAD_INVALID",
        "销售命令载荷包含无效 Unicode 字符串。",
        400,
      );
    }
  }
}

function canonicalJsonNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new AppError(
      "SALES_COMMAND_PAYLOAD_INVALID",
      "销售命令载荷包含非有限数字。",
      400,
    );
  }
  const encoded = Object.is(value, -0) ? "0" : JSON.stringify(value);
  if (/[eE]/.test(encoded)) {
    throw new AppError(
      "SALES_COMMAND_PAYLOAD_INVALID",
      "销售命令载荷中的数字超出规范范围。",
      400,
    );
  }
  return encoded;
}

function canonicalJsonValue(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    assertWellFormedUnicode(value);
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return canonicalJsonNumber(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonValue).join(",")}]`;
  }
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new AppError(
        "SALES_COMMAND_PAYLOAD_INVALID",
        "销售命令载荷只支持普通 JSON 对象。",
        400,
      );
    }
    const object = value as Record<string, unknown>;
    if (Object.getOwnPropertySymbols(object).length > 0) {
      throw new AppError(
        "SALES_COMMAND_PAYLOAD_INVALID",
        "销售命令载荷不支持 Symbol 键。",
        400,
      );
    }
    const keys = Object.keys(object);
    for (const key of keys) {
      assertWellFormedUnicode(key);
    }
    keys.sort(compareCanonicalJsonKeys);
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJsonValue(object[key])}`)
      .join(",")}}`;
  }
  throw new AppError(
    "SALES_COMMAND_PAYLOAD_INVALID",
    "销售命令载荷包含不支持的值。",
    400,
  );
}

export function canonicalFieldV2(value: string | null): string {
  if (value === null) {
    return "-";
  }
  assertWellFormedUnicode(value);
  return `${Buffer.byteLength(value, "utf8")}:${value}`;
}

export function canonicalJsonV3(value: unknown): string {
  if (value === undefined) {
    return "-";
  }
  const text = canonicalJsonValue(value);
  return `j:${Buffer.byteLength(text, "utf8")}:${text}`;
}

export function buildSalesHandoffCreatePayload(input: {
  projectId: string;
  summary: string;
  budgetConcern: string | null;
  reviewShareMode: SalesHandoffReviewShareMode;
  baselineExtractionId: string | null;
  comparisonExtractionId: string | null;
  reviewSnapshotDigest: string | null;
}): string {
  return [
    canonicalFieldV2("SALES_HANDOFF_CREATE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2("PROJECT"),
    canonicalFieldV2(input.summary),
    canonicalFieldV2(input.budgetConcern),
    canonicalFieldV2(input.reviewShareMode),
    canonicalFieldV2(input.baselineExtractionId),
    canonicalFieldV2(input.comparisonExtractionId),
    canonicalFieldV2(input.reviewSnapshotDigest),
  ].join("|");
}

export function buildSalesHandoffReviewPreviewPayload(input: {
  projectId: string;
  baselineExtractionId: string;
  comparisonExtractionId: string;
}): string {
  return [
    canonicalFieldV2("SALES_HANDOFF_REVIEW_PREVIEW"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2("REVIEW_PREVIEW"),
    canonicalFieldV2(input.baselineExtractionId),
    canonicalFieldV2(input.comparisonExtractionId),
  ].join("|");
}

export function buildSalesHandoffReviewLockPayload(input: {
  projectId: string;
  baselineExtractionId: string;
  comparisonExtractionId: string;
  fieldKey: string;
}): string {
  return [
    canonicalFieldV2("SALES_HANDOFF_REVIEW_LOCK"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2("REVIEW_LOCK"),
    canonicalFieldV2(input.baselineExtractionId),
    canonicalFieldV2(input.comparisonExtractionId),
    canonicalFieldV2(input.fieldKey),
  ].join("|");
}

export function buildSalesHandoffReviewSummaryPayload(input: {
  projectId: string;
  handoffId: string;
}): string {
  return [
    canonicalFieldV2("SALES_HANDOFF_REVIEW_SUMMARY"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
  ].join("|");
}

export function buildProjectCreatePayload(input: {
  name: string;
  address: string;
  installationScenario: string;
}): string {
  return [
    canonicalFieldV2("PROJECT_CREATE"),
    canonicalFieldV2("PROJECT_CREATE"),
    canonicalFieldV2(input.name),
    canonicalFieldV2(input.address),
    canonicalFieldV2(input.installationScenario),
  ].join("|");
}

export function buildSalesFollowUpPayload(input: {
  projectId: string;
  handoffId: string;
  data: SalesFollowUpInput;
}): string {
  return [
    canonicalFieldV2("SALES_FOLLOW_UP_NOTE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.data.status),
    canonicalFieldV2(input.data.contactStatus),
    canonicalFieldV2(input.data.note),
  ].join("|");
}

export function buildSalesQuoteResponseFollowUpPayload(input: {
  projectId: string;
  handoffId: string;
  data: SalesFollowUpInput & {
    quoteResponseId: string;
    quotePublicationId: string;
  };
}): string {
  return [
    canonicalFieldV2("SALES_QUOTE_RESPONSE_FOLLOW_UP"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.data.quoteResponseId),
    canonicalFieldV2(input.data.quotePublicationId),
    canonicalFieldV2(input.data.status),
    canonicalFieldV2(input.data.contactStatus),
    canonicalFieldV2(input.data.note),
  ].join("|");
}

export function buildSalesAssignmentPayload(input: {
  projectId: string;
  handoffId: string;
  salesUserId: string;
}): string {
  return [
    canonicalFieldV2("SALES_ASSIGN"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.salesUserId),
  ].join("|");
}

export function buildSalesHandoffReassignPayload(
  input: SalesHandoffReassignInput,
): string {
  return [
    canonicalFieldV2("SALES_HANDOFF_REASSIGN"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2("expectedAssigneeId"),
    canonicalFieldV2(input.expectedAssigneeId),
    canonicalFieldV2("expectedAssignmentVersion"),
    canonicalFieldV2(input.expectedAssignmentVersion),
    canonicalFieldV2("newAssigneeId"),
    canonicalFieldV2(input.salesUserId),
    canonicalFieldV2("reason"),
    canonicalFieldV2(input.reason.trim()),
  ].join("|");
}

export function buildSalesQualificationPayload(input: {
  salesUserId: string;
}): string {
  return [
    canonicalFieldV2("SALES_QUALIFY"),
    canonicalFieldV2(input.salesUserId),
  ].join("|");
}

export function buildSurveyorQualificationPayload(input: {
  surveyorUserId: string;
}): string {
  return [
    canonicalFieldV2("SURVEYOR_QUALIFY"),
    canonicalFieldV2(input.surveyorUserId),
  ].join("|");
}

export function buildProjectReviewerPayload(input: {
  operation: "PROJECT_REVIEWER_ASSIGN" | "PROJECT_REVIEWER_REVOKE";
  projectId: string;
  reviewerRole: ProjectReviewerRole;
  userId: string;
}): string {
  return [
    canonicalFieldV2(input.operation),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.reviewerRole),
    canonicalFieldV2(input.userId),
  ].join("|");
}

export function buildSalesListPayload(input: {
  search: string;
  offset: number;
  pageSize: number;
}): string {
  return [
    canonicalFieldV2("SALES_LIST"),
    canonicalFieldV2(null),
    canonicalFieldV2("SALES_LIST"),
    canonicalFieldV2(input.search),
    String(input.offset),
    String(input.pageSize),
  ].join("|");
}

export function buildQuoteDraftSavePayload(input: {
  projectId: string;
  handoffId: string;
  scope: string;
  lines: NormalizedQuoteDraftLine[];
  customerFacingNote?: string | null;
  selectedProductId?: string | null;
}): string {
  const fields = [
    canonicalFieldV2("QUOTE_DRAFT_SAVE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.scope),
    canonicalJsonV3(input.lines),
  ];
  const selectedProductId =
    typeof input.selectedProductId === "string" &&
    input.selectedProductId.length > 0
      ? input.selectedProductId
      : null;
  const customerFacingNote = input.customerFacingNote?.trim();
  if (!customerFacingNote) {
    if (selectedProductId) {
      fields.push(canonicalFieldV2(selectedProductId));
    }
    return fields.join("|");
  }
  if (selectedProductId) {
    fields.push(
      canonicalFieldV2("selectedProductId"),
      canonicalFieldV2(selectedProductId),
    );
  }
  fields.push(
    canonicalFieldV2("customerFacingNote"),
    canonicalFieldV2(customerFacingNote),
  );
  return fields.join("|");
}

export function buildQuoteDraftSubmitPayload(input: {
  projectId: string;
  handoffId: string;
  versionId: string;
}): string {
  return [
    canonicalFieldV2("QUOTE_DRAFT_SUBMIT"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.versionId),
  ].join("|");
}

export function buildQuoteReviewPayload(input: {
  projectId: string;
  versionId: string;
  decision: "APPROVED" | "REJECTED";
  reason: string | null;
}): string {
  return [
    canonicalFieldV2("QUOTE_REVIEW"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.versionId),
    canonicalFieldV2(input.decision),
    canonicalFieldV2(input.reason),
  ].join("|");
}

export function buildQuotePublishPayload(input: {
  projectId: string;
  handoffId: string;
  versionId: string;
  validUntil: string;
}): string {
  return [
    canonicalFieldV2("QUOTE_PUBLISH"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.versionId),
    canonicalFieldV2(input.validUntil),
  ].join("|");
}

export function buildQuoteResponsePayload(input: {
  projectId: string;
  publicationId: string;
  responseType: QuoteResponseType;
  adjustmentNote?: string | null;
}): string {
  const fields = [
    canonicalFieldV2("QUOTE_RESPONSE_CREATE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.publicationId),
    canonicalFieldV2(input.responseType),
  ];
  if (
    input.responseType === "ADJUSTMENT_REQUESTED" &&
    typeof input.adjustmentNote === "string" &&
    input.adjustmentNote.trim().length > 0
  ) {
    fields.push(canonicalFieldV2(input.adjustmentNote.trim()));
  }
  return fields.join("|");
}

export function buildQuoteConfirmationPayload(
  input: QuoteConfirmationCreateInput,
): string {
  return [
    canonicalFieldV2("QUOTE_CONFIRMATION_CREATE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.publicationId),
  ].join("|");
}

export function buildSalesQuoteConfirmationListPayload(): string {
  return [
    canonicalFieldV2("SALES_QUOTE_CONFIRMATION_LIST"),
    canonicalFieldV2(null),
    canonicalFieldV2("SALES_QUOTE_CONFIRMATION_LIST"),
  ].join("|");
}

export function buildContractPreparationDraftCreatePayload(
  input: ContractPreparationDraftCreateInput,
): string {
  return [
    canonicalFieldV2("CONTRACT_PREPARATION_CREATE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.quoteConfirmationId),
    canonicalFieldV2(input.quotePublicationId),
  ].join("|");
}

export function buildContractPreparationItemFollowupPayload(
  input: QuoteContractPreparationItemUpdateInput,
): string {
  const fields = [
    canonicalFieldV2("CONTRACT_PREPARATION_ITEM_FOLLOWUP"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.preparationId),
    canonicalFieldV2(input.itemId),
    canonicalFieldV2(input.status),
    canonicalFieldV2("expectedLatestFollowupId"),
    canonicalFieldV2(input.expectedLatestFollowupId),
  ];
  const internalNote = input.internalNote?.trim();
  if (internalNote) {
    fields.push(
      canonicalFieldV2("internalNote"),
      canonicalFieldV2(internalNote),
    );
  }
  return fields.join("|");
}

export function buildContractPreparationReviewSubmitPayload(
  input: ContractPreparationReviewSubmitInput,
): string {
  return [
    canonicalFieldV2("CONTRACT_PREPARATION_REVIEW_SUBMIT"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.preparationId),
  ].join("|");
}

export function buildContractPreparationReviewDecisionPayload(
  input: ContractPreparationReviewDecisionInput,
): string {
  const reason = input.reason?.trim() || null;
  return [
    canonicalFieldV2("CONTRACT_PREPARATION_REVIEW_DECIDE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.submissionId),
    canonicalFieldV2(input.decision),
    canonicalFieldV2(reason),
  ].join("|");
}

export function buildContractPreparationReviewListPayload(): string {
  return [
    canonicalFieldV2("CONTRACT_PREPARATION_REVIEW_LIST"),
    canonicalFieldV2(null),
    canonicalFieldV2("CONTRACT_PREPARATION_REVIEW_LIST"),
  ].join("|");
}

export function buildCustomerQuotePendingListPayload(): string {
  return [
    canonicalFieldV2("CUSTOMER_QUOTE_PENDING_LIST"),
    canonicalFieldV2(null),
    canonicalFieldV2("CUSTOMER_QUOTE_PENDING_LIST"),
  ].join("|");
}

export function buildQuoteRevisionCreatePayload(
  input: QuoteRevisionCreateInput,
): string {
  return [
    canonicalFieldV2("QUOTE_REVISION_CREATE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.quoteResponseId),
    canonicalFieldV2(input.quotePublicationId),
  ].join("|");
}

export function buildSurveyAppointmentProposalPayload(
  input: SurveyAppointmentProposalInput,
): string {
  return [
    canonicalFieldV2("SURVEY_APPOINTMENT_CREATE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.proposedAt),
  ].join("|");
}

export function buildSurveyAppointmentResponsePayload(
  input: SurveyAppointmentResponseInput,
): string {
  return [
    canonicalFieldV2("SURVEY_APPOINTMENT_RESPOND"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.appointmentId),
    canonicalFieldV2(input.action),
    canonicalFieldV2(input.note ?? null),
  ].join("|");
}

export function signSalesActorClaim(input: {
  operation:
    | "PROJECT_CREATE"
    | "SALES_HANDOFF_CREATE"
    | "SALES_HANDOFF_REVIEW_LOCK"
    | "SALES_HANDOFF_REVIEW_PREVIEW"
    | "SALES_HANDOFF_REVIEW_SUMMARY"
    | "SALES_FOLLOW_UP_NOTE"
    | "SALES_ASSIGN"
    | "SALES_HANDOFF_REASSIGN"
    | "SALES_QUALIFY"
    | "SURVEYOR_QUALIFY"
    | "PROJECT_REVIEWER_ASSIGN"
    | "PROJECT_REVIEWER_REVOKE"
    | "CUSTOMER_HANDOFF_PROGRESS"
    | "SALES_LIST"
    | "SALES_GET_CONTEXT"
    | "QUOTE_DRAFT_SAVE"
    | "QUOTE_DRAFT_SUBMIT"
    | "QUOTE_DRAFT_READ"
    | "QUOTE_REVIEW"
    | "QUOTE_REVIEW_LIST"
    | "QUOTE_PUBLISH"
    | "QUOTE_REVISION_CREATE"
    | "CUSTOMER_QUOTE_PENDING_LIST"
    | "CUSTOMER_QUOTE_READ"
    | "QUOTE_RESPONSE_CREATE"
    | "SALES_QUOTE_RESPONSE_LIST"
    | "QUOTE_CONFIRMATION_CREATE"
    | "SALES_QUOTE_CONFIRMATION_LIST"
    | "CONTRACT_PREPARATION_CREATE"
    | "CONTRACT_PREPARATION_ITEM_FOLLOWUP"
    | "CONTRACT_PREPARATION_REVIEW_SUBMIT"
    | "CONTRACT_PREPARATION_REVIEW_DECIDE"
    | "CONTRACT_PREPARATION_REVIEW_LIST"
    | "SURVEY_APPOINTMENT_CREATE"
    | "SURVEY_APPOINTMENT_RESPOND"
    | "SURVEY_APPOINTMENT_LIST"
    | "SURVEY_ATTENDANCE_CREATE"
    | "SURVEY_ATTENDANCE_LIST"
    | "SURVEY_CHECKLIST_ADD"
    | "SURVEY_CHECKLIST_RECEIVE"
    | "SURVEY_CHECKLIST_LIST"
    | "SURVEY_DOCUMENT_REVIEW_SUBMIT"
    | "SURVEY_DOCUMENT_REVIEW_DECIDE"
    | "SURVEY_DOCUMENT_REVIEW_READ"
    | "SURVEY_DOCUMENT_REVIEW_LIST"
    | "CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ"
    | "SURVEY_DISPATCH_ASSIGN"
    | "SURVEY_FIELD_REPORT_SUBMIT"
    | "SURVEY_FIELD_REPORT_REVIEW"
    | "SURVEY_POST_SURVEY_SELECTION_BIND"
    | "SURVEY_FIELD_RECHECK_REQUEST";
  projectId: string | null;
  objectId: string;
  identity: SalesCommandIdentity;
  payloadCanonical: string;
  config: SalesCommandSigningConfig;
}): SignedSalesActorClaim {
  const { identity, config } = input;
  assertIdentifier(identity.actorUserId, "用户身份");
  if (!SESSION_PATTERN.test(identity.authSessionId)) {
    throw new AppError(
      "SALES_COMMAND_SESSION_INVALID",
      "认证会话不符合销售命令协议。",
      401,
    );
  }
  assertRequestId(identity.requestId);
  if (!KEY_PATTERN.test(config.keyId)) {
    throw signingError("销售命令测试密钥编号无效。");
  }
  const secret = Buffer.from(config.secret);
  if (secret.byteLength < 32) {
    throw signingError("销售命令测试密钥长度不足。");
  }
  if (input.projectId !== null) {
    assertIdentifier(input.projectId, "项目身份");
  }
  assertIdentifier(input.objectId, "对象身份");
  if (Buffer.byteLength(input.payloadCanonical, "utf8") > 262_144) {
    throw new AppError(
      "SALES_COMMAND_PAYLOAD_INVALID",
      "销售命令规范化载荷超过限制。",
      400,
    );
  }

  const now = config.now?.() ?? new Date();
  const issuedAtEpoch = Math.floor(now.getTime() / 1000).toString();
  const expiresAtEpoch = (Number(issuedAtEpoch) + 60).toString();
  const nonce =
    config.createNonce?.() ?? randomBytes(24).toString("base64url");
  if (!REQUEST_PATTERN.test(nonce)) {
    throw signingError("销售命令 nonce 无效。");
  }
  const payloadDigest = createHash("sha256")
    .update(input.payloadCanonical, "utf8")
    .digest("hex");
  const claim: SalesActorClaim = {
    version: "2",
    keyId: config.keyId,
    actorUserId: identity.actorUserId,
    authSessionId: identity.authSessionId,
    requestId: identity.requestId,
    operation: input.operation,
    projectId: input.projectId,
    objectId: input.objectId,
    issuedAtEpoch,
    expiresAtEpoch,
    nonce,
    payloadDigest,
  };
  const claimCanonical = [
    "v2",
    claim.keyId,
    claim.actorUserId,
    claim.authSessionId,
    claim.requestId,
    claim.operation,
    claim.issuedAtEpoch,
    claim.expiresAtEpoch,
    claim.nonce,
    claim.payloadDigest,
  ].join("|");
  const signature = createHmac("sha256", secret)
    .update(claimCanonical, "utf8")
    .digest();

  return {
    claim,
    signature,
    payloadCanonical: input.payloadCanonical,
    claimCanonical,
  };
}

export function readSalesCommandSigningConfig(
  env: NodeJS.ProcessEnv = process.env,
): SalesCommandSigningConfig | null {
  const mode = env.SALES_HANDOFF_COMMAND_MODE;
  if (!mode || mode === "disabled") {
    return null;
  }
  if (mode !== "test" && mode !== "required") {
    throw signingError("销售命令 v2 配置模式无效。");
  }
  if (mode === "test" && env.NODE_ENV !== "test") {
    throw signingError("销售命令 v2 测试模式仅允许在 test 环境启用。");
  }
  const keyId =
    mode === "test"
      ? env.SALES_HANDOFF_CLAIM_TEST_KEY_ID
      : env.SALES_HANDOFF_CLAIM_KEY_ID;
  const secretHex =
    mode === "test"
      ? env.SALES_HANDOFF_CLAIM_TEST_SECRET_HEX
      : env.SALES_HANDOFF_CLAIM_SECRET_HEX;
  if (!keyId || !secretHex || !/^(?:[0-9a-fA-F]{2})+$/.test(secretHex)) {
    throw signingError("销售命令签名配置缺失或无效。");
  }
  if (Buffer.from(secretHex, "hex").byteLength < 32) {
    throw signingError("销售命令签名密钥长度不足。");
  }
  return {
    keyId,
    secret: Buffer.from(secretHex, "hex"),
  };
}

export function newSalesCommandRequestId(): string {
  return randomUUID();
}

function mapRejectedCommand(
  outcome: string,
  contextState: string | null,
  receipt: Record<string, unknown>,
): never {
  const suffix = contextState ? `：${contextState}` : "";
  if (outcome === "FORBIDDEN") {
    throw new AppError(
      "SALES_ACCESS_DENIED",
      "没有销售命令权限。",
      403,
      receipt,
    );
  }
  if (outcome === "NOT_FOUND") {
    throw new AppError(
      "SALES_HANDOFF_NOT_FOUND",
      "销售交接不存在。",
      404,
      receipt,
    );
  }
  if (outcome === "CLOSED") {
    throw new AppError(
      "SALES_HANDOFF_CLOSED",
      "销售交接已关闭。",
      409,
      receipt,
    );
  }
  if (outcome === "LEGACY_UNBOUND") {
    throw new AppError(
      "SALES_HANDOFF_LEGACY_UNBOUND",
      "旧交接没有持久绑定，历史记录只读。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTEXT_STALE") {
    throw new AppError(
      "SALES_HANDOFF_CONTEXT_STALE",
      "当前需求、选型或交接上下文已经变化。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTEXT_EXISTS") {
    throw new AppError(
      "SALES_HANDOFF_CONTEXT_EXISTS",
      `当前上下文已有交接${suffix}`,
      409,
      receipt,
    );
  }
  if (outcome === "CONTEXT_UNAVAILABLE") {
    throw new AppError(
      "SALES_HANDOFF_CONTEXT_UNAVAILABLE",
      `当前选型上下文不可用${suffix}`,
      409,
      receipt,
    );
  }
  if (outcome === "SNAPSHOT_STALE") {
    throw new AppError(
      "SALES_HANDOFF_REVIEW_SNAPSHOT_STALE",
      "核对事项已在预览后更新，请重新加载后提交。",
      409,
      receipt,
    );
  }
  if (outcome === "PAIR_UNAVAILABLE") {
    throw new AppError(
      "SALES_HANDOFF_REVIEW_PAIR_UNAVAILABLE",
      "所选 PDF 版本对不属于当前项目或尚未完成识别。",
      409,
      receipt,
    );
  }
  if (outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求需要新的 Claim。",
      409,
      receipt,
    );
  }
  if (outcome === "IDEMPOTENCY_KEY_REUSED") {
    throw new AppError(
      "IDEMPOTENCY_KEY_REUSED",
      "幂等键已用于不同销售命令。",
      409,
      receipt,
    );
  }
  if (outcome === "REQUEST_ID_REUSED" || outcome === "CLAIM_CONFLICT") {
    throw new AppError(
      "SALES_COMMAND_REQUEST_CONFLICT",
      "该请求编号已用于不同内容，本次请求未生效。请重新发起。",
      409,
      receipt,
    );
  }
  if (outcome === "INVALID_SALES_USER") {
    throw new AppError(
      "SALES_ASSIGNMENT_TARGET_INVALID",
      "所选账号不具备有效销售资格。",
      409,
      receipt,
    );
  }
  if (outcome === "INVALID_SURVEYOR_USER") {
    throw new AppError(
      "SURVEYOR_QUALIFICATION_TARGET_INVALID",
      "所选账号不是当前有效的可授予勘察资格账号。",
      409,
      receipt,
    );
  }
  if (outcome === "ALREADY_ASSIGNED") {
    throw new AppError(
      "SALES_ASSIGNMENT_ALREADY_EXISTS",
      "该交接已有有效的销售分配。",
      409,
      receipt,
    );
  }
  if (outcome === "ASSIGNMENT_CONFLICT") {
    throw new AppError(
      "SALES_ASSIGNMENT_CONFLICT",
      "交接已被其他销售账号分配，本次请求未生效。",
      409,
      receipt,
    );
  }
  if (outcome === "SALES_HANDOFF_REASSIGN_CONFLICT") {
    throw new AppError(
      "SALES_HANDOFF_REASSIGN_CONFLICT",
      "该交接的销售负责人已被其他操作更新，请刷新页面后重试。",
      409,
      receipt,
    );
  }
  if (outcome === "SALES_HANDOFF_REASSIGN_VERSION_STALE") {
    throw new AppError(
      "SALES_HANDOFF_REASSIGN_VERSION_STALE",
      "该交接的分配版本已更新，请刷新页面后重试。",
      409,
      receipt,
    );
  }
  if (outcome === "SALES_HANDOFF_REASSIGN_UNCHANGED") {
    throw new AppError(
      "SALES_HANDOFF_REASSIGN_UNCHANGED",
      "所选账号已是当前销售负责人。",
      409,
      receipt,
    );
  }
  if (outcome === "SALES_HANDOFF_NOT_ASSIGNED") {
    throw new AppError(
      "SALES_HANDOFF_NOT_ASSIGNED",
      "当前交接尚未分配销售负责人，请使用首次分配。",
      409,
      receipt,
    );
  }
  if (outcome === "ALREADY_SUBMITTED") {
    throw new AppError(
      "QUOTE_DRAFT_ALREADY_SUBMITTED",
      "当前报价草稿已提交内部审核，不能继续覆盖；请创建新版本。",
      409,
      receipt,
    );
  }
  if (outcome === "SELECTION_OPTION_NOT_FOUND") {
    throw new AppError(
      "QUOTE_SELECTION_OPTION_NOT_FOUND",
      "所选配置不在当前报价绑定的选型快照中，请刷新快照后重新选择。",
      409,
      receipt,
    );
  }
  if (outcome === "SELECTION_OPTION_INVALID") {
    throw new AppError(
      "QUOTE_SELECTION_OPTION_INVALID",
      "所选配置不可用：尺寸冲突、明确不满足需求或缺少规格版本，请选择其他候选。",
      409,
      receipt,
    );
  }
  if (outcome === "STALE_VERSION") {
    throw new AppError(
      "QUOTE_DRAFT_STALE_VERSION",
      "报价草稿版本已变化，请重新打开最新版本。",
      409,
      receipt,
    );
  }
  if (outcome === "ALREADY_REVIEWED") {
    throw new AppError(
      "QUOTE_REVIEW_ALREADY_COMPLETED",
      "该报价版本已经审核完成，不能重复处理。",
      409,
      receipt,
    );
  }
  if (outcome === "SELF_REVIEW_FORBIDDEN") {
    throw new AppError(
      "QUOTE_SELF_REVIEW_FORBIDDEN",
      "报价创建人不能审核自己的版本。",
      403,
      receipt,
    );
  }
  if (outcome === "REVIEW_NOT_FOUND") {
    throw new AppError(
      "QUOTE_REVIEW_NOT_FOUND",
      "待审核报价版本不存在。",
      404,
      receipt,
    );
  }
  if (outcome === "APPROVED_LOCKED") {
    throw new AppError(
      "QUOTE_VERSION_APPROVED",
      "报价版本已通过内部审核，不能继续生成替代草稿。",
      409,
      receipt,
    );
  }
  if (outcome === "QUOTE_NOT_APPROVED") {
    throw new AppError(
      "QUOTE_NOT_APPROVED",
      "只有已通过内部审核的报价版本可以发布或创建修订草稿。",
      409,
      receipt,
    );
  }
  if (outcome === "RESPONSE_TYPE_INVALID") {
    throw new AppError(
      "QUOTE_REVISION_NOT_ADJUSTMENT",
      "只有客户请求调整报价的回应可以创建修订草稿。",
      409,
      receipt,
    );
  }
  if (outcome === "QUOTE_REVISION_EXISTS") {
    throw new AppError(
      "QUOTE_REVISION_ALREADY_EXISTS",
      "该已发布报价已经创建过修订草稿，不能重复生成。",
      409,
      receipt,
    );
  }
  if (outcome === "ALREADY_PUBLISHED") {
    throw new AppError(
      "QUOTE_ALREADY_PUBLISHED",
      "该报价版本已经发布，且发布条件与现有记录不一致。",
      409,
      receipt,
    );
  }
  if (outcome === "QUOTE_EXPIRED") {
    throw new AppError(
      "QUOTE_RESPONSE_QUOTE_EXPIRED",
      "当前报价已过期，不能新增回应。",
      409,
      receipt,
    );
  }
  if (outcome === "QUOTE_CONTEXT_STALE") {
    throw new AppError(
      "QUOTE_RESPONSE_CONTEXT_STALE",
      "当前需求或选型已经变化，旧报价不能新增回应。",
      409,
      receipt,
    );
  }
  if (outcome === "QUOTE_PUBLICATION_NOT_FOUND") {
    throw new AppError(
      "QUOTE_RESPONSE_PUBLICATION_NOT_FOUND",
      "当前项目没有可回应的有效报价。",
      404,
      receipt,
    );
  }
  if (outcome === "RESPONSE_ALREADY_RECORDED") {
    throw new AppError(
      "QUOTE_RESPONSE_ALREADY_RECORDED",
      "当前报价已经记录过回应，请刷新查看已提交内容。",
      409,
      receipt,
    );
  }
  if (outcome === "QUOTE_RESPONSE_FORBIDDEN") {
    throw new AppError(
      "QUOTE_RESPONSE_FORBIDDEN",
      "当前账号无权回应此报价。",
      403,
      receipt,
    );
  }
  if (outcome === "QUOTE_CONFIRMATION_FORBIDDEN") {
    throw new AppError(
      "QUOTE_CONFIRMATION_FORBIDDEN",
      "当前账号无权确认此报价。",
      403,
      receipt,
    );
  }
  if (outcome === "QUOTE_CONFIRMATION_PUBLICATION_NOT_FOUND") {
    throw new AppError(
      "QUOTE_CONFIRMATION_PUBLICATION_NOT_FOUND",
      "当前项目没有可确认的已发布报价。",
      404,
      receipt,
    );
  }
  if (outcome === "QUOTE_CONFIRMATION_EXPIRED") {
    throw new AppError(
      "QUOTE_CONFIRMATION_EXPIRED",
      "当前报价已过期，不能确认此版报价。",
      409,
      receipt,
    );
  }
  if (outcome === "QUOTE_CONFIRMATION_CONTEXT_STALE") {
    throw new AppError(
      "QUOTE_CONFIRMATION_CONTEXT_STALE",
      "当前报价版本已变化，旧确认请求未生效，请刷新后确认最新版本。",
      409,
      receipt,
    );
  }
  if (outcome === "QUOTE_CONFIRMATION_NOT_FOUND") {
    throw new AppError(
      "QUOTE_CONFIRMATION_NOT_FOUND",
      "客户报价确认不存在或不属于当前交接。",
      404,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_CONTEXT_STALE") {
    throw new AppError(
      "CONTRACT_PREPARATION_CONTEXT_STALE",
      "该报价版本已不是当前发布版本，不能新建合同准备草稿，请客户确认最新版本。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_NOT_FOUND") {
    throw new AppError(
      "CONTRACT_PREPARATION_NOT_FOUND",
      "合同准备草稿不存在或不属于当前项目与交接。",
      404,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_ITEM_NOT_FOUND") {
    throw new AppError(
      "CONTRACT_PREPARATION_ITEM_NOT_FOUND",
      "待补资料项不存在或不属于该合同准备草稿。",
      404,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_PROGRESS_STALE") {
    throw new AppError(
      "CONTRACT_PREPARATION_PROGRESS_STALE",
      "报价已换版或确认上下文已变化，旧合同准备清单进度仅保留只读。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_ITEM_CONFLICT") {
    throw new AppError(
      "CONTRACT_PREPARATION_ITEM_CONFLICT",
      "该合同准备清单项已被其他操作更新，请刷新后重新核对。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_REVIEW_NOT_READY") {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_NOT_READY",
      "请先完成全部合同准备清单项核对，再提交内部复核。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE") {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_CONTEXT_STALE",
      "报价版本、客户确认或交接上下文已变化，该复核记录仅保留只读。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_REVIEW_NOT_FOUND") {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_NOT_FOUND",
      "该合同准备复核提交不存在或无权访问。",
      404,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_REVIEW_ALREADY_DECIDED") {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_ALREADY_DECIDED",
      "该次合同准备复核已作出决定，不能重复处理。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_REVIEW_CHECKLIST_CHANGED") {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_CHECKLIST_CHANGED",
      "清单状态或内部说明在提交后已变化，原提交不可通过；请退回或等待销售重新提交。",
      409,
      receipt,
    );
  }
  if (outcome === "CONTRACT_PREPARATION_SELF_REVIEW_FORBIDDEN") {
    throw new AppError(
      "CONTRACT_PREPARATION_SELF_REVIEW_FORBIDDEN",
      "负责销售不能复核自己提交的合同准备。",
      403,
      receipt,
    );
  }
  if (outcome === "RESPONSE_NOT_FOUND") {
    throw new AppError(
      "SALES_QUOTE_RESPONSE_NOT_FOUND",
      "客户报价回应不存在或不属于当前交接。",
      404,
      receipt,
    );
  }
  if (outcome === "RESPONSE_CONTEXT_STALE") {
    throw new AppError(
      "SALES_QUOTE_RESPONSE_CONTEXT_STALE",
      "客户报价回应已经不属于当前需求或选型上下文。",
      409,
      receipt,
    );
  }
  if (outcome === "RESPONSE_ALREADY_HANDLED") {
    throw new AppError(
      "SALES_QUOTE_RESPONSE_ALREADY_HANDLED",
      "该客户回应已有不同的处理记录，不能覆盖原跟进结果。",
      409,
      receipt,
    );
  }
  if (outcome === "APPOINTMENT_ACTIVE") {
    throw new AppError(
      "SURVEY_APPOINTMENT_ACTIVE",
      "当前交接已有待确认或已确认的勘察预约。",
      409,
      receipt,
    );
  }
  if (outcome === "ATTENDANCE_ALREADY_RECORDED") {
    throw new AppError(
      "SURVEY_ATTENDANCE_ALREADY_RECORDED",
      "该预约已经登记过不同内容的到场记录。",
      409,
      receipt,
    );
  }
  if (outcome === "CHECKLIST_ITEM_EXISTS") {
    throw new AppError(
      "SURVEY_CHECKLIST_ITEM_EXISTS",
      "该到场记录已有相同名称的待补资料。",
      409,
      receipt,
    );
  }
  if (outcome === "CHECKLIST_ITEM_ALREADY_RECEIVED") {
    throw new AppError(
      "SURVEY_CHECKLIST_ITEM_ALREADY_RECEIVED",
      "该待补资料已经登记为收到。",
      409,
      receipt,
    );
  }
  if (outcome === "CHECKLIST_FROZEN") {
    throw new AppError(
      "SURVEY_CHECKLIST_FROZEN",
      "当前待补资料清单已随送审冻结，待审核或资料齐全时不能修改。",
      409,
      receipt,
    );
  }
  if (outcome === "CHECKLIST_INCOMPLETE") {
    throw new AppError(
      "SURVEY_DOCUMENT_CHECKLIST_INCOMPLETE",
      "仍有待补资料未登记收到，不能提交资料完整性审核。",
      409,
      receipt,
    );
  }
  if (outcome === "ALREADY_SUBMITTED") {
    throw new AppError(
      "SURVEY_DOCUMENT_ALREADY_SUBMITTED",
      "当前到场记录已有待审核的送审版本。",
      409,
      receipt,
    );
  }
  if (outcome === "ALREADY_COMPLETE") {
    throw new AppError(
      "SURVEY_DOCUMENT_ALREADY_COMPLETE",
      "当前到场记录的送审资料已经确认齐全。",
      409,
      receipt,
    );
  }
  if (outcome === "SURVEY_DOCUMENT_SELF_REVIEW_FORBIDDEN") {
    throw new AppError(
      "SURVEY_DOCUMENT_SELF_REVIEW_FORBIDDEN",
      "送审销售不能审核自己提交的资料。",
      403,
      receipt,
    );
  }
  if (outcome === "SURVEY_DOCUMENT_ALREADY_REVIEWED") {
    throw new AppError(
      "SURVEY_DOCUMENT_ALREADY_REVIEWED",
      "该资料送审版本已经完成审核。",
      409,
      receipt,
    );
  }
  if (outcome === "REVIEW_NOT_FOUND") {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_NOT_FOUND",
      "勘察资料送审版本不存在。",
      404,
      receipt,
    );
  }
  if (outcome === "APPOINTMENT_NOT_CONFIRMED") {
    throw new AppError(
      "SURVEY_APPOINTMENT_NOT_CONFIRMED",
      "只能为当前已确认的勘察预约登记到场记录。",
      409,
      receipt,
    );
  }
  if (outcome === "APPOINTMENT_EXPIRED") {
    throw new AppError(
      "SURVEY_APPOINTMENT_EXPIRED",
      "勘察预约时间已到且客户尚未回应，不能再确认或请求改期。",
      409,
      receipt,
    );
  }
  if (outcome === "APPOINTMENT_STALE") {
    throw new AppError(
      "SURVEY_APPOINTMENT_STALE",
      "该勘察预约已不是当前最新提案。",
      409,
      receipt,
    );
  }
  if (outcome === "APPOINTMENT_ALREADY_RESPONDED") {
    throw new AppError(
      "SURVEY_APPOINTMENT_ALREADY_RESPONDED",
      "该勘察预约已有不同的客户回应。",
      409,
      receipt,
    );
  }
  if (outcome === "APPOINTMENT_CONTEXT_STALE") {
    throw new AppError(
      "SURVEY_APPOINTMENT_CONTEXT_STALE",
      "当前需求或交接上下文已变化，不能继续回应旧预约。",
      409,
      receipt,
    );
  }
  if (outcome === "INVALID_REVIEWER_ROLE") {
    throw new AppError(
      "PROJECT_REVIEWER_ROLE_INVALID",
      "所选审核角色不受支持。",
      400,
      receipt,
    );
  }
  if (outcome === "INVALID_REVIEWER_USER") {
    throw new AppError(
      "PROJECT_REVIEWER_USER_INVALID",
      "所选账号不是可用的审核账号。",
      409,
      receipt,
    );
  }
  if (outcome === "QUOTE_NOT_FOUND") {
    throw new AppError(
      "QUOTE_DRAFT_NOT_FOUND",
      "当前交接尚无可用报价草稿。",
      404,
      receipt,
    );
  }
  if (
    outcome === "INVALID_ARGUMENT" ||
    outcome === "INVALID_REQUEST" ||
    outcome === "INVALID_CLAIM_SCOPE"
  ) {
    throw new AppError(
      "SALES_COMMAND_INVALID",
      "销售命令请求无效。",
      400,
      receipt,
    );
  }
  if (outcome === "INVALID_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_CLAIM_INVALID",
      "销售命令签名校验失败。",
      401,
      receipt,
    );
  }
  throw new AppError(
    "SALES_COMMAND_RESULT_UNKNOWN",
    "销售命令返回了无法确认的结果。",
    503,
    receipt,
  );
}

export function mapSalesHandoffCreateRow(
  row: SalesHandoffCreateCommandRow | undefined,
): SalesHandoffCreateCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, row.contextState, {
      outcome: row.outcome,
      handoffId: row.handoffId,
      contextState: row.contextState,
      snapshotState: row.snapshotState,
      itemCount: row.itemCount,
      replayed: row.replayed,
    });
  }
  if (
    !row.handoffId ||
    !row.contextState ||
    !row.snapshotState ||
    ![
      "NOT_SHARED",
      "SNAPSHOT_EMPTY",
      "SNAPSHOT_ITEMS",
      "LEGACY_NO_SNAPSHOT",
    ].includes(row.snapshotState) ||
    typeof row.itemCount !== "number" ||
    row.itemCount < 0
  ) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    handoffId: row.handoffId,
    contextState: row.contextState,
    snapshotState: row.snapshotState as SalesHandoffReviewSnapshotState,
    itemCount: row.itemCount,
    replayed: row.replayed,
  };
}

export function mapProjectCreateRow(
  row: ProjectCreateCommandRow | undefined,
): ProjectCreateCommandResult {
  if (!row) {
    throw new AppError(
      "PROJECT_COMMAND_RESULT_UNKNOWN",
      "项目创建命令没有返回结果。",
      503,
    );
  }
  if (row.outcome === "FORBIDDEN") {
    throw new AppError(
      "PROJECT_CREATE_FORBIDDEN",
      "当前账号无权创建客户项目。",
      403,
      {
        outcome: row.outcome,
        replayed: false,
      },
    );
  }
  if (
    row.outcome === "INVALID_ARGUMENT" ||
    row.outcome === "INVALID_REQUEST" ||
    row.outcome === "INVALID_CLAIM_SCOPE"
  ) {
    throw new AppError(
      "PROJECT_CREATE_INVALID",
      "项目创建请求无效。",
      400,
      {
        outcome: row.outcome,
        replayed: false,
      },
    );
  }
  if (row.outcome === "INVALID_CLAIM") {
    throw new AppError(
      "PROJECT_COMMAND_CLAIM_INVALID",
      "项目创建签名校验失败。",
      401,
      {
        outcome: row.outcome,
        replayed: false,
      },
    );
  }
  if (row.outcome !== "OK") {
    throw new AppError(
      "PROJECT_COMMAND_RESULT_UNKNOWN",
      "项目创建命令返回了无法确认的结果。",
      503,
      {
        outcome: row.outcome,
        replayed: false,
      },
    );
  }
  if (!row.projectId || !row.projectCode || !row.customerId) {
    throw new AppError(
      "PROJECT_COMMAND_RECEIPT_INVALID",
      "项目创建命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    projectId: row.projectId,
    projectCode: row.projectCode,
    customerId: row.customerId,
    replayed: row.replayed,
  };
}

export function mapSalesFollowUpRow(
  row: SalesFollowUpCommandRow | undefined,
): SalesFollowUpCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      noteId: row.noteId,
      statusAfter: row.statusAfter,
      handledAt: row.handledAt,
      replayed: row.replayed,
    });
  }
  if (!row.noteId || !row.statusAfter) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    noteId: row.noteId,
    statusAfter: row.statusAfter,
    handledAt: row.handledAt ?? undefined,
    replayed: row.replayed,
  };
}

export function mapSalesAssignmentRow(
  row: SalesAssignmentCommandRow | undefined,
): SalesAssignmentCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售分配命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      handoffId: row.handoffId,
      assignedUserId: row.assignedUserId,
      replayed: row.replayed,
    });
  }
  if (!row.handoffId || !row.assignedUserId) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售分配命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    handoffId: row.handoffId,
    assignedUserId: row.assignedUserId,
    replayed: row.replayed,
  };
}

export function mapSalesHandoffReassignRow(
  row: SalesHandoffReassignCommandRow | undefined,
): SalesHandoffReassignCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售负责人改派命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      projectId: row.projectId,
      handoffId: row.handoffId,
      previousAssigneeId: row.previousAssigneeId,
      assignedUserId: row.assignedUserId,
      assignmentVersion: row.assignmentVersion,
      reason: row.reason,
      replayed: row.replayed,
    });
  }
  if (
    !row.projectId ||
    !row.handoffId ||
    !row.previousAssigneeId ||
    !row.assignedUserId ||
    typeof row.assignmentVersion !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(row.assignmentVersion) ||
    typeof row.reason !== "string" ||
    row.reason.trim().length === 0 ||
    Array.from(row.reason).length > 500 ||
    !(row.createdAt instanceof Date) ||
    typeof row.replayed !== "boolean"
  ) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售负责人改派命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    projectId: row.projectId,
    handoffId: row.handoffId,
    previousAssigneeId: row.previousAssigneeId,
    assignedUserId: row.assignedUserId,
    assignmentVersion: row.assignmentVersion,
    reason: row.reason,
    createdAt: row.createdAt,
    replayed: row.replayed,
  };
}

export function mapSalesQualificationRow(
  row: SalesQualificationCommandRow | undefined,
): SalesQualificationCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售资格命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      salesUserId: row.salesUserId,
      replayed: row.replayed,
    });
  }
  if (!row.salesUserId) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售资格命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    salesUserId: row.salesUserId,
    replayed: row.replayed,
  };
}

function parseProjectReviewerRole(
  value: string | null,
): ProjectReviewerRole {
  if (value !== "QUOTE_REVIEWER" && value !== "SURVEY_REVIEWER") {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "项目审核角色命令回执无效。",
      503,
    );
  }
  return value;
}

export function mapProjectReviewerAssignmentRow(
  row: ProjectReviewerAssignmentCommandRow | undefined,
): ProjectReviewerAssignmentCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "项目审核角色分配命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      assignmentId: row.assignmentId,
      projectId: row.projectId,
      reviewerRole: row.reviewerRole,
      userId: row.userId,
      replayed: row.replayed,
    });
  }
  if (!row.assignmentId || !row.projectId || !row.userId) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "项目审核角色分配命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    assignmentId: row.assignmentId,
    projectId: row.projectId,
    reviewerRole: parseProjectReviewerRole(row.reviewerRole),
    userId: row.userId,
    replayed: row.replayed,
  };
}

export function mapProjectReviewerRevocationRow(
  row: ProjectReviewerRevocationCommandRow | undefined,
): ProjectReviewerRevocationCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "项目审核角色撤销命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      assignmentId: row.assignmentId,
      projectId: row.projectId,
      reviewerRole: row.reviewerRole,
      userId: row.userId,
      revoked: row.revoked,
      replayed: row.replayed,
    });
  }
  if (!row.projectId || !row.userId) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "项目审核角色撤销命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    assignmentId: row.assignmentId,
    projectId: row.projectId,
    reviewerRole: parseProjectReviewerRole(row.reviewerRole),
    userId: row.userId,
    revoked: row.revoked,
    replayed: row.replayed,
  };
}

export function mapQuoteDraftSaveRow(
  row: QuoteDraftSaveCommandRow | undefined,
): QuoteDraftSaveCommandResult {
  if (!row) {
    throw new AppError(
      "QUOTE_COMMAND_RESULT_UNKNOWN",
      "报价草稿保存命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      draftId: row.draftId,
      versionId: row.versionId,
      version: row.version,
      status: row.status,
      replayed: row.replayed,
    });
  }
  if (
    !row.draftId ||
    !row.versionId ||
    !row.version ||
    (row.status !== "DRAFT" &&
      row.status !== "INTERNAL_REVIEW_PENDING")
  ) {
    throw new AppError(
      "QUOTE_COMMAND_RECEIPT_INVALID",
      "报价草稿保存回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    draftId: row.draftId,
    versionId: row.versionId,
    version: row.version,
    status: row.status,
    replayed: row.replayed,
  };
}

export function mapQuoteDraftSubmitRow(
  row: QuoteDraftSubmitCommandRow | undefined,
): QuoteDraftSubmitCommandResult {
  if (!row) {
    throw new AppError(
      "QUOTE_COMMAND_RESULT_UNKNOWN",
      "报价草稿提交命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      draftId: row.draftId,
      versionId: row.versionId,
      version: row.version,
      status: row.status,
      replayed: row.replayed,
    });
  }
  if (
    !row.draftId ||
    !row.versionId ||
    !row.version ||
    row.status !== "INTERNAL_REVIEW_PENDING"
  ) {
    throw new AppError(
      "QUOTE_COMMAND_RECEIPT_INVALID",
      "报价草稿提交回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    draftId: row.draftId,
    versionId: row.versionId,
    version: row.version,
    status: "INTERNAL_REVIEW_PENDING",
    replayed: row.replayed,
  };
}

export function mapQuoteReviewRow(
  row: QuoteReviewCommandRow | undefined,
): QuoteReviewCommandResult {
  if (!row) {
    throw new AppError(
      "QUOTE_REVIEW_RESULT_UNKNOWN",
      "报价审核命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      draftId: row.draftId,
      versionId: row.versionId,
      version: row.version,
      status: row.status,
      decision: row.decision,
      reason: row.reason,
      replayed: row.replayed,
    });
  }
  if (
    !row.draftId ||
    !row.versionId ||
    !row.version ||
    (row.status !== "INTERNAL_REVIEW_APPROVED" &&
      row.status !== "INTERNAL_REVIEW_REJECTED") ||
    (row.decision !== "APPROVED" && row.decision !== "REJECTED")
  ) {
    throw new AppError(
      "QUOTE_REVIEW_RECEIPT_INVALID",
      "报价审核成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    draftId: row.draftId,
    versionId: row.versionId,
    version: row.version,
    status: row.status,
    decision: row.decision,
    reason: row.reason,
    replayed: row.replayed,
  };
}

export function mapQuotePublishRow(
  row: QuotePublishCommandRow | undefined,
): QuotePublishCommandResult {
  if (!row) {
    throw new AppError(
      "QUOTE_PUBLISH_RESULT_UNKNOWN",
      "报价发布命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      publicationId: row.publicationId,
      versionId: row.versionId,
      version: row.version,
      validUntil: row.validUntil,
      replayed: row.replayed,
    });
  }
  if (
    !row.publicationId ||
    !row.versionId ||
    !row.version ||
    !row.validUntil
  ) {
    throw new AppError(
      "QUOTE_PUBLISH_RECEIPT_INVALID",
      "报价发布成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    publicationId: row.publicationId,
    versionId: row.versionId,
    version: row.version,
    validUntil: row.validUntil,
    replayed: row.replayed,
  };
}

const QUOTE_VERSION_STATUS_VALUES = new Set<QuoteVersionStatus>([
  "DRAFT",
  "INTERNAL_REVIEW_PENDING",
  "INTERNAL_REVIEW_REJECTED",
  "INTERNAL_REVIEW_APPROVED",
  "SUPERSEDED",
]);

function parseQuoteVersionStatus(input: unknown): QuoteVersionStatus {
  if (
    typeof input !== "string" ||
    !QUOTE_VERSION_STATUS_VALUES.has(input as QuoteVersionStatus)
  ) {
    throw new AppError(
      "QUOTE_COMMAND_RECEIPT_INVALID",
      "报价草稿状态无效。",
      503,
    );
  }
  return input as QuoteVersionStatus;
}

export function mapQuoteRevisionCreateRow(
  row: QuoteRevisionCreateCommandRow | undefined,
): QuoteRevisionCreateCommandResult {
  if (!row) {
    throw new AppError(
      "QUOTE_REVISION_RESULT_UNKNOWN",
      "报价修订命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      revisionId: row.revisionId,
      draftId: row.draftId,
      versionId: row.versionId,
      version: row.version,
      status: row.status,
      replayed: row.replayed,
    });
  }
  if (
    !row.revisionId ||
    !row.draftId ||
    !row.versionId ||
    !row.version
  ) {
    throw new AppError(
      "QUOTE_REVISION_RECEIPT_INVALID",
      "报价修订成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    revisionId: row.revisionId,
    draftId: row.draftId,
    versionId: row.versionId,
    version: row.version,
    status: parseQuoteVersionStatus(row.status),
    replayed: row.replayed,
  };
}

export async function executeSalesHandoffCreateCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  summary: string;
  budgetConcern: string | null;
  reviewShareMode: SalesHandoffReviewShareMode;
  baselineExtractionId: string | null;
  comparisonExtractionId: string | null;
  reviewSnapshotDigest: string | null;
  config: SalesCommandSigningConfig;
}): Promise<SalesHandoffCreateCommandResult> {
  const payloadCanonical = buildSalesHandoffCreatePayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_HANDOFF_CREATE",
    projectId: input.projectId,
    objectId: "PROJECT",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesHandoffCreateCommandRow[]>`
    SELECT outcome, handoff_id AS "handoffId",
           context_state AS "contextState",
           snapshot_state AS "snapshotState",
           item_count AS "itemCount",
           replayed
    FROM sales_command.app_sales_create_handoff_v3(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.summary},
      ${input.budgetConcern},
      ${input.reviewShareMode}::text::public."SalesHandoffReviewShareMode",
      ${input.baselineExtractionId},
      ${input.comparisonExtractionId},
      ${input.reviewSnapshotDigest}
    )
  `;
  return mapSalesHandoffCreateRow(rows[0]);
}

export async function executeSalesHandoffReviewPreviewCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  baselineExtractionId: string;
  comparisonExtractionId: string;
  config: SalesCommandSigningConfig;
}): Promise<SalesHandoffReviewPreview> {
  const payloadCanonical = buildSalesHandoffReviewPreviewPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_HANDOFF_REVIEW_PREVIEW",
    projectId: input.projectId,
    objectId: "REVIEW_PREVIEW",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesHandoffReviewPreviewCommandRow[]>`
    SELECT outcome, payload
    FROM sales_command.app_preview_sales_handoff_review_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.baselineExtractionId},
      ${input.comparisonExtractionId}
    )
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SALES_HANDOFF_REVIEW_PREVIEW_UNAVAILABLE",
      "销售交接核对预览暂不可用。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  const payload = row.payload as Record<string, unknown> | null;
  if (
    !payload ||
    typeof payload.baselineExtractionId !== "string" ||
    typeof payload.comparisonExtractionId !== "string" ||
    typeof payload.snapshotDigest !== "string" ||
    !/^[0-9a-f]{64}$/.test(payload.snapshotDigest) ||
    !["SNAPSHOT_EMPTY", "SNAPSHOT_ITEMS"].includes(
      String(payload.snapshotState),
    ) ||
    !Array.isArray(payload.items)
  ) {
    throw new AppError(
      "SALES_HANDOFF_REVIEW_PREVIEW_INVALID",
      "销售交接核对预览回执不完整。",
      503,
    );
  }
  return {
    baselineExtractionId: payload.baselineExtractionId,
    comparisonExtractionId: payload.comparisonExtractionId,
    snapshotDigest: payload.snapshotDigest,
    snapshotState: payload.snapshotState as
      | "SNAPSHOT_EMPTY"
      | "SNAPSHOT_ITEMS",
    items: payload.items.map((entry) => {
      const item = entry as Record<string, unknown>;
      if (
        typeof item.fieldKey !== "string" ||
        typeof item.fieldLabel !== "string" ||
        item.reviewStatus !== "FOLLOW_UP_REQUIRED"
      ) {
        throw new AppError(
          "SALES_HANDOFF_REVIEW_PREVIEW_INVALID",
          "销售交接核对预览字段不完整。",
          503,
        );
      }
      return {
        fieldKey: item.fieldKey,
        fieldLabel: item.fieldLabel,
        reviewStatus: item.reviewStatus,
      };
    }),
  };
}

export async function executeSalesHandoffReviewLockCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  baselineExtractionId: string;
  comparisonExtractionId: string;
  fieldKey: string;
  config: SalesCommandSigningConfig;
  database: Prisma.TransactionClient;
}): Promise<void> {
  const payloadCanonical = buildSalesHandoffReviewLockPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_HANDOFF_REVIEW_LOCK",
    projectId: input.projectId,
    objectId: "REVIEW_LOCK",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await input.database.$queryRaw<
    SalesHandoffReviewLockCommandRow[]
  >`
    SELECT outcome
    FROM sales_command.app_lock_sales_handoff_review_context_v2(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.baselineExtractionId},
      ${input.comparisonExtractionId},
      ${input.fieldKey}
    )
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SALES_HANDOFF_REVIEW_LOCK_UNAVAILABLE",
      "人工核对写入锁暂不可用。",
      503,
    );
  }
  if (row.outcome === "FORBIDDEN") {
    throw new AppError(
      "SALES_ACCESS_DENIED",
      "没有人工核对写入权限。",
      403,
      { outcome: row.outcome },
    );
  }
  if (row.outcome === "CONTEXT_UNAVAILABLE") {
    throw new AppError(
      "DOCUMENT_DIFF_REVIEW_TARGET_NOT_FOUND",
      "所选识别版本或字段不属于当前项目。",
      404,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
    });
  }
}

export async function executeSalesHandoffReviewSummaryCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  config: SalesCommandSigningConfig;
}): Promise<SalesHandoffReviewSummary> {
  const payloadCanonical = buildSalesHandoffReviewSummaryPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_HANDOFF_REVIEW_SUMMARY",
    projectId: input.projectId,
    objectId: input.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesHandoffReviewSummaryCommandRow[]>`
    SELECT outcome, payload
    FROM sales_command.app_get_sales_handoff_review_summary_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.handoffId}
    )
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SALES_HANDOFF_REVIEW_SUMMARY_UNAVAILABLE",
      "销售交接核对摘要暂不可用。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  const payload = row.payload as Record<string, unknown> | null;
  if (
    !payload ||
    ![
      "NOT_SHARED",
      "SNAPSHOT_EMPTY",
      "SNAPSHOT_ITEMS",
      "LEGACY_NO_SNAPSHOT",
    ].includes(String(payload.snapshotState)) ||
    !Array.isArray(payload.items)
  ) {
    throw new AppError(
      "SALES_HANDOFF_REVIEW_SUMMARY_INVALID",
      "销售交接核对摘要回执不完整。",
      503,
    );
  }
  return {
    snapshotState: payload.snapshotState as SalesHandoffReviewSnapshotState,
    items: payload.items.map((entry) => {
      const item = entry as Record<string, unknown>;
      if (
        typeof item.fieldLabel !== "string" ||
        item.reviewStatus !== "FOLLOW_UP_REQUIRED"
      ) {
        throw new AppError(
          "SALES_HANDOFF_REVIEW_SUMMARY_INVALID",
          "销售交接核对摘要字段不完整。",
          503,
        );
      }
      return {
        fieldLabel: item.fieldLabel,
        reviewStatus: item.reviewStatus,
      };
    }),
  };
}

export async function executeProjectCreateCommand(input: {
  identity: SalesCommandIdentity;
  name: string;
  address: string;
  installationScenario: string;
  config: SalesCommandSigningConfig;
}): Promise<ProjectCreateCommandResult> {
  const payloadCanonical = buildProjectCreatePayload(input);
  const signed = signSalesActorClaim({
    operation: "PROJECT_CREATE",
    projectId: null,
    objectId: "PROJECT_CREATE",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<ProjectCreateCommandRow[]>`
    SELECT outcome,
           project_id AS "projectId",
           project_code AS "projectCode",
           customer_id AS "customerId",
           replayed
    FROM sales_command.app_create_customer_project_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.name},
      ${input.address},
      ${input.installationScenario},
      ${payloadCanonical}
    )
  `;
  return mapProjectCreateRow(rows[0]);
}

export async function executeSalesFollowUpCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  data: SalesFollowUpInput;
  config: SalesCommandSigningConfig;
}): Promise<SalesFollowUpCommandResult> {
  if (input.data.quoteResponseId && input.data.quotePublicationId) {
    return executeSalesQuoteResponseFollowUpCommand({
      ...input,
      data: {
        ...input.data,
        quoteResponseId: input.data.quoteResponseId,
        quotePublicationId: input.data.quotePublicationId,
      },
    });
  }
  const payloadCanonical = buildSalesFollowUpPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_FOLLOW_UP_NOTE",
    projectId: input.projectId,
    objectId: input.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesFollowUpCommandRow[]>`
    SELECT outcome, note_id AS "noteId",
           status_after AS "statusAfter", replayed
    FROM sales_command.app_append_sales_followup_v2(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.handoffId},
      ${input.data.status}::"SalesHandoffStatus",
      ${input.data.contactStatus}::varchar,
      ${input.data.note}
    )
  `;
  return mapSalesFollowUpRow(rows[0]);
}

async function executeSalesQuoteResponseFollowUpCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  data: SalesFollowUpInput & {
    quoteResponseId: string;
    quotePublicationId: string;
  };
  config: SalesCommandSigningConfig;
}): Promise<SalesFollowUpCommandResult> {
  const payloadCanonical =
    buildSalesQuoteResponseFollowUpPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_FOLLOW_UP_NOTE",
    projectId: input.projectId,
    objectId: input.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesFollowUpCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesFollowUpCommandRow[]>`
      SELECT outcome, note_id AS "noteId",
             status_after AS "statusAfter",
             handled_at AS "handledAt",
             replayed
      FROM sales_command.app_append_sales_quote_response_followup_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.projectId},
        ${input.handoffId},
        ${input.data.quoteResponseId},
        ${input.data.quotePublicationId},
        ${input.data.status}::"SalesHandoffStatus",
        ${input.data.contactStatus}::varchar,
        ${input.data.note},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSalesQuoteResponseFollowUpCommandUnavailable(error)) {
      salesQuoteResponseFollowUpUnavailable();
    }
    throw error;
  }
  return {
    ...mapSalesFollowUpRow(rows[0]),
    quoteResponseId: input.data.quoteResponseId,
    quotePublicationId: input.data.quotePublicationId,
  };
}

export async function executeSalesAssignmentCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  salesUserId: string;
  config: SalesCommandSigningConfig;
}): Promise<SalesAssignmentCommandResult> {
  const payloadCanonical = buildSalesAssignmentPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_ASSIGN",
    projectId: input.projectId,
    objectId: input.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesAssignmentCommandRow[]>`
    SELECT outcome,
           handoff_id AS "handoffId",
           assigned_user_id AS "assignedUserId",
           replayed
    FROM sales_command.app_assign_sales_handoff_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.handoffId},
      ${input.salesUserId},
      ${payloadCanonical}
    )
  `;
  return mapSalesAssignmentRow(rows[0]);
}

export async function executeSalesHandoffReassignCommand(input: {
  identity: SalesCommandIdentity;
  data: SalesHandoffReassignInput;
  config: SalesCommandSigningConfig;
}): Promise<SalesHandoffReassignCommandResult> {
  const payloadCanonical = buildSalesHandoffReassignPayload(input.data);
  const reason = input.data.reason.trim();
  const signed = signSalesActorClaim({
    operation: "SALES_HANDOFF_REASSIGN",
    projectId: input.data.projectId,
    objectId: input.data.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesHandoffReassignCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesHandoffReassignCommandRow[]>`
      SELECT outcome,
             project_id AS "projectId",
             handoff_id AS "handoffId",
             previous_assignee_id AS "previousAssigneeId",
             assigned_user_id AS "assignedUserId",
             assignment_version AS "assignmentVersion",
             reason,
             created_at AS "createdAt",
             replayed
      FROM sales_command.app_sales_reassign_handoff_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.expectedAssigneeId},
        ${input.data.expectedAssignmentVersion},
        ${input.data.salesUserId},
        ${reason},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSalesHandoffReassignCommandUnavailable(error)) {
      salesHandoffReassignCommandUnavailable();
    }
    throw error;
  }
  return mapSalesHandoffReassignRow(rows[0]);
}

export async function executeSalesQualificationCommand(input: {
  identity: SalesCommandIdentity;
  salesUserId: string;
  config: SalesCommandSigningConfig;
}): Promise<SalesQualificationCommandResult> {
  const payloadCanonical = buildSalesQualificationPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_QUALIFY",
    projectId: null,
    objectId: "SALES_QUALIFY",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesQualificationCommandRow[]>`
    SELECT outcome,
           sales_user_id AS "salesUserId",
           replayed
    FROM sales_command.app_grant_sales_qualification_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.salesUserId},
      ${payloadCanonical}
    )
  `;
  return mapSalesQualificationRow(rows[0]);
}

export function mapSurveyorQualificationRow(
  row: SurveyorQualificationCommandRow | undefined,
): SurveyorQualificationCommandResult {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "勘察资格命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      surveyorUserId: row.surveyorUserId,
      replayed: row.replayed,
    });
  }
  if (!row.surveyorUserId) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "勘察资格命令成功回执字段不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    surveyorUserId: row.surveyorUserId,
    replayed: row.replayed,
  };
}

export async function executeSurveyorQualificationCommand(input: {
  identity: SalesCommandIdentity;
  surveyorUserId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyorQualificationCommandResult> {
  const payloadCanonical = buildSurveyorQualificationPayload(input);
  const signed = signSalesActorClaim({
    operation: "SURVEYOR_QUALIFY",
    projectId: null,
    objectId: "SURVEYOR_QUALIFY",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SurveyorQualificationCommandRow[]>`
    SELECT outcome,
           surveyor_user_id AS "surveyorUserId",
           replayed
    FROM sales_command.app_grant_surveyor_qualification_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.surveyorUserId},
      ${payloadCanonical}
    )
  `;
  return mapSurveyorQualificationRow(rows[0]);
}

export async function executeProjectReviewerAssignmentCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  reviewerRole: ProjectReviewerRole;
  userId: string;
  config: SalesCommandSigningConfig;
}): Promise<ProjectReviewerAssignmentCommandResult> {
  const payloadCanonical = buildProjectReviewerPayload({
    operation: "PROJECT_REVIEWER_ASSIGN",
    projectId: input.projectId,
    reviewerRole: input.reviewerRole,
    userId: input.userId,
  });
  const signed = signSalesActorClaim({
    operation: "PROJECT_REVIEWER_ASSIGN",
    projectId: input.projectId,
    objectId: input.userId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<
    ProjectReviewerAssignmentCommandRow[]
  >`
    SELECT outcome,
           assignment_id AS "assignmentId",
           project_id AS "projectId",
           reviewer_role AS "reviewerRole",
           user_id AS "userId",
           replayed
    FROM sales_command.app_assign_project_reviewer_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.reviewerRole},
      ${input.userId},
      ${payloadCanonical}
    )
  `;
  return mapProjectReviewerAssignmentRow(rows[0]);
}

export async function executeProjectReviewerRevocationCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  reviewerRole: ProjectReviewerRole;
  userId: string;
  config: SalesCommandSigningConfig;
}): Promise<ProjectReviewerRevocationCommandResult> {
  const payloadCanonical = buildProjectReviewerPayload({
    operation: "PROJECT_REVIEWER_REVOKE",
    projectId: input.projectId,
    reviewerRole: input.reviewerRole,
    userId: input.userId,
  });
  const signed = signSalesActorClaim({
    operation: "PROJECT_REVIEWER_REVOKE",
    projectId: input.projectId,
    objectId: input.userId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<
    ProjectReviewerRevocationCommandRow[]
  >`
    SELECT outcome,
           assignment_id AS "assignmentId",
           project_id AS "projectId",
           reviewer_role AS "reviewerRole",
           user_id AS "userId",
           revoked,
           replayed
    FROM sales_command.app_revoke_project_reviewer_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.reviewerRole},
      ${input.userId},
      ${payloadCanonical}
    )
  `;
  return mapProjectReviewerRevocationRow(rows[0]);
}

export async function executeQuoteDraftSaveCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  data: QuoteDraftSaveInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteDraftSaveCommandResult> {
  const lines = normalizeQuoteDraftLines(input.data.lines);
  calculateQuoteDraftTotals(lines);
  const customerFacingNote =
    input.data.customerFacingNote?.trim() || null;
  const payloadCanonical = buildQuoteDraftSavePayload({
    projectId: input.projectId,
    handoffId: input.handoffId,
    scope: input.data.scope,
    lines,
    customerFacingNote,
    selectedProductId: input.data.selectedProductId ?? null,
  });
  const signed = signSalesActorClaim({
    operation: "QUOTE_DRAFT_SAVE",
    projectId: input.projectId,
    objectId: input.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<QuoteDraftSaveCommandRow[]>`
    SELECT outcome,
           draft_id AS "draftId",
           version_id AS "versionId",
           version,
           status,
           replayed
    FROM sales_command.app_sales_save_quote_draft_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.handoffId},
      ${input.data.scope},
      ${JSON.stringify(lines)}::jsonb,
      ${input.data.selectedProductId ?? null},
      ${payloadCanonical},
      ${customerFacingNote}::text
    )
  `;
  return mapQuoteDraftSaveRow(rows[0]);
}

export async function executeQuoteDraftSubmitCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  versionId: string;
  config: SalesCommandSigningConfig;
}): Promise<QuoteDraftSubmitCommandResult> {
  const payloadCanonical = buildQuoteDraftSubmitPayload({
    projectId: input.projectId,
    handoffId: input.handoffId,
    versionId: input.versionId,
  });
  const signed = signSalesActorClaim({
    operation: "QUOTE_DRAFT_SUBMIT",
    projectId: input.projectId,
    objectId: input.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<QuoteDraftSubmitCommandRow[]>`
    SELECT outcome,
           draft_id AS "draftId",
           version_id AS "versionId",
           version,
           status,
           replayed
    FROM sales_command.app_sales_submit_quote_draft_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.handoffId},
      ${input.versionId},
      ${payloadCanonical}
    )
  `;
  return mapQuoteDraftSubmitRow(rows[0]);
}

export async function executeQuoteReviewCommand(input: {
  identity: SalesCommandIdentity;
  data: QuoteReviewInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteReviewCommandResult> {
  const reason = input.data.reason?.trim() || null;
  const payloadCanonical = buildQuoteReviewPayload({
    projectId: input.data.projectId,
    versionId: input.data.versionId,
    decision: input.data.decision,
    reason,
  });
  const signed = signSalesActorClaim({
    operation: "QUOTE_REVIEW",
    projectId: input.data.projectId,
    objectId: input.data.versionId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<QuoteReviewCommandRow[]>`
    SELECT outcome,
           draft_id AS "draftId",
           version_id AS "versionId",
           version,
           status,
           decision,
           reason,
           replayed
    FROM sales_command.app_sales_review_quote_draft_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.data.projectId},
      ${input.data.versionId},
      ${input.data.decision},
      ${reason},
      ${payloadCanonical}
    )
  `;
  return mapQuoteReviewRow(rows[0]);
}

function parseQuoteSelectedConfiguration(
  input: unknown,
  receiptCode:
    | "QUOTE_COMMAND_RECEIPT_INVALID"
    | "QUOTE_REVIEW_RECEIPT_INVALID"
    | "QUOTE_PUBLICATION_RECEIPT_INVALID"
    | "QUOTE_CONFIRMATION_READ_INVALID"
    | "CONTRACT_PREPARATION_REVIEW_READ_INVALID" =
    "QUOTE_COMMAND_RECEIPT_INVALID",
): QuoteSelectedConfiguration | null {
  if (input === null || input === undefined) {
    return null;
  }
  if (
    typeof input !== "object" ||
    Array.isArray(input)
  ) {
    throw new AppError(
      receiptCode,
      "报价采用配置回执结构无效。",
      503,
    );
  }
  const value = input as Record<string, unknown>;
  const configurationCode =
    value.configurationCode === null ||
    value.configurationCode === undefined
      ? null
      : typeof value.configurationCode === "string"
        ? value.configurationCode.trim() || null
        : undefined;
  if (
    typeof value.productId !== "string" ||
    value.productId.trim() === "" ||
    typeof value.specificationVersion !== "number" ||
    !Number.isInteger(value.specificationVersion) ||
    value.specificationVersion <= 0 ||
    typeof value.brand !== "string" ||
    value.brand.trim() === "" ||
    typeof value.modelCode !== "string" ||
    value.modelCode.trim() === "" ||
    configurationCode === undefined
  ) {
    throw new AppError(
      receiptCode,
      "报价采用配置回执字段不完整。",
      503,
    );
  }
  return {
    productId: value.productId.trim(),
    specificationVersion: value.specificationVersion,
    brand: value.brand.trim(),
    modelCode: value.modelCode.trim(),
    configurationCode,
  };
}

function parseQuoteVersionLines(
  input: unknown,
  receiptCode:
    | "QUOTE_COMMAND_RECEIPT_INVALID"
    | "QUOTE_REVIEW_RECEIPT_INVALID"
    | "QUOTE_PUBLICATION_RECEIPT_INVALID"
    | "QUOTE_CONFIRMATION_READ_INVALID"
    | "CONTRACT_PREPARATION_REVIEW_READ_INVALID",
  message: string,
): QuoteVersionLine[] {
  if (!Array.isArray(input)) {
    throw new AppError(receiptCode, message, 503);
  }
  return input.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new AppError(receiptCode, message, 503);
    }
    const line = entry as Record<string, unknown>;
    const category =
      line.category === "EQUIPMENT" ||
      line.category === "INSTALLATION" ||
      line.category === "CIVIL_SHAFT" ||
      line.category === "TAX"
        ? line.category
        : null;
    if (
      category === null ||
      typeof line.description !== "string" ||
      typeof line.amountMinor !== "number" ||
      typeof line.sortOrder !== "number"
    ) {
      throw new AppError(receiptCode, message, 503);
    }
    return {
      category,
      description: line.description,
      amountMinor: line.amountMinor,
      sortOrder: line.sortOrder,
    };
  });
}

function parseQuoteRevisionRecord(
  input: unknown,
  receiptCode:
    | "QUOTE_COMMAND_RECEIPT_INVALID"
    | "QUOTE_REVIEW_RECEIPT_INVALID"
    | "QUOTE_PUBLICATION_RECEIPT_INVALID",
): QuoteRevisionRecord | null {
  if (input === null || input === undefined) {
    return null;
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new AppError(
      receiptCode,
      "报价修订依据回执结构无效。",
      503,
    );
  }
  const revision = input as Record<string, unknown>;
  if (
    typeof revision.id !== "string" ||
    typeof revision.sourcePublicationId !== "string" ||
    typeof revision.sourceVersionId !== "string" ||
    typeof revision.sourceResponseId !== "string"
  ) {
    throw new AppError(
      receiptCode,
      "报价修订依据回执字段不完整。",
      503,
    );
  }
  return {
    id: revision.id,
    sourcePublicationId: revision.sourcePublicationId,
    sourceVersionId: revision.sourceVersionId,
    sourceResponseId: revision.sourceResponseId,
  };
}

function parseQuoteRevisionSourceVersion(
  input: unknown,
  receiptCode:
    | "QUOTE_COMMAND_RECEIPT_INVALID"
    | "QUOTE_REVIEW_RECEIPT_INVALID"
    | "QUOTE_PUBLICATION_RECEIPT_INVALID",
): QuoteRevisionVersionSnapshot | null {
  if (input === null || input === undefined) {
    return null;
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new AppError(
      receiptCode,
      "报价修订来源版本回执结构无效。",
      503,
    );
  }
  const source = input as Record<string, unknown>;
  if (
    typeof source.id !== "string" ||
    typeof source.version !== "number" ||
    typeof source.scope !== "string" ||
    typeof source.totalAmountMinor !== "number" ||
    !Array.isArray(source.lines)
  ) {
    throw new AppError(
      receiptCode,
      "报价修订来源版本回执字段不完整。",
      503,
    );
  }
  return {
    id: source.id,
    version: source.version,
    scope: source.scope,
    totalAmountMinor: source.totalAmountMinor,
    selectedConfiguration: parseQuoteSelectedConfiguration(
      source.selectedConfiguration,
      receiptCode,
    ),
    lines: parseQuoteVersionLines(
      source.lines,
      receiptCode,
      "报价修订来源版本费用明细回执不完整。",
    ),
  };
}

function parseCustomerQuoteRevisionSourceVersion(
  input: unknown,
): CustomerQuoteRevisionSourceVersion | null {
  if (input === null || input === undefined) {
    return null;
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new AppError(
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
      "客户报价来源版本回执结构无效。",
      503,
    );
  }
  const source = input as Record<string, unknown>;
  if (
    typeof source.version !== "number" ||
    typeof source.scope !== "string" ||
    typeof source.totalAmountMinor !== "number" ||
    !Array.isArray(source.lines)
  ) {
    throw new AppError(
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
      "客户报价来源版本回执字段不完整。",
      503,
    );
  }
  return {
    version: source.version,
    scope: source.scope,
    totalAmountMinor: source.totalAmountMinor,
    selectedConfiguration: parseQuoteSelectedConfiguration(
      source.selectedConfiguration,
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
    ),
    lines: parseQuoteVersionLines(
      source.lines,
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
      "客户报价来源版本费用明细回执不完整。",
    ),
  };
}

function parseCustomerFacingNote(
  value: unknown,
  errorCode: string,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (
    typeof value !== "string" ||
    Array.from(value).length === 0 ||
    Array.from(value).length >
      QUOTE_CUSTOMER_FACING_NOTE_MAX_LENGTH ||
    value.trim().length === 0
  ) {
    throw new AppError(
      errorCode,
      "随报价发布给客户的说明无效。",
      503,
    );
  }
  return value;
}

function parsePendingQuoteReview(value: unknown): PendingQuoteReview {
  if (!value || typeof value !== "object") {
    throw new AppError(
      "QUOTE_REVIEW_RECEIPT_INVALID",
      "待审核报价回执结构无效。",
      503,
    );
  }
  const review = value as Record<string, unknown>;
  if (
    typeof review.draftId !== "string" ||
    typeof review.versionId !== "string" ||
    typeof review.version !== "number" ||
    typeof review.projectId !== "string" ||
    typeof review.projectName !== "string" ||
    typeof review.handoffId !== "string" ||
    typeof review.requirementId !== "string" ||
    typeof review.requirementVersion !== "number" ||
    typeof review.selectionRunId !== "string" ||
    typeof review.salesUserId !== "string" ||
    typeof review.salesName !== "string" ||
    typeof review.scope !== "string" ||
    typeof review.subtotalAmountMinor !== "number" ||
    typeof review.taxAmountMinor !== "number" ||
    typeof review.totalAmountMinor !== "number" ||
    typeof review.submittedAt !== "string" ||
    !Array.isArray(review.lines)
  ) {
    throw new AppError(
      "QUOTE_REVIEW_RECEIPT_INVALID",
      "待审核报价回执字段不完整。",
      503,
    );
  }
  const revision = parseQuoteRevisionRecord(
    review.revision,
    "QUOTE_REVIEW_RECEIPT_INVALID",
  );
  const parsedSourceVersion = parseQuoteRevisionSourceVersion(
    review.revisionSourceVersion,
    "QUOTE_REVIEW_RECEIPT_INVALID",
  );
  const revisionSourceVersion =
    revision &&
    parsedSourceVersion &&
    parsedSourceVersion.id === revision.sourceVersionId
      ? parsedSourceVersion
      : null;
  const customerFacingNote = parseCustomerFacingNote(
    review.customerFacingNote,
    "QUOTE_REVIEW_RECEIPT_INVALID",
  );
  return {
    draftId: review.draftId,
    versionId: review.versionId,
    version: review.version,
    projectId: review.projectId,
    projectName: review.projectName,
    handoffId: review.handoffId,
    requirementId: review.requirementId,
    requirementVersion: review.requirementVersion,
    selectionRunId: review.selectionRunId,
    salesUserId: review.salesUserId,
    salesName: review.salesName,
    scope: review.scope,
    customerFacingNote,
    subtotalAmountMinor: review.subtotalAmountMinor,
    taxAmountMinor: review.taxAmountMinor,
    totalAmountMinor: review.totalAmountMinor,
    selectedConfiguration: parseQuoteSelectedConfiguration(
      review.selectedConfiguration,
      "QUOTE_REVIEW_RECEIPT_INVALID",
    ),
    revision,
    revisionSourceVersion,
    submittedAt: new Date(review.submittedAt),
    lines: review.lines.map((entry) => {
      const line = entry as Record<string, unknown>;
      if (
        typeof line.category !== "string" ||
        ![
          "EQUIPMENT",
          "INSTALLATION",
          "CIVIL_SHAFT",
          "TAX",
        ].includes(line.category) ||
        typeof line.description !== "string" ||
        typeof line.amountMinor !== "number" ||
        typeof line.sortOrder !== "number"
      ) {
        throw new AppError(
          "QUOTE_REVIEW_RECEIPT_INVALID",
          "待审核报价明细回执不完整。",
          503,
        );
      }
      return {
        category: line.category as
          | "EQUIPMENT"
          | "INSTALLATION"
          | "CIVIL_SHAFT"
          | "TAX",
        description: line.description,
        amountMinor: line.amountMinor,
        sortOrder: line.sortOrder,
      };
    }),
  };
}

export async function executeQuoteReviewListCommand(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<PendingQuoteReview[]> {
  const payloadCanonical = [
    canonicalFieldV2("QUOTE_REVIEW_LIST"),
    canonicalFieldV2(null),
    canonicalFieldV2("QUOTE_REVIEW_LIST"),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "QUOTE_REVIEW_LIST",
    projectId: null,
    objectId: "QUOTE_REVIEW_LIST",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
    SELECT outcome,payload
    FROM sales_command.app_list_quote_reviews_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${payloadCanonical}
    )
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "QUOTE_REVIEW_RESULT_UNKNOWN",
      "报价审核列表没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  if (!row.payload || typeof row.payload !== "object") {
    throw new AppError(
      "QUOTE_REVIEW_RECEIPT_INVALID",
      "报价审核列表回执不完整。",
      503,
    );
  }
  const payload = row.payload as {
    pending?: unknown;
  };
  if (!Array.isArray(payload.pending)) {
    throw new AppError(
      "QUOTE_REVIEW_RECEIPT_INVALID",
      "报价审核列表回执不完整。",
      503,
    );
  }
  return payload.pending.map(parsePendingQuoteReview);
}

export async function executeCustomerQuotePendingListCommand(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<string[]> {
  const payloadCanonical = buildCustomerQuotePendingListPayload();
  const signed = signSalesActorClaim({
    operation: "CUSTOMER_QUOTE_PENDING_LIST",
    projectId: null,
    objectId: "CUSTOMER_QUOTE_PENDING_LIST",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_list_customer_quote_pending_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isCustomerQuotePendingListCommandUnavailable(error)) {
      customerQuotePendingListCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "CUSTOMER_QUOTE_PENDING_LIST_RESULT_UNKNOWN",
      "项目列表报价提示读取没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  if (!row.payload || typeof row.payload !== "object") {
    throw new AppError(
      "CUSTOMER_QUOTE_PENDING_LIST_RECEIPT_INVALID",
      "项目列表报价提示回执不完整。",
      503,
    );
  }
  const payload = row.payload as { projectIds?: unknown };
  if (!Array.isArray(payload.projectIds)) {
    throw new AppError(
      "CUSTOMER_QUOTE_PENDING_LIST_RECEIPT_INVALID",
      "项目列表报价提示回执不完整。",
      503,
    );
  }
  const projectIds = new Set<string>();
  for (const projectId of payload.projectIds) {
    if (
      typeof projectId !== "string" ||
      !IDENTIFIER_PATTERN.test(projectId)
    ) {
      throw new AppError(
        "CUSTOMER_QUOTE_PENDING_LIST_RECEIPT_INVALID",
        "项目列表报价提示回执包含无效项目编号。",
        503,
      );
    }
    projectIds.add(projectId);
  }
  return [...projectIds].sort();
}

export async function executeQuotePublishCommand(input: {
  identity: SalesCommandIdentity;
  data: QuotePublishInput;
  config: SalesCommandSigningConfig;
}): Promise<QuotePublishCommandResult> {
  const payloadCanonical = buildQuotePublishPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "QUOTE_PUBLISH",
    projectId: input.data.projectId,
    objectId: input.data.versionId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: QuotePublishCommandRow[];
  try {
    rows = await prisma.$queryRaw<QuotePublishCommandRow[]>`
      SELECT outcome,
             publication_id AS "publicationId",
             version_id AS "versionId",
             version,
             valid_until AS "validUntil",
             replayed
      FROM sales_command.app_sales_publish_quote_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.versionId},
        ${input.data.validUntil},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isQuotePublicationCommandUnavailable(error)) {
      quotePublicationCommandUnavailable();
    }
    throw error;
  }
  return mapQuotePublishRow(rows[0]);
}

export async function executeQuoteRevisionCreateCommand(input: {
  identity: SalesCommandIdentity;
  data: QuoteRevisionCreateInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteRevisionCreateCommandResult> {
  const payloadCanonical = buildQuoteRevisionCreatePayload(input.data);
  const signed = signSalesActorClaim({
    operation: "QUOTE_REVISION_CREATE",
    projectId: input.data.projectId,
    objectId: input.data.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: QuoteRevisionCreateCommandRow[];
  try {
    rows = await prisma.$queryRaw<QuoteRevisionCreateCommandRow[]>`
      SELECT outcome,
             revision_id AS "revisionId",
             draft_id AS "draftId",
             version_id AS "versionId",
             version,
             status,
             replayed
      FROM sales_command.app_sales_create_quote_revision_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.quoteResponseId},
        ${input.data.quotePublicationId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isQuoteRevisionCommandUnavailable(error)) {
      quoteRevisionCommandUnavailable();
    }
    throw error;
  }
  return mapQuoteRevisionCreateRow(rows[0]);
}

function parseQuoteResponseAdjustmentNote(
  value: unknown,
  responseType: QuoteResponseType,
  errorCode:
    | "QUOTE_RESPONSE_RECEIPT_INVALID"
    | "QUOTE_RESPONSE_READ_INVALID",
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (
    typeof value !== "string" ||
    Array.from(value).length === 0 ||
    Array.from(value).length >
      QUOTE_RESPONSE_ADJUSTMENT_NOTE_MAX_LENGTH ||
    value.trim().length === 0 ||
    responseType !== "ADJUSTMENT_REQUESTED"
  ) {
    throw new AppError(
      errorCode,
      "客户报价调整说明无效。",
      503,
    );
  }
  return value;
}

export function mapQuoteResponseRow(
  row: QuoteResponseCommandRow | undefined,
): QuoteResponseCommandResult {
  if (!row) {
    throw new AppError(
      "QUOTE_RESPONSE_RESULT_UNKNOWN",
      "客户报价回应命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  const responseType = quoteResponseTypeSchema.safeParse(row.responseType);
  if (
    typeof row.responseId !== "string" ||
    typeof row.publicationId !== "string" ||
    typeof row.version !== "number" ||
    !responseType.success ||
    !(row.createdAt instanceof Date)
  ) {
    throw new AppError(
      "QUOTE_RESPONSE_RECEIPT_INVALID",
      "客户报价回应命令回执不完整。",
      503,
    );
  }
  const adjustmentNote = parseQuoteResponseAdjustmentNote(
    row.adjustmentNote,
    responseType.data,
    "QUOTE_RESPONSE_RECEIPT_INVALID",
  );
  return {
    outcome: "OK",
    responseId: row.responseId,
    publicationId: row.publicationId,
    version: row.version,
    responseType: responseType.data,
    adjustmentNote,
    createdAt: row.createdAt,
    replayed: row.replayed,
  };
}

export async function executeCreateQuoteResponseCommand(input: {
  identity: SalesCommandIdentity;
  data: QuoteResponseInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteResponseCommandResult> {
  const payloadCanonical = buildQuoteResponsePayload(input.data);
  const signed = signSalesActorClaim({
    operation: "QUOTE_RESPONSE_CREATE",
    projectId: input.data.projectId,
    objectId: input.data.publicationId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: QuoteResponseCommandRow[];
  try {
    rows = await prisma.$queryRaw<QuoteResponseCommandRow[]>`
      SELECT outcome,
             response_id AS "responseId",
             publication_id AS "publicationId",
             version,
             response_type AS "responseType",
             adjustment_note AS "adjustmentNote",
             created_at AS "createdAt",
             replayed
      FROM sales_command.app_create_customer_quote_response_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.publicationId},
        ${input.data.responseType},
        ${payloadCanonical},
        ${input.data.adjustmentNote ?? null}::text
      )
    `;
  } catch (error) {
    if (isQuoteResponseCommandUnavailable(error)) {
      quoteResponseCommandUnavailable();
    }
    throw error;
  }
  return mapQuoteResponseRow(rows[0]);
}

function parseSalesQuoteResponse(
  value: unknown,
): SalesQuoteResponseRecord {
  if (!value || typeof value !== "object") {
    throw new AppError(
      "QUOTE_RESPONSE_READ_INVALID",
      "销售报价回应回执结构无效。",
      503,
    );
  }
  const response = value as Record<string, unknown>;
  const responseType = quoteResponseTypeSchema.safeParse(response.responseType);
  if (
    typeof response.responseId !== "string" ||
    typeof response.projectId !== "string" ||
    typeof response.projectName !== "string" ||
    typeof response.handoffId !== "string" ||
    typeof response.publicationId !== "string" ||
    typeof response.versionId !== "string" ||
    typeof response.version !== "number" ||
    !responseType.success ||
    typeof response.createdAt !== "string" ||
    typeof response.contextState !== "string"
  ) {
    throw new AppError(
      "QUOTE_RESPONSE_READ_INVALID",
      "销售报价回应回执字段不完整。",
      503,
    );
  }
  const handlingState =
    response.handlingState === undefined
      ? "PENDING"
      : response.handlingState;
  if (handlingState !== "PENDING" && handlingState !== "HANDLED") {
    throw new AppError(
      "QUOTE_RESPONSE_READ_INVALID",
      "销售报价回应处理状态无效。",
      503,
    );
  }
  if (
    response.handlingNoteId !== undefined &&
    response.handlingNoteId !== null &&
    typeof response.handlingNoteId !== "string"
  ) {
    throw new AppError(
      "QUOTE_RESPONSE_READ_INVALID",
      "销售报价回应跟进编号无效。",
      503,
    );
  }
  if (
    response.handledAt !== undefined &&
    response.handledAt !== null &&
    typeof response.handledAt !== "string"
  ) {
    throw new AppError(
      "QUOTE_RESPONSE_READ_INVALID",
      "销售报价回应处理时间无效。",
      503,
    );
  }
  const adjustmentNote = parseQuoteResponseAdjustmentNote(
    response.adjustmentNote,
    responseType.data,
    "QUOTE_RESPONSE_READ_INVALID",
  );
  return {
    responseId: response.responseId,
    projectId: response.projectId,
    projectName: response.projectName,
    handoffId: response.handoffId,
    publicationId: response.publicationId,
    versionId: response.versionId,
    version: response.version,
    responseType: responseType.data,
    adjustmentNote,
    createdAt: new Date(response.createdAt),
    contextState: response.contextState,
    handlingState,
    handlingNoteId:
      typeof response.handlingNoteId === "string"
        ? response.handlingNoteId
        : null,
    handledAt:
      typeof response.handledAt === "string"
        ? new Date(response.handledAt)
        : null,
  };
}

export async function executeSalesQuoteResponseListCommand(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<SalesQuoteResponseRecord[]> {
  const payloadCanonical = [
    canonicalFieldV2("SALES_QUOTE_RESPONSE_LIST"),
    canonicalFieldV2(null),
    canonicalFieldV2("SALES_QUOTE_RESPONSE_LIST"),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "SALES_QUOTE_RESPONSE_LIST",
    projectId: null,
    objectId: "SALES_QUOTE_RESPONSE_LIST",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_list_sales_quote_responses_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isQuoteResponseCommandUnavailable(error)) {
      quoteResponseCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "QUOTE_RESPONSE_LIST_RESULT_UNKNOWN",
      "销售报价回应列表没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  if (!row.payload || typeof row.payload !== "object") {
    throw new AppError(
      "QUOTE_RESPONSE_LIST_INVALID",
      "销售报价回应列表回执不完整。",
      503,
    );
  }
  const payload = row.payload as { responses?: unknown };
  if (!Array.isArray(payload.responses)) {
    throw new AppError(
      "QUOTE_RESPONSE_LIST_INVALID",
      "销售报价回应列表回执不完整。",
      503,
    );
  }
  return payload.responses.map(parseSalesQuoteResponse);
}

export function mapQuoteConfirmationRow(
  row: QuoteConfirmationCommandRow | undefined,
): QuoteConfirmationCommandResult {
  if (!row) {
    throw new AppError(
      "QUOTE_CONFIRMATION_RESULT_UNKNOWN",
      "客户报价确认命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  if (
    typeof row.confirmationId !== "string" ||
    typeof row.publicationId !== "string" ||
    typeof row.versionId !== "string" ||
    typeof row.version !== "number" ||
    !Number.isSafeInteger(row.version) ||
    row.version <= 0 ||
    !(row.createdAt instanceof Date) ||
    typeof row.replayed !== "boolean"
  ) {
    throw new AppError(
      "QUOTE_CONFIRMATION_RECEIPT_INVALID",
      "客户报价确认命令回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    confirmationId: row.confirmationId,
    publicationId: row.publicationId,
    versionId: row.versionId,
    version: row.version,
    createdAt: row.createdAt,
    replayed: row.replayed,
  };
}

export async function executeCreateQuoteConfirmationCommand(input: {
  identity: SalesCommandIdentity;
  data: QuoteConfirmationCreateInput;
  config: SalesCommandSigningConfig;
}): Promise<QuoteConfirmationCommandResult> {
  const payloadCanonical = buildQuoteConfirmationPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "QUOTE_CONFIRMATION_CREATE",
    projectId: input.data.projectId,
    objectId: input.data.publicationId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: QuoteConfirmationCommandRow[];
  try {
    rows = await prisma.$queryRaw<QuoteConfirmationCommandRow[]>`
      SELECT outcome,
             confirmation_id AS "confirmationId",
             publication_id AS "publicationId",
             version_id AS "versionId",
             version,
             created_at AS "createdAt",
             replayed
      FROM sales_command.app_create_customer_quote_confirmation_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.publicationId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isQuoteConfirmationCommandUnavailable(error)) {
      quoteConfirmationCommandUnavailable();
    }
    throw error;
  }
  return mapQuoteConfirmationRow(rows[0]);
}

function parseCustomerQuoteConfirmation(
  value: unknown,
  publicationId: string,
): CustomerQuoteConfirmation | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError(
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
      "客户报价确认记录结构无效。",
      503,
    );
  }
  const confirmation = value as Record<string, unknown>;
  const createdAt =
    typeof confirmation.createdAt === "string"
      ? new Date(confirmation.createdAt)
      : null;
  if (
    typeof confirmation.id !== "string" ||
    confirmation.publicationId !== publicationId ||
    typeof confirmation.versionId !== "string" ||
    !createdAt ||
    !Number.isFinite(createdAt.getTime())
  ) {
    throw new AppError(
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
      "客户报价确认记录字段不完整。",
      503,
    );
  }
  return {
    id: confirmation.id,
    publicationId: confirmation.publicationId,
    versionId: confirmation.versionId,
    createdAt,
  };
}

function parseContractPreparationReviewSubmission(
  value: unknown,
): ContractPreparationReviewSubmission {
  function invalid(message: string): never {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_READ_INVALID",
      message,
      503,
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    invalid("合同准备复核记录结构无效。");
  }
  const submission = value as Record<string, unknown>;
  const readString = (input: unknown, message: string): string => {
    if (typeof input !== "string" || input.trim().length === 0) {
      return invalid(message);
    }
    return input;
  };
  const readNullableString = (
    input: unknown,
    message: string,
  ): string | null => {
    if (input === null || input === undefined) {
      return null;
    }
    return readString(input, message);
  };
  const readDate = (input: unknown, message: string): Date => {
    if (typeof input !== "string") {
      return invalid(message);
    }
    const parsed = new Date(input);
    if (!Number.isFinite(parsed.getTime())) {
      return invalid(message);
    }
    return parsed;
  };
  const readOptionalDate = (
    input: unknown,
    message: string,
  ): Date | null =>
    input === null || input === undefined
      ? null
      : readDate(input, message);

  const submissionId = readString(
    submission.submissionId,
    "合同准备复核提交编号无效。",
  );
  const projectId = readString(
    submission.projectId,
    "合同准备复核项目无效。",
  );
  const projectName = readString(
    submission.projectName,
    "合同准备复核项目名称无效。",
  );
  const handoffId = readString(
    submission.handoffId,
    "合同准备复核交接编号无效。",
  );
  const preparationId = readString(
    submission.preparationId,
    "合同准备复核草稿编号无效。",
  );
  const confirmationId = readString(
    submission.confirmationId,
    "合同准备复核确认编号无效。",
  );
  const publicationId = readString(
    submission.publicationId,
    "合同准备复核发布编号无效。",
  );
  const versionId = readString(
    submission.versionId,
    "合同准备复核报价版本无效。",
  );
  const requirementId = readString(
    submission.requirementId,
    "合同准备复核需求编号无效。",
  );
  const selectionRunId = readString(
    submission.selectionRunId,
    "合同准备复核选型编号无效。",
  );
  const submittedById = readString(
    submission.submittedById,
    "合同准备复核提交人无效。",
  );
  const submittedByName = readString(
    submission.submittedByName,
    "合同准备复核提交人姓名无效。",
  );
  const quotationVersion = submission.quotationVersion;
  if (
    typeof quotationVersion !== "number" ||
    !Number.isSafeInteger(quotationVersion) ||
    quotationVersion <= 0
  ) {
    invalid("合同准备复核报价版本无效。");
  }
  const createdAt = readDate(
    submission.createdAt,
    "合同准备复核提交时间无效。",
  );
  const confirmedAt = readOptionalDate(
    submission.confirmedAt,
    "合同准备复核客户确认时间无效。",
  );
  const decision =
    submission.decision === null || submission.decision === undefined
      ? null
      : submission.decision === "APPROVED" ||
          submission.decision === "RETURNED"
        ? submission.decision
        : invalid("合同准备复核决定无效。");
  const decisionReasonRaw =
    submission.decisionReason === null ||
    submission.decisionReason === undefined
      ? null
      : readString(
          submission.decisionReason,
          "合同准备复核原因无效。",
        );
  if (
    decisionReasonRaw !== null &&
    Array.from(decisionReasonRaw).length > 4_000
  ) {
    invalid("合同准备复核原因过长。");
  }
  const decidedAt = readOptionalDate(
    submission.decidedAt,
    "合同准备复核决定时间无效。",
  );
  const reviewerUserId = readNullableString(
    submission.reviewerUserId,
    "合同准备复核员编号无效。",
  );
  const reviewerName = readNullableString(
    submission.reviewerName,
    "合同准备复核员姓名无效。",
  );
  if (decision === null) {
    if (
      decisionReasonRaw !== null ||
      decidedAt !== null ||
      reviewerUserId !== null ||
      reviewerName !== null
    ) {
      invalid("未决定的合同准备复核不能包含复核决定信息。");
    }
  } else {
    if (decidedAt === null || reviewerUserId === null || reviewerName === null) {
      invalid("已决定的合同准备复核缺少决定信息。");
    }
    if (decision === "RETURNED" && decisionReasonRaw === null) {
      invalid("退回合同准备复核必须包含原因。");
    }
  }
  const contextState =
    submission.contextState === "CURRENT" ||
    submission.contextState === "HISTORICAL" ||
    submission.contextState === "CLOSED"
      ? submission.contextState
      : invalid("合同准备复核上下文状态无效。");
  const checklistState =
    submission.checklistState === "MATCHED" ||
    submission.checklistState === "CHANGED"
      ? submission.checklistState
      : invalid("合同准备复核清单状态无效。");
  const selfReview = submission.selfReview;
  if (typeof selfReview !== "boolean") {
    invalid("合同准备复核自己提交标记无效。");
  }
  if (
    !submission.quoteSnapshot ||
    typeof submission.quoteSnapshot !== "object" ||
    Array.isArray(submission.quoteSnapshot)
  ) {
    invalid("合同准备复核报价快照无效。");
  }
  const quoteSnapshotInput = submission.quoteSnapshot as Record<
    string,
    unknown
  >;
  const snapshotConfirmationId = readString(
    quoteSnapshotInput.confirmationId,
    "合同准备复核报价快照确认编号无效。",
  );
  const snapshotPublicationId = readString(
    quoteSnapshotInput.publicationId,
    "合同准备复核报价快照发布编号无效。",
  );
  const snapshotVersionId = readString(
    quoteSnapshotInput.versionId,
    "合同准备复核报价快照版本编号无效。",
  );
  if (
    snapshotConfirmationId !== confirmationId ||
    snapshotPublicationId !== publicationId ||
    snapshotVersionId !== versionId ||
    quoteSnapshotInput.quotationVersion !== quotationVersion
  ) {
    invalid("合同准备复核报价快照绑定不一致。");
  }
  const snapshotScope = readString(
    quoteSnapshotInput.scope,
    "合同准备复核报价范围无效。",
  );
  const snapshotCurrency = readString(
    quoteSnapshotInput.currency,
    "合同准备复核报价币种无效。",
  );
  const subtotalAmountMinor = quoteSnapshotInput.subtotalAmountMinor;
  const taxAmountMinor = quoteSnapshotInput.taxAmountMinor;
  const totalAmountMinor = quoteSnapshotInput.totalAmountMinor;
  if (
    typeof subtotalAmountMinor !== "number" ||
    !Number.isSafeInteger(subtotalAmountMinor) ||
    subtotalAmountMinor < 0 ||
    typeof taxAmountMinor !== "number" ||
    !Number.isSafeInteger(taxAmountMinor) ||
    taxAmountMinor < 0 ||
    typeof totalAmountMinor !== "number" ||
    !Number.isSafeInteger(totalAmountMinor) ||
    totalAmountMinor !== subtotalAmountMinor + taxAmountMinor
  ) {
    invalid("合同准备复核报价快照金额无效。");
  }
  const customerFacingNote = parseCustomerFacingNote(
    quoteSnapshotInput.customerFacingNote,
    "CONTRACT_PREPARATION_REVIEW_READ_INVALID",
  );
  const selectedConfiguration = parseQuoteSelectedConfiguration(
    quoteSnapshotInput.selectedConfiguration,
    "CONTRACT_PREPARATION_REVIEW_READ_INVALID",
  );
  if (!Array.isArray(quoteSnapshotInput.lines)) {
    invalid("合同准备复核报价快照费用明细无效。");
  }
  const lines = parseQuoteVersionLines(
    quoteSnapshotInput.lines,
    "CONTRACT_PREPARATION_REVIEW_READ_INVALID",
    "合同准备复核报价快照费用明细无效。",
  );
  const rawChecklistSnapshot = submission.checklistSnapshot;
  if (
    !Array.isArray(rawChecklistSnapshot) ||
    rawChecklistSnapshot.length === 0
  ) {
    invalid("合同准备复核清单快照无效。");
  }
  const checklistSnapshot = rawChecklistSnapshot.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return invalid("合同准备复核清单项快照无效。");
    }
    const item = entry as Record<string, unknown>;
    const itemId = readString(
      item.itemId,
      "合同准备复核清单项编号无效。",
    );
    const label = readString(
      item.label,
      "合同准备复核清单项名称无效。",
    );
    const sortOrder = item.sortOrder;
    if (
      typeof sortOrder !== "number" ||
      !Number.isSafeInteger(sortOrder) ||
      sortOrder <= 0
    ) {
      return invalid("合同准备复核清单项顺序无效。");
    }
    const latestFollowupId = readString(
      item.latestFollowupId,
      "合同准备复核清单项跟进记录无效。",
    );
    const status: "PENDING" | "VERIFIED" =
      item.status === "PENDING" || item.status === "VERIFIED"
        ? item.status
        : invalid("合同准备复核清单项状态无效。");
    const internalNoteRaw =
      item.internalNote === null || item.internalNote === undefined
        ? null
        : readString(
            item.internalNote,
            "合同准备复核清单项内部说明无效。",
          );
    if (
      internalNoteRaw !== null &&
      Array.from(internalNoteRaw).length > 4_000
    ) {
      invalid("合同准备复核清单项内部说明过长。");
    }
    const updatedAt = readDate(
      item.updatedAt,
      "合同准备复核清单项时间无效。",
    );
    const updatedByName = readString(
      item.updatedByName,
      "合同准备复核清单项操作人无效。",
    );
    return {
      itemId,
      label,
      sortOrder,
      latestFollowupId,
      status,
      internalNote: internalNoteRaw,
      updatedAt,
      updatedByName,
    };
  });
  return {
    submissionId,
    projectId,
    projectName,
    handoffId,
    preparationId,
    confirmationId,
    publicationId,
    versionId,
    requirementId,
    selectionRunId,
    submittedById,
    submittedByName,
    quotationVersion,
    quoteSnapshot: {
      confirmationId: snapshotConfirmationId,
      publicationId: snapshotPublicationId,
      versionId: snapshotVersionId,
      quotationVersion,
      scope: snapshotScope,
      currency: snapshotCurrency,
      subtotalAmountMinor,
      taxAmountMinor,
      totalAmountMinor,
      customerFacingNote,
      selectedConfiguration,
      lines,
    },
    checklistSnapshot,
    createdAt,
    confirmedAt,
    decision,
    decisionReason: decisionReasonRaw,
    decidedAt,
    reviewerUserId,
    reviewerName,
    contextState,
    checklistState,
    selfReview,
  };
}

function parseContractPreparationSnapshot(
  value: unknown,
): ContractPreparationDraftSnapshot | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError(
      "QUOTE_CONFIRMATION_READ_INVALID",
      "合同准备草稿结构无效。",
      503,
    );
  }
  const snapshot = value as Record<string, unknown>;
  const createdAt =
    typeof snapshot.createdAt === "string"
      ? new Date(snapshot.createdAt)
      : null;
  if (
    typeof snapshot.id !== "string" ||
    !createdAt ||
    !Number.isFinite(createdAt.getTime()) ||
    typeof snapshot.quotationVersion !== "number" ||
    !Number.isSafeInteger(snapshot.quotationVersion) ||
    snapshot.quotationVersion <= 0 ||
    typeof snapshot.scope !== "string" ||
    typeof snapshot.currency !== "string" ||
    typeof snapshot.subtotalAmountMinor !== "number" ||
    !Number.isSafeInteger(snapshot.subtotalAmountMinor) ||
    snapshot.subtotalAmountMinor < 0 ||
    typeof snapshot.taxAmountMinor !== "number" ||
    !Number.isSafeInteger(snapshot.taxAmountMinor) ||
    snapshot.taxAmountMinor < 0 ||
    typeof snapshot.totalAmountMinor !== "number" ||
    !Number.isSafeInteger(snapshot.totalAmountMinor) ||
    snapshot.totalAmountMinor !==
      snapshot.subtotalAmountMinor + snapshot.taxAmountMinor ||
    !Array.isArray(snapshot.lines) ||
    !Array.isArray(snapshot.pendingMaterials)
  ) {
    throw new AppError(
      "QUOTE_CONFIRMATION_READ_INVALID",
      "合同准备草稿字段不完整。",
      503,
    );
  }
  const pendingMaterials = snapshot.pendingMaterials.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new AppError(
        "QUOTE_CONFIRMATION_READ_INVALID",
        "合同准备待补资料结构无效。",
        503,
      );
    }
    const item = entry as Record<string, unknown>;
    const status: "PENDING" | "VERIFIED" | undefined =
      item.status === "PENDING" || item.status === "VERIFIED"
        ? item.status
        : item.status === undefined || item.status === null
          ? "PENDING"
          : undefined;
    const internalNote =
      item.internalNote === undefined || item.internalNote === null
        ? null
        : typeof item.internalNote === "string" &&
            item.internalNote.trim().length > 0 &&
            Array.from(item.internalNote).length <= 4000
          ? item.internalNote
          : undefined;
    const latestFollowupId =
      item.latestFollowupId === undefined || item.latestFollowupId === null
        ? null
        : typeof item.latestFollowupId === "string" &&
            item.latestFollowupId.trim().length > 0
          ? item.latestFollowupId
          : undefined;
    const updatedAt =
      item.updatedAt === undefined || item.updatedAt === null
        ? null
        : typeof item.updatedAt === "string"
          ? new Date(item.updatedAt)
          : undefined;
    const updatedByName =
      item.updatedByName === undefined || item.updatedByName === null
        ? null
        : typeof item.updatedByName === "string" &&
            item.updatedByName.trim().length > 0
          ? item.updatedByName
          : undefined;
    if (
      typeof item.id !== "string" ||
      typeof item.label !== "string" ||
      item.label.trim().length === 0 ||
      typeof item.sortOrder !== "number" ||
      !Number.isSafeInteger(item.sortOrder) ||
      item.sortOrder <= 0 ||
      status === undefined ||
      internalNote === undefined ||
      latestFollowupId === undefined ||
      updatedAt === undefined ||
      (updatedAt !== null &&
        !Number.isFinite(updatedAt.getTime())) ||
      updatedByName === undefined
    ) {
      throw new AppError(
        "QUOTE_CONFIRMATION_READ_INVALID",
        "合同准备待补资料字段不完整。",
        503,
      );
    }
    return {
      id: item.id,
      label: item.label,
      sortOrder: item.sortOrder,
      status,
      latestFollowupId,
      internalNote,
      updatedAt,
      updatedByName,
    };
  });
  const derivedVerifiedCount = pendingMaterials.filter(
    (item) => item.status === "VERIFIED",
  ).length;
  const reviewSubmissions =
    snapshot.reviewSubmissions === undefined ||
    snapshot.reviewSubmissions === null
      ? []
      : Array.isArray(snapshot.reviewSubmissions)
        ? snapshot.reviewSubmissions.map(
            parseContractPreparationReviewSubmission,
          )
        : undefined;
  if (reviewSubmissions === undefined) {
    throw new AppError(
      "QUOTE_CONFIRMATION_READ_INVALID",
      "合同准备复核记录字段不完整。",
      503,
    );
  }
  const derivedPendingCount =
    pendingMaterials.length - derivedVerifiedCount;
  const verifiedCount =
    snapshot.verifiedCount === undefined
      ? derivedVerifiedCount
      : typeof snapshot.verifiedCount === "number" &&
          Number.isSafeInteger(snapshot.verifiedCount) &&
          snapshot.verifiedCount >= 0
        ? snapshot.verifiedCount
        : undefined;
  const pendingCount =
    snapshot.pendingCount === undefined
      ? derivedPendingCount
      : typeof snapshot.pendingCount === "number" &&
          Number.isSafeInteger(snapshot.pendingCount) &&
          snapshot.pendingCount >= 0
        ? snapshot.pendingCount
        : undefined;
  const canUpdateProgress =
    snapshot.canUpdateProgress === undefined
      ? false
      : typeof snapshot.canUpdateProgress === "boolean"
        ? snapshot.canUpdateProgress
        : undefined;
  if (
    verifiedCount === undefined ||
    pendingCount === undefined ||
    canUpdateProgress === undefined ||
    verifiedCount + pendingCount !== pendingMaterials.length
  ) {
    throw new AppError(
      "QUOTE_CONFIRMATION_READ_INVALID",
      "合同准备清单进度字段不完整。",
      503,
    );
  }
  return {
    id: snapshot.id,
    createdAt,
    quotationVersion: snapshot.quotationVersion,
    scope: snapshot.scope,
    currency: snapshot.currency,
    subtotalAmountMinor: snapshot.subtotalAmountMinor,
    taxAmountMinor: snapshot.taxAmountMinor,
    totalAmountMinor: snapshot.totalAmountMinor,
    selectedConfiguration: parseQuoteSelectedConfiguration(
      snapshot.selectedConfiguration,
      "QUOTE_CONFIRMATION_READ_INVALID",
    ),
    lines: parseQuoteVersionLines(
      snapshot.lines,
      "QUOTE_CONFIRMATION_READ_INVALID",
      "合同准备费用快照回执不完整。",
    ),
    canUpdateProgress,
    verifiedCount,
    pendingCount,
    pendingMaterials,
    reviewSubmissions,
  };
}

function parseSalesQuoteConfirmation(
  value: unknown,
): SalesQuoteConfirmationRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError(
      "QUOTE_CONFIRMATION_READ_INVALID",
      "销售报价确认回执结构无效。",
      503,
    );
  }
  const confirmation = value as Record<string, unknown>;
  const createdAt =
    typeof confirmation.createdAt === "string"
      ? new Date(confirmation.createdAt)
      : null;
  const contextState =
    confirmation.contextState === "CURRENT" ||
    confirmation.contextState === "HISTORICAL"
      ? confirmation.contextState
      : null;
  const handoffStatus =
    confirmation.handoffStatus === undefined ||
    confirmation.handoffStatus === null
      ? null
      : confirmation.handoffStatus === "PENDING_FOLLOW_UP" ||
          confirmation.handoffStatus === "IN_FOLLOW_UP" ||
          confirmation.handoffStatus === "CUSTOMER_RESPONDED" ||
          confirmation.handoffStatus === "CLOSED"
        ? confirmation.handoffStatus
        : undefined;
  const canCreateContractPreparation =
    confirmation.canCreateContractPreparation === undefined
      ? false
      : typeof confirmation.canCreateContractPreparation === "boolean"
        ? confirmation.canCreateContractPreparation
        : undefined;
  if (
    typeof confirmation.confirmationId !== "string" ||
    typeof confirmation.projectId !== "string" ||
    typeof confirmation.projectName !== "string" ||
    typeof confirmation.handoffId !== "string" ||
    typeof confirmation.publicationId !== "string" ||
    typeof confirmation.versionId !== "string" ||
    typeof confirmation.version !== "number" ||
    !Number.isSafeInteger(confirmation.version) ||
    confirmation.version <= 0 ||
    typeof confirmation.scope !== "string" ||
    typeof confirmation.currency !== "string" ||
    typeof confirmation.subtotalAmountMinor !== "number" ||
    !Number.isSafeInteger(confirmation.subtotalAmountMinor) ||
    confirmation.subtotalAmountMinor < 0 ||
    typeof confirmation.taxAmountMinor !== "number" ||
    !Number.isSafeInteger(confirmation.taxAmountMinor) ||
    confirmation.taxAmountMinor < 0 ||
    typeof confirmation.totalAmountMinor !== "number" ||
    !Number.isSafeInteger(confirmation.totalAmountMinor) ||
    confirmation.totalAmountMinor !==
      confirmation.subtotalAmountMinor + confirmation.taxAmountMinor ||
    !createdAt ||
    !Number.isFinite(createdAt.getTime()) ||
    contextState === null ||
    handoffStatus === undefined ||
    canCreateContractPreparation === undefined
  ) {
    throw new AppError(
      "QUOTE_CONFIRMATION_READ_INVALID",
      "销售报价确认回执字段不完整。",
      503,
    );
  }
  return {
    confirmationId: confirmation.confirmationId,
    projectId: confirmation.projectId,
    projectName: confirmation.projectName,
    handoffId: confirmation.handoffId,
    publicationId: confirmation.publicationId,
    versionId: confirmation.versionId,
    version: confirmation.version,
    scope: confirmation.scope,
    currency: confirmation.currency,
    subtotalAmountMinor: confirmation.subtotalAmountMinor,
    taxAmountMinor: confirmation.taxAmountMinor,
    totalAmountMinor: confirmation.totalAmountMinor,
    selectedConfiguration: parseQuoteSelectedConfiguration(
      confirmation.selectedConfiguration,
      "QUOTE_CONFIRMATION_READ_INVALID",
    ),
    createdAt,
    contextState,
    handoffStatus,
    canCreateContractPreparation:
      canCreateContractPreparation &&
      contextState === "CURRENT" &&
      handoffStatus !== "CLOSED",
    contractPreparation: parseContractPreparationSnapshot(
      confirmation.contractPreparation,
    ),
  };
}

export async function executeSalesQuoteConfirmationListCommand(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<SalesQuoteConfirmationRecord[]> {
  const payloadCanonical = buildSalesQuoteConfirmationListPayload();
  const signed = signSalesActorClaim({
    operation: "SALES_QUOTE_CONFIRMATION_LIST",
    projectId: null,
    objectId: "SALES_QUOTE_CONFIRMATION_LIST",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_list_sales_quote_confirmations_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isQuoteConfirmationCommandUnavailable(error)) {
      quoteConfirmationCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "QUOTE_CONFIRMATION_LIST_RESULT_UNKNOWN",
      "销售报价确认列表没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  if (!row.payload || typeof row.payload !== "object") {
    throw new AppError(
      "QUOTE_CONFIRMATION_LIST_INVALID",
      "销售报价确认列表回执不完整。",
      503,
    );
  }
  const payload = row.payload as { confirmations?: unknown };
  if (!Array.isArray(payload.confirmations)) {
    throw new AppError(
      "QUOTE_CONFIRMATION_LIST_INVALID",
      "销售报价确认列表回执不完整。",
      503,
    );
  }
  return payload.confirmations.map(parseSalesQuoteConfirmation);
}

export function mapContractPreparationDraftCreateRow(
  row: ContractPreparationDraftCreateCommandRow | undefined,
): ContractPreparationDraftCreateCommandResult {
  if (!row) {
    throw new AppError(
      "CONTRACT_PREPARATION_RESULT_UNKNOWN",
      "合同准备草稿命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  if (
    typeof row.preparationId !== "string" ||
    typeof row.confirmationId !== "string" ||
    typeof row.publicationId !== "string" ||
    typeof row.versionId !== "string" ||
    typeof row.version !== "number" ||
    !Number.isSafeInteger(row.version) ||
    row.version <= 0 ||
    !(row.createdAt instanceof Date) ||
    typeof row.replayed !== "boolean"
  ) {
    throw new AppError(
      "CONTRACT_PREPARATION_RECEIPT_INVALID",
      "合同准备草稿命令回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    preparationId: row.preparationId,
    confirmationId: row.confirmationId,
    publicationId: row.publicationId,
    versionId: row.versionId,
    version: row.version,
    createdAt: row.createdAt,
    replayed: row.replayed,
  };
}

export async function executeContractPreparationDraftCreateCommand(input: {
  identity: SalesCommandIdentity;
  data: ContractPreparationDraftCreateInput;
  config: SalesCommandSigningConfig;
}): Promise<ContractPreparationDraftCreateCommandResult> {
  const payloadCanonical =
    buildContractPreparationDraftCreatePayload(input.data);
  const signed = signSalesActorClaim({
    operation: "CONTRACT_PREPARATION_CREATE",
    projectId: input.data.projectId,
    objectId: input.data.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: ContractPreparationDraftCreateCommandRow[];
  try {
    rows = await prisma.$queryRaw<ContractPreparationDraftCreateCommandRow[]>`
      SELECT outcome,
             preparation_id AS "preparationId",
             confirmation_id AS "confirmationId",
             publication_id AS "publicationId",
             version_id AS "versionId",
             version,
             created_at AS "createdAt",
             replayed
      FROM sales_command.app_sales_create_contract_preparation_draft_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.quoteConfirmationId},
        ${input.data.quotePublicationId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isContractPreparationCommandUnavailable(error)) {
      contractPreparationCommandUnavailable();
    }
    throw error;
  }
  return mapContractPreparationDraftCreateRow(rows[0]);
}

export function mapContractPreparationItemFollowupRow(
  row: ContractPreparationItemFollowupCommandRow | undefined,
): ContractPreparationItemFollowupCommandResult {
  if (!row) {
    throw new AppError(
      "CONTRACT_PREPARATION_ITEM_RESULT_UNKNOWN",
      "合同准备清单跟进命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: row.replayed,
    });
  }
  const status = quoteContractPreparationItemStatusSchema.safeParse(
    row.status,
  );
  if (
    typeof row.followupId !== "string" ||
    typeof row.preparationId !== "string" ||
    typeof row.itemId !== "string" ||
    !status.success ||
    (row.internalNote !== null &&
      (typeof row.internalNote !== "string" ||
        row.internalNote.trim().length === 0 ||
        Array.from(row.internalNote).length > 4000)) ||
    !(row.createdAt instanceof Date) ||
    typeof row.replayed !== "boolean"
  ) {
    throw new AppError(
      "CONTRACT_PREPARATION_ITEM_RECEIPT_INVALID",
      "合同准备清单跟进命令回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    followupId: row.followupId,
    preparationId: row.preparationId,
    itemId: row.itemId,
    status: status.data,
    internalNote: row.internalNote,
    createdAt: row.createdAt,
    replayed: row.replayed,
  };
}

export async function executeContractPreparationItemFollowupCommand(input: {
  identity: SalesCommandIdentity;
  data: QuoteContractPreparationItemUpdateInput;
  config: SalesCommandSigningConfig;
}): Promise<ContractPreparationItemFollowupCommandResult> {
  const payloadCanonical =
    buildContractPreparationItemFollowupPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "CONTRACT_PREPARATION_ITEM_FOLLOWUP",
    projectId: input.data.projectId,
    objectId: input.data.preparationId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const internalNote = input.data.internalNote?.trim() || null;
  let rows: ContractPreparationItemFollowupCommandRow[];
  try {
    rows = await prisma.$queryRaw<
      ContractPreparationItemFollowupCommandRow[]
    >`
      SELECT outcome,
             followup_id AS "followupId",
             preparation_id AS "preparationId",
             item_id AS "itemId",
             status,
             internal_note AS "internalNote",
             created_at AS "createdAt",
             replayed
      FROM sales_command.app_sales_record_contract_preparation_item_followup_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.preparationId},
        ${input.data.itemId},
        ${input.data.expectedLatestFollowupId}::text,
        ${input.data.status},
        ${internalNote}::text,
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isContractPreparationItemCommandUnavailable(error)) {
      contractPreparationItemCommandUnavailable();
    }
    throw error;
  }
  return mapContractPreparationItemFollowupRow(rows[0]);
}

export function mapContractPreparationReviewSubmitRow(
  row: ContractPreparationReviewSubmitCommandRow | undefined,
): ContractPreparationReviewSubmitCommandResult {
  if (!row) {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_RESULT_UNKNOWN",
      "合同准备内部复核提交命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: row.replayed,
    });
  }
  if (
    typeof row.submissionId !== "string" ||
    typeof row.preparationId !== "string" ||
    typeof row.publicationId !== "string" ||
    typeof row.versionId !== "string" ||
    typeof row.quotationVersion !== "number" ||
    !Number.isSafeInteger(row.quotationVersion) ||
    row.quotationVersion <= 0 ||
    !(row.createdAt instanceof Date) ||
    typeof row.replayed !== "boolean"
  ) {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_RECEIPT_INVALID",
      "合同准备内部复核提交回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    submissionId: row.submissionId,
    preparationId: row.preparationId,
    publicationId: row.publicationId,
    versionId: row.versionId,
    quotationVersion: row.quotationVersion,
    createdAt: row.createdAt,
    replayed: row.replayed,
  };
}

export async function executeContractPreparationReviewSubmitCommand(
  input: {
    identity: SalesCommandIdentity;
    data: ContractPreparationReviewSubmitInput;
    config: SalesCommandSigningConfig;
  },
): Promise<ContractPreparationReviewSubmitCommandResult> {
  const payloadCanonical =
    buildContractPreparationReviewSubmitPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "CONTRACT_PREPARATION_REVIEW_SUBMIT",
    projectId: input.data.projectId,
    objectId: input.data.preparationId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: ContractPreparationReviewSubmitCommandRow[];
  try {
    rows = await prisma.$queryRaw<
      ContractPreparationReviewSubmitCommandRow[]
    >`
      SELECT outcome,
             submission_id AS "submissionId",
             preparation_id AS "preparationId",
             publication_id AS "publicationId",
             version_id AS "versionId",
             quotation_version AS "quotationVersion",
             created_at AS "createdAt",
             replayed
      FROM sales_command.app_sales_submit_contract_preparation_review_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.preparationId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isContractPreparationReviewCommandUnavailable(error)) {
      contractPreparationReviewCommandUnavailable();
    }
    throw error;
  }
  return mapContractPreparationReviewSubmitRow(rows[0]);
}

export function mapContractPreparationReviewDecisionRow(
  row: ContractPreparationReviewDecisionCommandRow | undefined,
): ContractPreparationReviewDecisionCommandResult {
  if (!row) {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_RESULT_UNKNOWN",
      "合同准备内部复核决定命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: row.replayed,
    });
  }
  const decision = contractPreparationReviewDecisionSchema.safeParse(
    row.decision,
  );
  if (
    typeof row.decisionId !== "string" ||
    typeof row.submissionId !== "string" ||
    typeof row.preparationId !== "string" ||
    !decision.success ||
    (row.reason !== null &&
      (typeof row.reason !== "string" ||
        row.reason.trim().length === 0 ||
        Array.from(row.reason).length > 4_000)) ||
    (decision.data === "RETURNED" && row.reason === null) ||
    !(row.createdAt instanceof Date) ||
    typeof row.replayed !== "boolean"
  ) {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_RECEIPT_INVALID",
      "合同准备内部复核决定回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    decisionId: row.decisionId,
    submissionId: row.submissionId,
    preparationId: row.preparationId,
    decision: decision.data,
    reason: row.reason,
    createdAt: row.createdAt,
    replayed: row.replayed,
  };
}

export async function executeContractPreparationReviewDecisionCommand(
  input: {
    identity: SalesCommandIdentity;
    data: ContractPreparationReviewDecisionInput;
    config: SalesCommandSigningConfig;
  },
): Promise<ContractPreparationReviewDecisionCommandResult> {
  const payloadCanonical =
    buildContractPreparationReviewDecisionPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "CONTRACT_PREPARATION_REVIEW_DECIDE",
    projectId: input.data.projectId,
    objectId: input.data.submissionId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const reason = input.data.reason?.trim() || null;
  let rows: ContractPreparationReviewDecisionCommandRow[];
  try {
    rows = await prisma.$queryRaw<
      ContractPreparationReviewDecisionCommandRow[]
    >`
      SELECT outcome,
             decision_id AS "decisionId",
             submission_id AS "submissionId",
             preparation_id AS "preparationId",
             decision,
             reason,
             created_at AS "createdAt",
             replayed
      FROM sales_command.app_sales_decide_contract_preparation_review_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.submissionId},
        ${input.data.decision},
        ${reason}::text,
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isContractPreparationReviewCommandUnavailable(error)) {
      contractPreparationReviewCommandUnavailable();
    }
    throw error;
  }
  return mapContractPreparationReviewDecisionRow(rows[0]);
}

export async function executeContractPreparationReviewListCommand(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<ContractPreparationReviewSubmission[]> {
  const payloadCanonical = buildContractPreparationReviewListPayload();
  const signed = signSalesActorClaim({
    operation: "CONTRACT_PREPARATION_REVIEW_LIST",
    projectId: null,
    objectId: "CONTRACT_PREPARATION_REVIEW_LIST",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_list_contract_preparation_reviews_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isContractPreparationReviewCommandUnavailable(error)) {
      contractPreparationReviewCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_LIST_RESULT_UNKNOWN",
      "合同准备复核列表没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  if (!row.payload || typeof row.payload !== "object") {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_LIST_INVALID",
      "合同准备复核列表回执不完整。",
      503,
    );
  }
  const payload = row.payload as { submissions?: unknown };
  if (!Array.isArray(payload.submissions)) {
    throw new AppError(
      "CONTRACT_PREPARATION_REVIEW_LIST_INVALID",
      "合同准备复核列表回执不完整。",
      503,
    );
  }
  return payload.submissions.map(parseContractPreparationReviewSubmission);
}

export function mapSurveyAppointmentProposalRow(
  row: SurveyAppointmentProposalRow | undefined,
): SurveyAppointmentProposalResult {
  if (!row) {
    throw new AppError(
      "SURVEY_APPOINTMENT_RESULT_UNKNOWN",
      "勘察预约提案命令没有返回结果。",
      503,
    );
  }
  if (row.outcome === "INVALID_ARGUMENT") {
    throw new AppError(
      "SURVEY_APPOINTMENT_TIME_INVALID",
      "预约时间无效，请选择晚于当前时间的预约时段。",
      400,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      appointmentId: row.appointmentId,
      replayed: row.replayed,
    });
  }
  if (
    typeof row.appointmentId !== "string" ||
    !(row.proposedAt instanceof Date) ||
    !(row.createdAt instanceof Date)
  ) {
    throw new AppError(
      "SURVEY_APPOINTMENT_RECEIPT_INVALID",
      "勘察预约提案回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    appointmentId: row.appointmentId,
    proposedAt: row.proposedAt,
    createdAt: row.createdAt,
    replayed: row.replayed,
  };
}

export async function executeSurveyAppointmentProposalCommand(input: {
  identity: SalesCommandIdentity;
  data: SurveyAppointmentProposalInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAppointmentProposalResult> {
  const payloadCanonical =
    buildSurveyAppointmentProposalPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "SURVEY_APPOINTMENT_CREATE",
    projectId: input.data.projectId,
    objectId: input.data.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SurveyAppointmentProposalRow[];
  try {
    rows = await prisma.$queryRaw<SurveyAppointmentProposalRow[]>`
      SELECT outcome,
             appointment_id AS "appointmentId",
             proposed_at AS "proposedAt",
             created_at AS "createdAt",
             replayed
      FROM sales_command.app_sales_propose_survey_appointment_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.proposedAt},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyAppointmentCommandUnavailable(error)) {
      surveyAppointmentCommandUnavailable();
    }
    throw error;
  }
  return mapSurveyAppointmentProposalRow(rows[0]);
}

export function mapSurveyAppointmentResponseRow(
  row: SurveyAppointmentResponseRow | undefined,
): SurveyAppointmentResponseResult {
  if (!row) {
    throw new AppError(
      "SURVEY_APPOINTMENT_RESPONSE_UNKNOWN",
      "勘察预约回应命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      responseId: row.responseId,
      appointmentId: row.appointmentId,
      replayed: row.replayed,
    });
  }
  if (
    typeof row.responseId !== "string" ||
    typeof row.appointmentId !== "string" ||
    (row.action !== "CONFIRM" &&
      row.action !== "RESCHEDULE_REQUEST") ||
    !(row.respondedAt instanceof Date)
  ) {
    throw new AppError(
      "SURVEY_APPOINTMENT_RESPONSE_INVALID",
      "勘察预约回应回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    responseId: row.responseId,
    appointmentId: row.appointmentId,
    action: row.action,
    respondedAt: row.respondedAt,
    replayed: row.replayed,
  };
}

export async function executeSurveyAppointmentResponseCommand(input: {
  identity: SalesCommandIdentity;
  data: SurveyAppointmentResponseInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAppointmentResponseResult> {
  const payloadCanonical =
    buildSurveyAppointmentResponsePayload(input.data);
  const signed = signSalesActorClaim({
    operation: "SURVEY_APPOINTMENT_RESPOND",
    projectId: input.data.projectId,
    objectId: input.data.appointmentId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SurveyAppointmentResponseRow[];
  try {
    rows = await prisma.$queryRaw<SurveyAppointmentResponseRow[]>`
      SELECT outcome,
             response_id AS "responseId",
             appointment_id AS "appointmentId",
             action,
             responded_at AS "respondedAt",
             replayed
      FROM sales_command.app_customer_respond_survey_appointment_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.appointmentId},
        ${input.data.action},
        ${input.data.note ?? null},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyAppointmentCommandUnavailable(error)) {
      surveyAppointmentCommandUnavailable();
    }
    throw error;
  }
  return mapSurveyAppointmentResponseRow(rows[0]);
}

function parseSurveyAppointment(
  value: unknown,
): SurveyAppointmentRecord {
  if (!value || typeof value !== "object") {
    throw new AppError(
      "SURVEY_APPOINTMENT_READ_INVALID",
      "勘察预约列表回执不完整。",
      503,
    );
  }
  const appointment = value as Record<string, unknown>;
  if (
    typeof appointment.id !== "string" ||
    typeof appointment.proposedAt !== "string" ||
    typeof appointment.createdAt !== "string" ||
    (appointment.status !== "PROPOSED" &&
      appointment.status !== "CONFIRMED" &&
      appointment.status !== "RESCHEDULE_REQUESTED" &&
      appointment.status !== "EXPIRED") ||
    (appointment.responseAction !== null &&
      appointment.responseAction !== undefined &&
      appointment.responseAction !== "CONFIRM" &&
      appointment.responseAction !== "RESCHEDULE_REQUEST") ||
    (appointment.note !== null &&
      appointment.note !== undefined &&
      typeof appointment.note !== "string")
  ) {
    throw new AppError(
      "SURVEY_APPOINTMENT_READ_INVALID",
      "勘察预约列表字段不完整。",
      503,
    );
  }
  return {
    id: appointment.id,
    proposedAt: new Date(appointment.proposedAt),
    createdAt: new Date(appointment.createdAt),
    status: appointment.status,
    responseAction:
      appointment.responseAction === "CONFIRM" ||
      appointment.responseAction === "RESCHEDULE_REQUEST"
        ? appointment.responseAction
        : null,
    note:
      typeof appointment.note === "string"
        ? appointment.note
        : null,
    respondedAt:
      typeof appointment.respondedAt === "string"
        ? new Date(appointment.respondedAt)
        : null,
  };
}

export async function executeSurveyAppointmentListCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAppointmentRecord[]> {
  const payloadCanonical = [
    canonicalFieldV2("SURVEY_APPOINTMENT_LIST"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "SURVEY_APPOINTMENT_LIST",
    projectId: input.projectId,
    objectId: input.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_list_survey_appointments_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.projectId},
        ${input.handoffId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyAppointmentCommandUnavailable(error)) {
      surveyAppointmentCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SURVEY_APPOINTMENT_LIST_UNKNOWN",
      "勘察预约列表没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  const payload = row.payload as { appointments?: unknown };
  if (!payload || !Array.isArray(payload.appointments)) {
    throw new AppError(
      "SURVEY_APPOINTMENT_READ_INVALID",
      "勘察预约列表回执不完整。",
      503,
    );
  }
  return payload.appointments.map(parseSurveyAppointment);
}

export function buildSurveyAttendancePayload(
  input: SurveyAttendanceRecordInput,
): string {
  return [
    canonicalFieldV2("SURVEY_ATTENDANCE_CREATE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.appointmentId),
    canonicalFieldV2(input.arrivedAt),
    canonicalFieldV2(input.pendingMaterials),
    canonicalFieldV2(input.nextStep),
  ].join("|");
}

export function mapSurveyAttendanceRow(
  row: SurveyAttendanceCommandRow | undefined,
): SurveyAttendanceCommandResult {
  if (!row) {
    throw new AppError(
      "SURVEY_ATTENDANCE_RESULT_UNKNOWN",
      "到场记录命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      attendanceId: row.attendanceId,
      appointmentId: row.appointmentId,
      replayed: row.replayed,
    });
  }
  if (
    typeof row.attendanceId !== "string" ||
    typeof row.appointmentId !== "string" ||
    !(row.arrivedAt instanceof Date) ||
    !(row.recordedAt instanceof Date)
  ) {
    throw new AppError(
      "SURVEY_ATTENDANCE_RECEIPT_INVALID",
      "到场记录回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    attendanceId: row.attendanceId,
    appointmentId: row.appointmentId,
    arrivedAt: row.arrivedAt,
    recordedAt: row.recordedAt,
    replayed: row.replayed,
  };
}

export async function executeSurveyAttendanceRecordCommand(input: {
  identity: SalesCommandIdentity;
  data: SurveyAttendanceRecordInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAttendanceCommandResult> {
  const payloadCanonical = buildSurveyAttendancePayload(input.data);
  const signed = signSalesActorClaim({
    operation: "SURVEY_ATTENDANCE_CREATE",
    projectId: input.data.projectId,
    objectId: input.data.appointmentId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SurveyAttendanceCommandRow[];
  try {
    rows = await prisma.$queryRaw<SurveyAttendanceCommandRow[]>`
      SELECT outcome,
             attendance_id AS "attendanceId",
             appointment_id AS "appointmentId",
             arrived_at AS "arrivedAt",
             recorded_at AS "recordedAt",
             replayed
      FROM sales_command.app_sales_record_survey_attendance_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.appointmentId},
        ${input.data.arrivedAt},
        ${input.data.pendingMaterials},
        ${input.data.nextStep},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyAttendanceCommandUnavailable(error)) {
      surveyAttendanceCommandUnavailable();
    }
    throw error;
  }
  return mapSurveyAttendanceRow(rows[0]);
}

function parseSurveyAttendanceRecord(
  value: unknown,
): SurveyAttendanceRecord | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!value || typeof value !== "object") {
    throw new AppError(
      "SURVEY_ATTENDANCE_READ_INVALID",
      "到场记录字段不完整。",
      503,
    );
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    typeof record.appointmentId !== "string" ||
    typeof record.arrivedAt !== "string" ||
    typeof record.pendingMaterials !== "string" ||
    typeof record.nextStep !== "string" ||
    typeof record.requirementId !== "string" ||
    typeof record.selectionRunId !== "string" ||
    typeof record.recordedAt !== "string"
  ) {
    throw new AppError(
      "SURVEY_ATTENDANCE_READ_INVALID",
      "到场记录字段不完整。",
      503,
    );
  }
  return {
    id: record.id,
    appointmentId: record.appointmentId,
    arrivedAt: new Date(record.arrivedAt),
    pendingMaterials: record.pendingMaterials,
    nextStep: record.nextStep,
    requirementId: record.requirementId,
    selectionRunId: record.selectionRunId,
    recordedAt: new Date(record.recordedAt),
  };
}

export async function executeSurveyAttendanceReadCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  appointmentId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyAttendanceReadState> {
  const payloadCanonical = [
    canonicalFieldV2("SURVEY_ATTENDANCE_LIST"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.appointmentId),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "SURVEY_ATTENDANCE_LIST",
    projectId: input.projectId,
    objectId: input.appointmentId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_get_survey_attendance_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.projectId},
        ${input.appointmentId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyAttendanceCommandUnavailable(error)) {
      surveyAttendanceCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SURVEY_ATTENDANCE_READ_UNKNOWN",
      "到场记录读取没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  const payload = row.payload as { attendance?: unknown } | null;
  if (!payload || typeof payload !== "object") {
    throw new AppError(
      "SURVEY_ATTENDANCE_READ_INVALID",
      "到场记录业务回执不完整。",
      503,
    );
  }
  return {
    state: "AVAILABLE",
    record: parseSurveyAttendanceRecord(payload.attendance),
  };
}

export function buildSurveyChecklistAddPayload(
  input: SurveyChecklistAddInput,
): string {
  return [
    canonicalFieldV2("SURVEY_CHECKLIST_ADD"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.attendanceId),
    canonicalFieldV2(input.label),
  ].join("|");
}

export function buildSurveyChecklistReceivePayload(
  input: SurveyChecklistReceiveInput,
): string {
  return [
    canonicalFieldV2("SURVEY_CHECKLIST_RECEIVE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.attendanceId),
    canonicalFieldV2(input.itemId),
  ].join("|");
}

export function mapSurveyChecklistAddRow(
  row: SurveyChecklistAddRow | undefined,
): SurveyChecklistAddResult {
  if (!row) {
    throw new AppError(
      "SURVEY_CHECKLIST_ADD_UNKNOWN",
      "待补资料新增命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      itemId: row.itemId,
      attendanceId: row.attendanceId,
      replayed: row.replayed,
    });
  }
  if (
    typeof row.itemId !== "string" ||
    typeof row.attendanceId !== "string" ||
    (row.status !== "PENDING" && row.status !== "RECEIVED") ||
    !(row.createdAt instanceof Date)
  ) {
    throw new AppError(
      "SURVEY_CHECKLIST_ADD_INVALID",
      "待补资料新增回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    itemId: row.itemId,
    attendanceId: row.attendanceId,
    status: row.status,
    createdAt: row.createdAt,
    replayed: row.replayed,
  };
}

export async function executeSurveyChecklistAddCommand(input: {
  identity: SalesCommandIdentity;
  data: SurveyChecklistAddInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyChecklistAddResult> {
  const payloadCanonical = buildSurveyChecklistAddPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "SURVEY_CHECKLIST_ADD",
    projectId: input.data.projectId,
    objectId: input.data.attendanceId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SurveyChecklistAddRow[];
  try {
    rows = await prisma.$queryRaw<SurveyChecklistAddRow[]>`
      SELECT outcome,
             item_id AS "itemId",
             attendance_id AS "attendanceId",
             status,
             created_at AS "createdAt",
             replayed
      FROM sales_command.app_sales_add_survey_checklist_item_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.attendanceId},
        ${input.data.label},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyChecklistCommandUnavailable(error)) {
      surveyChecklistCommandUnavailable();
    }
    throw error;
  }
  return mapSurveyChecklistAddRow(rows[0]);
}

export function mapSurveyChecklistReceiveRow(
  row: SurveyChecklistReceiveRow | undefined,
): SurveyChecklistReceiveResult {
  if (!row) {
    throw new AppError(
      "SURVEY_CHECKLIST_RECEIVE_UNKNOWN",
      "待补资料收到命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      itemId: row.itemId,
      attendanceId: row.attendanceId,
      replayed: row.replayed,
    });
  }
  if (
    typeof row.itemId !== "string" ||
    typeof row.attendanceId !== "string" ||
    row.status !== "RECEIVED" ||
    !(row.receivedAt instanceof Date)
  ) {
    throw new AppError(
      "SURVEY_CHECKLIST_RECEIVE_INVALID",
      "待补资料收到回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    itemId: row.itemId,
    attendanceId: row.attendanceId,
    status: "RECEIVED",
    receivedAt: row.receivedAt,
    replayed: row.replayed,
  };
}

export async function executeSurveyChecklistReceiveCommand(input: {
  identity: SalesCommandIdentity;
  data: SurveyChecklistReceiveInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyChecklistReceiveResult> {
  const payloadCanonical = buildSurveyChecklistReceivePayload(input.data);
  const signed = signSalesActorClaim({
    operation: "SURVEY_CHECKLIST_RECEIVE",
    projectId: input.data.projectId,
    objectId: input.data.itemId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SurveyChecklistReceiveRow[];
  try {
    rows = await prisma.$queryRaw<SurveyChecklistReceiveRow[]>`
      SELECT outcome,
             item_id AS "itemId",
             attendance_id AS "attendanceId",
             status,
             received_at AS "receivedAt",
             replayed
      FROM sales_command.app_sales_mark_survey_checklist_received_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.attendanceId},
        ${input.data.itemId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyChecklistCommandUnavailable(error)) {
      surveyChecklistCommandUnavailable();
    }
    throw error;
  }
  return mapSurveyChecklistReceiveRow(rows[0]);
}

function parseSurveyChecklistItem(
  value: unknown,
): SurveyChecklistItemRecord {
  if (!value || typeof value !== "object") {
    throw new AppError(
      "SURVEY_CHECKLIST_READ_INVALID",
      "待补资料字段不完整。",
      503,
    );
  }
  const item = value as Record<string, unknown>;
  if (
    typeof item.id !== "string" ||
    typeof item.label !== "string" ||
    (item.status !== "PENDING" && item.status !== "RECEIVED") ||
    typeof item.createdAt !== "string" ||
    (item.receivedAt !== null &&
      item.receivedAt !== undefined &&
      typeof item.receivedAt !== "string") ||
    typeof item.requirementId !== "string" ||
    typeof item.selectionRunId !== "string"
  ) {
    throw new AppError(
      "SURVEY_CHECKLIST_READ_INVALID",
      "待补资料字段不完整。",
      503,
    );
  }
  return {
    id: item.id,
    label: item.label,
    status: item.status,
    createdAt: new Date(item.createdAt),
    receivedAt:
      typeof item.receivedAt === "string"
        ? new Date(item.receivedAt)
        : null,
    requirementId: item.requirementId,
    selectionRunId: item.selectionRunId,
  };
}

export async function executeSurveyChecklistReadCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  attendanceId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyChecklistReadState> {
  const payloadCanonical = [
    canonicalFieldV2("SURVEY_CHECKLIST_LIST"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.attendanceId),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "SURVEY_CHECKLIST_LIST",
    projectId: input.projectId,
    objectId: input.attendanceId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_get_survey_attendance_checklist_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.projectId},
        ${input.handoffId},
        ${input.attendanceId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyChecklistCommandUnavailable(error)) {
      surveyChecklistCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SURVEY_CHECKLIST_READ_UNKNOWN",
      "待补资料读取没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  const payload = row.payload as { items?: unknown } | null;
  if (!payload || !Array.isArray(payload.items)) {
    throw new AppError(
      "SURVEY_CHECKLIST_READ_INVALID",
      "待补资料业务回执不完整。",
      503,
    );
  }
  return {
    state: "AVAILABLE",
    items: payload.items.map(parseSurveyChecklistItem),
  };
}

export function buildSurveyDocumentReviewSubmitPayload(
  input: SurveyDocumentReviewSubmitInput,
): string {
  return [
    canonicalFieldV2("SURVEY_DOCUMENT_REVIEW_SUBMIT"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.attendanceId),
  ].join("|");
}

export function buildSurveyDocumentReviewDecisionPayload(
  input: SurveyDocumentReviewInput,
): string {
  return [
    canonicalFieldV2("SURVEY_DOCUMENT_REVIEW_DECIDE"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.submissionId),
    canonicalFieldV2(input.decision),
    canonicalFieldV2(input.publicRequirement ?? null),
  ].join("|");
}

function buildSurveyDocumentReviewReadPayload(input: {
  operation:
    | "SURVEY_DOCUMENT_REVIEW_READ"
    | "CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ";
  projectId: string;
  handoffId: string;
  attendanceId: string;
}): string {
  return [
    canonicalFieldV2(input.operation),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
    canonicalFieldV2(input.attendanceId),
  ].join("|");
}

export function mapSurveyDocumentReviewSubmitRow(
  row: SurveyDocumentSubmitRow | undefined,
): SurveyDocumentSubmitResult {
  if (!row) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_SUBMIT_UNKNOWN",
      "勘察资料送审命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      submissionId: row.submissionId,
      version: row.version,
      status: row.status,
      submittedAt: row.submittedAt,
      replayed: row.replayed,
    });
  }
  if (
    typeof row.submissionId !== "string" ||
    row.version === null ||
    !Number.isInteger(row.version) ||
    row.status !== "PENDING_REVIEW" ||
    !(row.submittedAt instanceof Date)
  ) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_SUBMIT_INVALID",
      "勘察资料送审回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    submissionId: row.submissionId,
    version: row.version,
    status: "PENDING_REVIEW",
    submittedAt: row.submittedAt,
    replayed: row.replayed,
  };
}

export async function executeSurveyDocumentReviewSubmitCommand(input: {
  identity: SalesCommandIdentity;
  data: SurveyDocumentReviewSubmitInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyDocumentSubmitResult> {
  const payloadCanonical = buildSurveyDocumentReviewSubmitPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "SURVEY_DOCUMENT_REVIEW_SUBMIT",
    projectId: input.data.projectId,
    objectId: input.data.attendanceId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SurveyDocumentSubmitRow[];
  try {
    rows = await prisma.$queryRaw<SurveyDocumentSubmitRow[]>`
      SELECT outcome,
             submission_id AS "submissionId",
             version,
             status,
             submitted_at AS "submittedAt",
             replayed
      FROM sales_command.app_sales_submit_survey_document_review_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.handoffId},
        ${input.data.attendanceId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyDocumentReviewCommandUnavailable(error)) {
      surveyDocumentReviewCommandUnavailable();
    }
    throw error;
  }
  return mapSurveyDocumentReviewSubmitRow(rows[0]);
}

export function mapSurveyDocumentReviewDecisionRow(
  row: SurveyDocumentReviewDecisionRow | undefined,
): SurveyDocumentReviewCommandResult {
  if (!row) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_DECIDE_UNKNOWN",
      "勘察资料审核命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      submissionId: row.submissionId,
      status: row.status,
      decision: row.decision,
      publicRequirement: row.publicRequirement,
      reviewedAt: row.reviewedAt,
      replayed: row.replayed,
    });
  }
  if (
    typeof row.submissionId !== "string" ||
    (row.status !== "RETURNED" && row.status !== "COMPLETE") ||
    (row.decision !== "RETURNED" && row.decision !== "CONFIRMED") ||
    !(row.reviewedAt instanceof Date) ||
    (row.decision === "RETURNED" &&
      typeof row.publicRequirement !== "string")
  ) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_DECIDE_INVALID",
      "勘察资料审核回执不完整。",
      503,
    );
  }
  return {
    outcome: "OK",
    submissionId: row.submissionId,
    status: row.status,
    decision: row.decision,
    publicRequirement: row.publicRequirement,
    reviewedAt: row.reviewedAt,
    replayed: row.replayed,
  };
}

export async function executeSurveyDocumentReviewDecisionCommand(input: {
  identity: SalesCommandIdentity;
  data: SurveyDocumentReviewInput;
  config: SalesCommandSigningConfig;
}): Promise<SurveyDocumentReviewCommandResult> {
  const payloadCanonical = buildSurveyDocumentReviewDecisionPayload(input.data);
  const signed = signSalesActorClaim({
    operation: "SURVEY_DOCUMENT_REVIEW_DECIDE",
    projectId: input.data.projectId,
    objectId: input.data.submissionId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SurveyDocumentReviewDecisionRow[];
  try {
    rows = await prisma.$queryRaw<SurveyDocumentReviewDecisionRow[]>`
      SELECT outcome,
             submission_id AS "submissionId",
             status,
             decision,
             public_requirement AS "publicRequirement",
             reviewed_at AS "reviewedAt",
             replayed
      FROM sales_command.app_sales_review_survey_document_review_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.data.projectId},
        ${input.data.submissionId},
        ${input.data.decision},
        ${input.data.publicRequirement ?? null},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyDocumentReviewCommandUnavailable(error)) {
      surveyDocumentReviewCommandUnavailable();
    }
    throw error;
  }
  return mapSurveyDocumentReviewDecisionRow(rows[0]);
}

function parseSurveyDocumentChecklistSnapshot(
  value: unknown,
): SurveyDocumentChecklistSnapshotItem[] {
  if (!Array.isArray(value)) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_READ_INVALID",
      "送审清单快照结构无效。",
      503,
    );
  }
  return value.map((entry) => {
    if (!entry || typeof entry !== "object") {
      throw new AppError(
        "SURVEY_DOCUMENT_REVIEW_READ_INVALID",
        "送审清单项结构无效。",
        503,
      );
    }
    const item = entry as Record<string, unknown>;
    if (
      typeof item.itemId !== "string" ||
      typeof item.label !== "string" ||
      item.status !== "RECEIVED" ||
      typeof item.createdAt !== "string" ||
      typeof item.receivedAt !== "string"
    ) {
      throw new AppError(
        "SURVEY_DOCUMENT_REVIEW_READ_INVALID",
        "送审清单项字段不完整。",
        503,
      );
    }
    return {
      itemId: item.itemId,
      label: item.label,
      status: "RECEIVED",
      createdAt: new Date(item.createdAt),
      receivedAt: new Date(item.receivedAt),
    };
  });
}

function parseSurveyDocumentReview(
  value: unknown,
): SurveyDocumentReviewRecord | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!value || typeof value !== "object") {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_READ_INVALID",
      "审核记录结构无效。",
      503,
    );
  }
  const review = value as Record<string, unknown>;
  if (
    (review.decision !== "CONFIRMED" && review.decision !== "RETURNED") ||
    (review.publicRequirement !== null &&
      typeof review.publicRequirement !== "string") ||
    typeof review.reviewedAt !== "string"
  ) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_READ_INVALID",
      "审核记录字段不完整。",
      503,
    );
  }
  return {
    decision: review.decision,
    publicRequirement: review.publicRequirement,
    reviewedAt: new Date(review.reviewedAt),
  };
}

function parseSurveyDocumentSubmission(
  value: unknown,
): SurveyDocumentSubmissionRecord {
  if (!value || typeof value !== "object") {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_READ_INVALID",
      "送审版本结构无效。",
      503,
    );
  }
  const submission = value as Record<string, unknown>;
  if (
    typeof submission.submissionId !== "string" ||
    !Number.isInteger(submission.version) ||
    (submission.status !== "PENDING_REVIEW" &&
      submission.status !== "RETURNED" &&
      submission.status !== "COMPLETE") ||
    typeof submission.snapshotDigest !== "string" ||
    typeof submission.submittedAt !== "string"
  ) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_READ_INVALID",
      "送审版本字段不完整。",
      503,
    );
  }
  return {
    submissionId: submission.submissionId,
    version: submission.version as number,
    status: submission.status,
    checklistSnapshot: parseSurveyDocumentChecklistSnapshot(
      submission.checklistSnapshot,
    ),
    snapshotDigest: submission.snapshotDigest,
    submittedAt: new Date(submission.submittedAt),
    review: parseSurveyDocumentReview(submission.review),
  };
}

export async function executeSurveyDocumentReviewReadCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  attendanceId: string;
  config: SalesCommandSigningConfig;
}): Promise<SurveyDocumentSubmissionRecord[]> {
  const payloadCanonical = buildSurveyDocumentReviewReadPayload({
    operation: "SURVEY_DOCUMENT_REVIEW_READ",
    projectId: input.projectId,
    handoffId: input.handoffId,
    attendanceId: input.attendanceId,
  });
  const signed = signSalesActorClaim({
    operation: "SURVEY_DOCUMENT_REVIEW_READ",
    projectId: input.projectId,
    objectId: input.attendanceId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_get_survey_document_review_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.projectId},
        ${input.handoffId},
        ${input.attendanceId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyDocumentReviewCommandUnavailable(error)) {
      surveyDocumentReviewCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_READ_UNKNOWN",
      "勘察资料送审读取没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  const payload = row.payload as { submissions?: unknown } | null;
  if (!payload || !Array.isArray(payload.submissions)) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_READ_INVALID",
      "勘察资料送审业务回执不完整。",
      503,
    );
  }
  return payload.submissions.map(parseSurveyDocumentSubmission);
}

function parseCustomerSurveyDocumentReview(
  value: unknown,
): CustomerSurveyDocumentReview {
  if (!value || typeof value !== "object") {
    throw new AppError(
      "CUSTOMER_SURVEY_DOCUMENT_REVIEW_INVALID",
      "客户可见的资料审核状态不完整。",
      503,
    );
  }
  const progress = value as Record<string, unknown>;
  if (
    (progress.status !== "NOT_SUBMITTED" &&
      progress.status !== "PENDING_REVIEW" &&
      progress.status !== "SUPPLEMENT_REQUIRED" &&
      progress.status !== "COMPLETE") ||
    (progress.version !== null && typeof progress.version !== "number") ||
    (progress.submittedAt !== null &&
      typeof progress.submittedAt !== "string") ||
    (progress.reviewedAt !== null &&
      typeof progress.reviewedAt !== "string") ||
    (progress.publicRequirement !== null &&
      typeof progress.publicRequirement !== "string") ||
    typeof progress.checklistItemCount !== "number"
  ) {
    throw new AppError(
      "CUSTOMER_SURVEY_DOCUMENT_REVIEW_INVALID",
      "客户可见的资料审核状态字段不完整。",
      503,
    );
  }
  return {
    status: progress.status,
    version: progress.version,
    submittedAt:
      typeof progress.submittedAt === "string"
        ? new Date(progress.submittedAt)
        : null,
    reviewedAt:
      typeof progress.reviewedAt === "string"
        ? new Date(progress.reviewedAt)
        : null,
    publicRequirement: progress.publicRequirement,
    checklistItemCount: progress.checklistItemCount,
  };
}

export async function executeCustomerSurveyDocumentReviewReadCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  attendanceId: string;
  config: SalesCommandSigningConfig;
}): Promise<CustomerSurveyDocumentReview> {
  const payloadCanonical = buildSurveyDocumentReviewReadPayload({
    operation: "CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ",
    projectId: input.projectId,
    handoffId: input.handoffId,
    attendanceId: input.attendanceId,
  });
  const signed = signSalesActorClaim({
    operation: "CUSTOMER_SURVEY_DOCUMENT_REVIEW_READ",
    projectId: input.projectId,
    objectId: input.attendanceId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_get_customer_survey_document_review_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.projectId},
        ${input.handoffId},
        ${input.attendanceId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyDocumentReviewCommandUnavailable(error)) {
      surveyDocumentReviewCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "CUSTOMER_SURVEY_DOCUMENT_REVIEW_UNKNOWN",
      "客户资料审核状态读取没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  return parseCustomerSurveyDocumentReview(row.payload);
}

function parsePendingSurveyDocumentReview(
  value: unknown,
): PendingSurveyDocumentReview {
  if (!value || typeof value !== "object") {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_LIST_INVALID",
      "待审核资料送审版本结构无效。",
      503,
    );
  }
  const review = value as Record<string, unknown>;
  if (
    typeof review.submissionId !== "string" ||
    typeof review.projectId !== "string" ||
    typeof review.projectName !== "string" ||
    typeof review.handoffId !== "string" ||
    typeof review.attendanceId !== "string" ||
    !Number.isInteger(review.version) ||
    review.status !== "PENDING_REVIEW" ||
    !Number.isInteger(review.requirementVersion) ||
    typeof review.selectionRunId !== "string" ||
    typeof review.salesName !== "string" ||
    typeof review.arrivedAt !== "string" ||
    typeof review.pendingMaterials !== "string" ||
    typeof review.nextStep !== "string" ||
    typeof review.snapshotDigest !== "string" ||
    typeof review.submittedAt !== "string"
  ) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_LIST_INVALID",
      "待审核资料送审版本字段不完整。",
      503,
    );
  }
  return {
    submissionId: review.submissionId,
    projectId: review.projectId,
    projectName: review.projectName,
    handoffId: review.handoffId,
    attendanceId: review.attendanceId,
    version: review.version as number,
    status: "PENDING_REVIEW",
    requirementVersion: review.requirementVersion as number,
    selectionRunId: review.selectionRunId,
    salesName: review.salesName,
    arrivedAt: new Date(review.arrivedAt),
    pendingMaterials: review.pendingMaterials,
    nextStep: review.nextStep,
    checklistSnapshot: parseSurveyDocumentChecklistSnapshot(
      review.checklistSnapshot,
    ),
    snapshotDigest: review.snapshotDigest,
    submittedAt: new Date(review.submittedAt),
  };
}

export async function executeSurveyDocumentReviewListCommand(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig;
}): Promise<PendingSurveyDocumentReview[]> {
  const payloadCanonical = [
    canonicalFieldV2("SURVEY_DOCUMENT_REVIEW_LIST"),
    canonicalFieldV2(null),
    canonicalFieldV2("SURVEY_DOCUMENT_REVIEW_LIST"),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "SURVEY_DOCUMENT_REVIEW_LIST",
    projectId: null,
    objectId: "SURVEY_DOCUMENT_REVIEW_LIST",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_list_survey_document_reviews_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isSurveyDocumentReviewCommandUnavailable(error)) {
      surveyDocumentReviewCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_LIST_UNKNOWN",
      "待审核资料列表没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  const payload = row.payload as { pending?: unknown } | null;
  if (!payload || !Array.isArray(payload.pending)) {
    throw new AppError(
      "SURVEY_DOCUMENT_REVIEW_LIST_INVALID",
      "待审核资料列表回执不完整。",
      503,
    );
  }
  return payload.pending.map(parsePendingSurveyDocumentReview);
}

function parseCustomerQuoteResponse(
  value: unknown,
  publicationId: string,
): CustomerQuoteResponse | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!value || typeof value !== "object") {
    throw new AppError(
      "QUOTE_RESPONSE_RECEIPT_INVALID",
      "客户报价回应回执结构无效。",
      503,
    );
  }
  const response = value as Record<string, unknown>;
  const responseType = quoteResponseTypeSchema.safeParse(response.responseType);
  if (
    typeof response.id !== "string" ||
    response.publicationId !== publicationId ||
    !responseType.success ||
    typeof response.createdAt !== "string"
  ) {
    throw new AppError(
      "QUOTE_RESPONSE_RECEIPT_INVALID",
      "客户报价回应回执字段不完整。",
      503,
    );
  }
  const handlingState =
    response.handlingState === undefined
      ? "PENDING"
      : response.handlingState;
  if (handlingState !== "PENDING" && handlingState !== "HANDLED") {
    throw new AppError(
      "QUOTE_RESPONSE_RECEIPT_INVALID",
      "客户报价回应处理状态无效。",
      503,
    );
  }
  if (
    response.handledAt !== undefined &&
    response.handledAt !== null &&
    typeof response.handledAt !== "string"
  ) {
    throw new AppError(
      "QUOTE_RESPONSE_RECEIPT_INVALID",
      "客户报价回应处理时间无效。",
      503,
    );
  }
  const adjustmentNote = parseQuoteResponseAdjustmentNote(
    response.adjustmentNote,
    responseType.data,
    "QUOTE_RESPONSE_RECEIPT_INVALID",
  );
  return {
    id: response.id,
    publicationId: response.publicationId,
    responseType: responseType.data,
    adjustmentNote,
    createdAt: new Date(response.createdAt),
    handlingState,
    handledAt:
      typeof response.handledAt === "string"
        ? new Date(response.handledAt)
        : null,
  };
}

function parseCustomerPublishedQuote(
  payload: unknown,
): CustomerPublishedQuote | null {
  if (!payload || typeof payload !== "object") {
    throw new AppError(
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
      "客户报价发布回执结构无效。",
      503,
    );
  }
  const value = payload as Record<string, unknown>;
  if (typeof value.projectId !== "string") {
    throw new AppError(
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
      "客户报价发布回执字段不完整。",
      503,
    );
  }
  if (value.publication === null) {
    return null;
  }
  if (!value.publication || typeof value.publication !== "object") {
    throw new AppError(
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
      "客户报价发布回执字段不完整。",
      503,
    );
  }
  const publication = value.publication as Record<string, unknown>;
  if (
    typeof publication.publicationId !== "string" ||
    typeof publication.version !== "number" ||
    typeof publication.scope !== "string" ||
    typeof publication.currency !== "string" ||
    typeof publication.subtotalAmountMinor !== "number" ||
    typeof publication.taxAmountMinor !== "number" ||
    typeof publication.totalAmountMinor !== "number" ||
    typeof publication.dataClassification !== "string" ||
    typeof publication.validUntil !== "string" ||
    typeof publication.publishedAt !== "string" ||
    !Array.isArray(publication.lines)
  ) {
    throw new AppError(
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
      "客户报价发布回执字段不完整。",
      503,
    );
  }
  return {
    projectId: value.projectId,
    publicationId: publication.publicationId,
    boundRequirement: parseQuoteBoundBudget(publication.boundRequirement),
    version: publication.version,
    scope: publication.scope,
    customerFacingNote: parseCustomerFacingNote(
      publication.customerFacingNote,
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
    ),
    currency: publication.currency,
    subtotalAmountMinor: publication.subtotalAmountMinor,
    taxAmountMinor: publication.taxAmountMinor,
    totalAmountMinor: publication.totalAmountMinor,
    dataClassification: publication.dataClassification,
    validUntil: new Date(publication.validUntil),
    publishedAt: new Date(publication.publishedAt),
    selectedConfiguration: parseQuoteSelectedConfiguration(
      publication.selectedConfiguration,
      "QUOTE_PUBLICATION_RECEIPT_INVALID",
    ),
    revisionSourceVersion:
      parseCustomerQuoteRevisionSourceVersion(
        publication.revisionSourceVersion,
      ),
    response: parseCustomerQuoteResponse(
      publication.response,
      publication.publicationId,
    ),
    confirmation: parseCustomerQuoteConfirmation(
      publication.confirmation,
      publication.publicationId,
    ),
    lines: publication.lines.map((entry) => {
      const line = entry as Record<string, unknown>;
      if (
        typeof line.category !== "string" ||
        ![
          "EQUIPMENT",
          "INSTALLATION",
          "CIVIL_SHAFT",
          "TAX",
        ].includes(line.category) ||
        typeof line.description !== "string" ||
        typeof line.amountMinor !== "number" ||
        typeof line.sortOrder !== "number"
      ) {
        throw new AppError(
          "QUOTE_PUBLICATION_RECEIPT_INVALID",
          "客户报价明细回执不完整。",
          503,
        );
      }
      return {
        category: line.category as
          | "EQUIPMENT"
          | "INSTALLATION"
          | "CIVIL_SHAFT"
          | "TAX",
        description: line.description,
        amountMinor: line.amountMinor,
        sortOrder: line.sortOrder,
      };
    }),
  };
}

export async function executeCustomerQuotePublicationReadCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  config: SalesCommandSigningConfig;
}): Promise<CustomerPublishedQuote | null> {
  const payloadCanonical = [
    canonicalFieldV2("CUSTOMER_QUOTE_READ"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2("CURRENT"),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "CUSTOMER_QUOTE_READ",
    projectId: input.projectId,
    objectId: "CURRENT",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  let rows: SalesReadCommandRow[];
  try {
    rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
      SELECT outcome,payload
      FROM sales_command.app_get_customer_quote_publication_v1(
        ${JSON.stringify(signed.claim)}::jsonb,
        ${signed.signature}::bytea,
        ${input.projectId},
        ${payloadCanonical}
      )
    `;
  } catch (error) {
    if (isQuotePublicationCommandUnavailable(error)) {
      quotePublicationCommandUnavailable();
    }
    throw error;
  }
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "QUOTE_PUBLICATION_RESULT_UNKNOWN",
      "客户报价发布读取没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  return parseCustomerPublishedQuote(row.payload);
}

function parseQuoteDraftView(payload: unknown): QuoteDraftView | null {
  if (payload === null) {
    return null;
  }
  if (!payload || typeof payload !== "object") {
    throw new AppError(
      "QUOTE_COMMAND_RECEIPT_INVALID",
      "报价草稿读取回执不完整。",
      503,
    );
  }
  const value = payload as Record<string, unknown>;
  if (
    typeof value.id !== "string" ||
    typeof value.projectId !== "string" ||
    typeof value.projectName !== "string" ||
    typeof value.handoffId !== "string" ||
    typeof value.requirementId !== "string" ||
    typeof value.requirementVersion !== "number" ||
    typeof value.selectionRunId !== "string" ||
    typeof value.selectionStatus !== "string" ||
    !Array.isArray(value.versions)
  ) {
    throw new AppError(
      "QUOTE_COMMAND_RECEIPT_INVALID",
      "报价草稿读取回执字段不完整。",
      503,
    );
  }

  function parseReview(
    input: unknown,
  ): QuoteReviewRecord | null {
    if (input === null || input === undefined) {
      return null;
    }
    if (typeof input !== "object") {
      throw new AppError(
        "QUOTE_COMMAND_RECEIPT_INVALID",
        "报价审核回执结构无效。",
        503,
      );
    }
    const review = input as Record<string, unknown>;
    if (
      typeof review.id !== "string" ||
      typeof review.reviewerUserId !== "string" ||
      typeof review.reviewerName !== "string" ||
      (review.decision !== "APPROVED" &&
        review.decision !== "REJECTED") ||
      (review.reason !== null && typeof review.reason !== "string") ||
      typeof review.createdAt !== "string"
    ) {
      throw new AppError(
        "QUOTE_COMMAND_RECEIPT_INVALID",
        "报价审核回执字段不完整。",
        503,
      );
    }
    return {
      id: review.id,
      reviewerUserId: review.reviewerUserId,
      reviewerName: review.reviewerName,
      decision: review.decision,
      reason: review.reason,
      createdAt: new Date(review.createdAt),
    };
  }

  function parsePublication(
    input: unknown,
  ): QuotePublicationRecord | null {
    if (input === null || input === undefined) {
      return null;
    }
    if (typeof input !== "object") {
      throw new AppError(
        "QUOTE_COMMAND_RECEIPT_INVALID",
        "报价发布回执结构无效。",
        503,
      );
    }
    const publication = input as Record<string, unknown>;
    if (
      typeof publication.id !== "string" ||
      typeof publication.publishedAt !== "string" ||
      typeof publication.validUntil !== "string"
    ) {
      throw new AppError(
        "QUOTE_COMMAND_RECEIPT_INVALID",
        "报价发布回执字段不完整。",
        503,
      );
    }
    return {
      id: publication.id,
      publishedAt: new Date(publication.publishedAt),
      validUntil: new Date(publication.validUntil),
    };
  }

  const currentVersion =
    value.currentVersion && typeof value.currentVersion === "object"
      ? (() => {
          const current = value.currentVersion as Record<string, unknown>;
          if (
            typeof current.id !== "string" ||
            typeof current.version !== "number" ||
            typeof current.scope !== "string" ||
            typeof current.currency !== "string" ||
            typeof current.subtotalAmountMinor !== "number" ||
            typeof current.taxAmountMinor !== "number" ||
            typeof current.totalAmountMinor !== "number" ||
            typeof current.createdAt !== "string" ||
            !Array.isArray(current.lines)
          ) {
            throw new AppError(
              "QUOTE_COMMAND_RECEIPT_INVALID",
              "当前报价草稿版本回执不完整。",
              503,
            );
          }
          const revision = parseQuoteRevisionRecord(
            current.revision,
            "QUOTE_COMMAND_RECEIPT_INVALID",
          );
          const parsedSourceVersion =
            parseQuoteRevisionSourceVersion(
              current.revisionSourceVersion,
              "QUOTE_COMMAND_RECEIPT_INVALID",
            );
          const revisionSourceVersion =
            revision &&
            parsedSourceVersion &&
            parsedSourceVersion.id === revision.sourceVersionId
              ? parsedSourceVersion
              : null;
          return {
            id: current.id,
            version: current.version,
            status: parseQuoteVersionStatus(current.status),
            scope: current.scope,
            customerFacingNote: parseCustomerFacingNote(
              current.customerFacingNote,
              "QUOTE_COMMAND_RECEIPT_INVALID",
            ),
            currency: current.currency,
            subtotalAmountMinor: current.subtotalAmountMinor,
            taxAmountMinor: current.taxAmountMinor,
            totalAmountMinor: current.totalAmountMinor,
            createdAt: new Date(current.createdAt),
            submittedAt:
              typeof current.submittedAt === "string"
                ? new Date(current.submittedAt)
                : null,
            selectedConfiguration: parseQuoteSelectedConfiguration(
              current.selectedConfiguration,
            ),
            review: parseReview(current.review),
            publication: parsePublication(current.publication),
            revision,
            revisionSourceVersion,
            lines: current.lines.map((entry) => {
              const line = entry as Record<string, unknown>;
              if (
                typeof line.category !== "string" ||
                ![
                  "EQUIPMENT",
                  "INSTALLATION",
                  "CIVIL_SHAFT",
                  "TAX",
                ].includes(line.category) ||
                typeof line.description !== "string" ||
                typeof line.amountMinor !== "number" ||
                typeof line.sortOrder !== "number"
              ) {
                throw new AppError(
                  "QUOTE_COMMAND_RECEIPT_INVALID",
                  "报价草稿费用明细回执不完整。",
                  503,
                );
              }
              return {
                category: line.category as
                  | "EQUIPMENT"
                  | "INSTALLATION"
                  | "CIVIL_SHAFT"
                  | "TAX",
                description: line.description,
                amountMinor: line.amountMinor,
                sortOrder: line.sortOrder,
              };
            }),
          };
        })()
      : null;

  return {
    id: value.id,
    projectId: value.projectId,
    projectName: value.projectName,
    handoffId: value.handoffId,
    requirementId: value.requirementId,
    requirementVersion: value.requirementVersion,
    selectionRunId: value.selectionRunId,
    selectionStatus: value.selectionStatus,
    summary: typeof value.summary === "string" ? value.summary : null,
    currentVersion,
    versions: value.versions.map((entry) => {
      const version = entry as Record<string, unknown>;
      if (
        typeof version.id !== "string" ||
        typeof version.version !== "number" ||
        typeof version.totalAmountMinor !== "number" ||
        typeof version.createdAt !== "string"
      ) {
        throw new AppError(
          "QUOTE_COMMAND_RECEIPT_INVALID",
          "报价草稿版本历史回执不完整。",
          503,
        );
      }
      return {
        id: version.id,
        version: version.version,
        status: parseQuoteVersionStatus(version.status),
        customerFacingNote: parseCustomerFacingNote(
          version.customerFacingNote,
          "QUOTE_COMMAND_RECEIPT_INVALID",
        ),
        totalAmountMinor: version.totalAmountMinor,
        createdAt: new Date(version.createdAt),
        submittedAt:
          typeof version.submittedAt === "string"
            ? new Date(version.submittedAt)
            : null,
        selectedConfiguration: parseQuoteSelectedConfiguration(
          version.selectedConfiguration,
        ),
        review: parseReview(version.review),
        publication: parsePublication(version.publication),
        revision: parseQuoteRevisionRecord(
          version.revision,
          "QUOTE_COMMAND_RECEIPT_INVALID",
        ),
      };
    }),
  };
}

export async function executeQuoteDraftReadCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId: string;
  config: SalesCommandSigningConfig;
}): Promise<QuoteDraftView | null> {
  const payloadCanonical = [
    canonicalFieldV2("QUOTE_DRAFT_READ"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(input.handoffId),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "QUOTE_DRAFT_READ",
    projectId: input.projectId,
    objectId: input.handoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
    SELECT outcome,payload
    FROM sales_command.app_sales_get_quote_draft_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${input.handoffId},
      ${payloadCanonical}
    )
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "QUOTE_COMMAND_RESULT_UNKNOWN",
      "报价草稿读取命令没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome === "NOT_FOUND") {
    return null;
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  return parseQuoteDraftView(row.payload);
}

function parseSalesHandoffReadPayload(
  payload: unknown,
): SalesHandoffCommandReadRecord {
  if (!payload || typeof payload !== "object") {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售读取命令回执不完整。",
      503,
    );
  }
  const value = payload as Record<string, unknown>;
  if (
    typeof value.id !== "string" ||
    typeof value.projectId !== "string" ||
    typeof value.projectName !== "string" ||
    typeof value.status !== "string" ||
    typeof value.createdAt !== "string" ||
    typeof value.updatedAt !== "string" ||
    typeof value.contextState !== "string" ||
    !Array.isArray(value.notes)
  ) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售读取命令回执字段不完整。",
      503,
    );
  }
  const rawAssignmentVersion = value.assignmentVersion;
  if (
    rawAssignmentVersion !== undefined &&
    rawAssignmentVersion !== null &&
    (typeof rawAssignmentVersion !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(rawAssignmentVersion))
  ) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售读取命令的分配版本字段无效。",
      503,
    );
  }
  return {
    id: value.id,
    projectId: value.projectId,
    projectName: value.projectName,
    boundRequirementId:
      typeof value.boundRequirementId === "string"
        ? value.boundRequirementId
        : null,
    boundSelectionRunId:
      typeof value.boundSelectionRunId === "string"
        ? value.boundSelectionRunId
        : null,
    assignedToId:
      typeof value.assignedToId === "string"
        ? value.assignedToId
        : null,
    assignmentVersion:
      typeof rawAssignmentVersion === "string"
        ? rawAssignmentVersion
        : null,
    status: value.status as SalesHandoffCommandReadRecord["status"],
    summary: typeof value.summary === "string" ? value.summary : null,
    budgetConcern:
      typeof value.budgetConcern === "string"
        ? value.budgetConcern
        : null,
    createdAt: new Date(value.createdAt),
    updatedAt: new Date(value.updatedAt),
    currentSelectionStatus:
      typeof value.currentSelectionStatus === "string"
        ? value.currentSelectionStatus
        : null,
    notes: value.notes.map((entry) => {
      const note = entry as Record<string, unknown>;
      if (
        typeof note.id !== "string" ||
        typeof note.contactStatus !== "string" ||
        typeof note.note !== "string" ||
        typeof note.createdAt !== "string"
      ) {
        throw new AppError(
          "SALES_COMMAND_RECEIPT_INVALID",
          "销售读取命令备注回执不完整。",
          503,
        );
      }
      return {
        id: note.id,
        contactStatus: note.contactStatus,
        note: note.note,
        statusAfter:
          typeof note.statusAfter === "string" ? note.statusAfter : null,
        createdAt: new Date(note.createdAt),
      };
    }),
    contextState: value.contextState,
    currentRequirementId:
      typeof value.currentRequirementId === "string"
        ? value.currentRequirementId
        : null,
    currentSelectionRunId:
      typeof value.currentSelectionRunId === "string"
        ? value.currentSelectionRunId
        : null,
  };
}

function mapSalesReadRow(
  row: SalesReadCommandRow | undefined,
  allowNotFound: boolean,
): SalesHandoffCommandReadRecord | null {
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售读取命令没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome === "NOT_FOUND" && allowNotFound) {
    return null;
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  return parseSalesHandoffReadPayload(row.payload);
}

function parseCustomerSalesHandoffProgress(
  payload: unknown,
): CustomerSalesHandoffProgress {
  if (!payload || typeof payload !== "object") {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "客户交接进度命令回执不完整。",
      503,
    );
  }
  const value = payload as Record<string, unknown>;
  const validStates = new Set<CustomerSalesHandoffProgressState>([
    "NONE",
    "WAITING_ASSIGNMENT",
    "WAITING_FOLLOW_UP",
    "IN_FOLLOW_UP",
    "CUSTOMER_RESPONDED",
    "CLOSED",
  ]);
  if (
    typeof value.projectId !== "string" ||
    typeof value.progressState !== "string" ||
    !validStates.has(value.progressState as CustomerSalesHandoffProgressState)
  ) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "客户交接进度命令回执字段不完整。",
      503,
    );
  }
  return {
    projectId: value.projectId,
    handoffId:
      typeof value.handoffId === "string" ? value.handoffId : null,
    progressState:
      value.progressState as CustomerSalesHandoffProgressState,
    status:
      value.status === null || typeof value.status === "string"
        ? (value.status as CustomerSalesHandoffProgress["status"])
        : null,
    summary:
      typeof value.summary === "string" ? value.summary : null,
    updatedAt:
      typeof value.updatedAt === "string"
        ? new Date(value.updatedAt)
        : null,
  };
}

export async function executeCustomerSalesHandoffProgressReadCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  config: SalesCommandSigningConfig;
}): Promise<CustomerSalesHandoffProgress> {
  const payloadCanonical = [
    canonicalFieldV2("CUSTOMER_HANDOFF_PROGRESS"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2("CURRENT"),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "CUSTOMER_HANDOFF_PROGRESS",
    projectId: input.projectId,
    objectId: "CURRENT",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
    SELECT outcome,payload
    FROM sales_command.app_get_customer_sales_handoff_progress_v1(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${payloadCanonical}
    )
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "客户交接进度命令没有返回结果。",
      503,
    );
  }
  if (row.outcome === "READ_REPLAY_REQUIRES_NEW_CLAIM") {
    throw new AppError(
      "SALES_COMMAND_READ_REPLAY_REQUIRES_NEW_CLAIM",
      "读取请求不能复用旧回执，请重新发起。",
      409,
      { outcome: row.outcome },
    );
  }
  if (row.outcome !== "OK") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  return parseCustomerSalesHandoffProgress(row.payload);
}

export async function executeSalesCurrentHandoffReadCommand(input: {
  identity: SalesCommandIdentity;
  projectId: string;
  handoffId?: string;
  config: SalesCommandSigningConfig;
}): Promise<SalesHandoffCommandReadRecord | null> {
  const targetHandoffId = input.handoffId ?? "CURRENT";
  const payloadCanonical = [
    canonicalFieldV2("SALES_GET_CONTEXT"),
    canonicalFieldV2(input.projectId),
    canonicalFieldV2(targetHandoffId),
  ].join("|");
  const signed = signSalesActorClaim({
    operation: "SALES_GET_CONTEXT",
    projectId: input.projectId,
    objectId: targetHandoffId,
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
    SELECT outcome,payload
    FROM sales_command.app_get_sales_handoff_context_v2(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.projectId},
      ${targetHandoffId}
    )
  `;
  return mapSalesReadRow(rows[0], true);
}

export async function executeSalesListCommand(input: {
  identity: SalesCommandIdentity;
  search: string;
  offset: number;
  pageSize: number;
  config: SalesCommandSigningConfig;
}): Promise<{
  total: number;
  handoffs: SalesHandoffCommandReadRecord[];
}> {
  const payloadCanonical = buildSalesListPayload(input);
  const signed = signSalesActorClaim({
    operation: "SALES_LIST",
    projectId: null,
    objectId: "SALES_LIST",
    identity: input.identity,
    payloadCanonical,
    config: input.config,
  });
  const rows = await prisma.$queryRaw<SalesReadCommandRow[]>`
    SELECT outcome,payload
    FROM sales_command.app_list_sales_handoffs_v2(
      ${JSON.stringify(signed.claim)}::jsonb,
      ${signed.signature}::bytea,
      ${input.search},
      ${input.offset}::integer,
      ${input.pageSize}::integer
    )
  `;
  const row = rows[0];
  if (!row) {
    throw new AppError(
      "SALES_COMMAND_RESULT_UNKNOWN",
      "销售列表命令没有返回结果。",
      503,
    );
  }
  if (row.outcome !== "OK" || !row.payload || typeof row.payload !== "object") {
    return mapRejectedCommand(row.outcome, null, {
      outcome: row.outcome,
      replayed: false,
    });
  }
  const payload = row.payload as {
    total?: unknown;
    handoffs?: unknown;
  };
  if (!Array.isArray(payload.handoffs)) {
    throw new AppError(
      "SALES_COMMAND_RECEIPT_INVALID",
      "销售列表命令回执不完整。",
      503,
    );
  }
  return {
    total:
      typeof payload.total === "number"
        ? payload.total
        : payload.handoffs.length,
    handoffs: payload.handoffs.map(parseSalesHandoffReadPayload),
  };
}
