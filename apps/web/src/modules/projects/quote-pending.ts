import type { Actor } from "@/modules/access/actor";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import {
  executeCustomerQuotePendingListCommand,
  readSalesCommandSigningConfig,
  type SalesCommandIdentity,
  type SalesCommandSigningConfig,
} from "@/modules/mvp/sales-command-claim";

export type CustomerQuotePendingListReadState =
  | {
      state: "AVAILABLE";
      projectIds: readonly string[];
    }
  | {
      state: "UNAVAILABLE";
      projectIds: [];
    };

export function readOptionalQuotePendingSigningConfig(
  env: NodeJS.ProcessEnv = process.env,
): SalesCommandSigningConfig | null {
  try {
    return readSalesCommandSigningConfig(env);
  } catch {
    return null;
  }
}

export async function loadCustomerQuotePendingListState(input: {
  identity: SalesCommandIdentity;
  config: SalesCommandSigningConfig | null;
}): Promise<CustomerQuotePendingListReadState> {
  if (!input.config) {
    return { state: "UNAVAILABLE", projectIds: [] };
  }
  try {
    const projectIds = await executeCustomerQuotePendingListCommand({
      identity: input.identity,
      config: input.config,
    });
    return { state: "AVAILABLE", projectIds };
  } catch {
    // The badge is optional list decoration. Fail closed to no badges so the
    // core project list remains usable when the batch read cannot run.
    return { state: "UNAVAILABLE", projectIds: [] };
  }
}

export function isQuotePendingBadgeVisible(input: {
  actor: Actor;
  project: { id: string; status: string };
  pendingProjectIds: ReadonlySet<string>;
}): boolean {
  return (
    input.project.status !== "ARCHIVED" &&
    input.pendingProjectIds.has(input.project.id) &&
    canAccessProject(
      input.actor,
      input.project.id,
      PERMISSIONS.QUOTE_RESPOND,
    )
  );
}
