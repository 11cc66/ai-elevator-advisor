import type {
  InstallationScenario,
  RequirementDraft,
} from "@elevator/contracts";
import type {
  SelectionProduct,
  SelectionResult,
} from "../../../../../packages/selection-engine/src/index";
import type { SalesHandoffSelectionState } from "../workbench/selection-consistency";

export interface ConversationSummary {
  id: string;
  projectId: string;
  provider: "MOCK" | "REAL_PROVIDER";
  status: "ACTIVE" | "CLOSED";
  createdAt: Date;
  messageCount: number;
  latestMessage: string | null;
}

export interface AdvisorMessageRecord {
  id: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  provider: "MOCK" | "REAL_PROVIDER";
  structuredPayload: unknown;
  createdAt: Date;
}

export interface RequirementRecord {
  id: string;
  projectId: string;
  conversationId: string | null;
  installationScenario: InstallationScenario;
  status: "DRAFT" | "CUSTOMER_CONFIRMED";
  version: number;
  fields: RequirementDraft;
  missingFields: string[];
  professionalReviewRequired: boolean;
  updatedAt: Date;
}

export interface CatalogProductRecord extends SelectionProduct {
  configurationCode: string;
  description?: string;
  sourceReference?: string;
  candidateVersion: string;
  specificationId: string;
  specificationVersion: number;
  priceVersion: number | null;
  updatedAt: Date;
}

export interface SelectionRunRecord {
  id: string;
  projectId: string;
  requirementId: string;
  status: "COMPLETED" | "NO_VALID_MATCH";
  rulesVersion: string;
  result: SelectionResult;
  inputSnapshot?: unknown;
  requirement?: RequirementRecord | null;
  createdAt: Date;
}

export type SelectionRunPublicDto = Pick<
  SelectionRunRecord,
  | "id"
  | "projectId"
  | "requirementId"
  | "status"
  | "rulesVersion"
  | "result"
  | "createdAt"
>;

export interface SalesHandoffRecord {
  id: string;
  projectId: string;
  projectName: string;
  status:
    | "PENDING_FOLLOW_UP"
    | "IN_FOLLOW_UP"
    | "CUSTOMER_RESPONDED"
    | "CLOSED";
  summary: string | null;
  budgetConcern: string | null;
  boundRequirementId: string | null;
  boundSelectionRunId: string | null;
  assignedToId: string | null;
  assignmentVersion?: string | null;
  createdAt: Date;
  updatedAt: Date;
  requirement: RequirementRecord | null;
  selectionState: SalesHandoffSelectionState;
  selectionActionable: boolean;
  currentSelectionStatus: SelectionRunRecord["status"] | null;
  handoffRequiresReview: boolean;
  selectionRuns: Array<
    Pick<
      SelectionRunRecord,
      | "id"
      | "requirementId"
      | "status"
      | "rulesVersion"
      | "result"
      | "createdAt"
    > & {
      projectId?: string;
      inputSnapshot?: unknown;
    }
  >;
  selectionRun: Pick<
    SelectionRunRecord,
    "id" | "requirementId" | "status" | "result" | "createdAt"
  > | null;
  notes: Array<{
    id: string;
    contactStatus: string;
    note: string;
    createdAt: Date;
  }>;
  followUpNotes: Array<{
    id: string;
    contactStatus: string;
    note: string;
    createdAt: Date;
  }>;
  reviewSummary?: {
    snapshotState:
      | "NOT_SHARED"
      | "SNAPSHOT_EMPTY"
      | "SNAPSHOT_ITEMS"
      | "LEGACY_NO_SNAPSHOT";
    items: Array<{
      fieldLabel: string;
      reviewStatus: string;
    }>;
  };
}

export type WorkbenchSalesHandoffView = Pick<
  SalesHandoffRecord,
  | "id"
  | "status"
  | "summary"
  | "budgetConcern"
  | "boundRequirementId"
  | "boundSelectionRunId"
> & {
  updatedAt: Date;
};
