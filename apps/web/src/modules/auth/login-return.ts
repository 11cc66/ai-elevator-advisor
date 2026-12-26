import type { Actor } from "@/modules/access/actor";
import {
  PERMISSIONS,
  type PermissionCode,
} from "@/modules/access/permissions";

const APP_ORIGIN = "https://app.invalid";
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const ALLOWED_PATH_ROOTS = [
  "/projects",
  "/admin",
  "/catalog",
  "/reports",
] as const;
const STAFF_PERMISSIONS = new Set<PermissionCode>([
  PERMISSIONS.CUSTOMER_READ,
  PERMISSIONS.CUSTOMER_MANAGE,
  PERMISSIONS.PROJECT_MANAGE,
  PERMISSIONS.CATALOG_MANAGE,
  PERMISSIONS.SALES_MANAGE,
  PERMISSIONS.QUOTE_REVIEW,
  PERMISSIONS.SURVEY_REVIEW,
  PERMISSIONS.SURVEY_EXECUTE,
  PERMISSIONS.AUDIT_READ,
]);

function isAllowedApplicationPath(pathname: string): boolean {
  return ALLOWED_PATH_ROOTS.some(
    (root) => pathname === root || pathname.startsWith(`${root}/`),
  );
}

export function normalizeLoginNextPath(
  value: string | string[] | undefined,
): string | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (
    !candidate ||
    candidate.length > 2_048 ||
    !candidate.startsWith("/") ||
    candidate.startsWith("//") ||
    candidate.includes("\\") ||
    CONTROL_CHARACTER_PATTERN.test(candidate)
  ) {
    return null;
  }

  try {
    const url = new URL(candidate, APP_ORIGIN);
    if (
      url.origin !== APP_ORIGIN ||
      /%(?:2f|5c)/i.test(url.pathname) ||
      url.pathname.includes("\\")
    ) {
      return null;
    }
    const decodedPath = decodeURIComponent(url.pathname);
    if (
      decodedPath.includes("\\") ||
      CONTROL_CHARACTER_PATTERN.test(decodedPath) ||
      !isAllowedApplicationPath(decodedPath)
    ) {
      return null;
    }
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

export function buildLoginReturnPath(
  pathname: string,
  searchParams: Record<string, string | string[] | undefined>,
  allowedKeys: readonly string[],
): string {
  const params = new URLSearchParams();
  for (const key of allowedKeys) {
    const value = searchParams[key];
    const firstValue = Array.isArray(value) ? value[0] : value;
    if (firstValue) {
      params.set(key, firstValue);
    }
  }
  const search = params.toString();
  return search ? `${pathname}?${search}` : pathname;
}

export function isStaffActor(actor: Actor): boolean {
  if (
    [...actor.globalPermissions].some((permission) =>
      STAFF_PERMISSIONS.has(permission),
    )
  ) {
    return true;
  }
  return [...actor.projectPermissions.values()].some((permissions) =>
    [...permissions].some((permission) =>
      STAFF_PERMISSIONS.has(permission),
    ),
  );
}

export function resolveLoginLandingPath(
  actor: Actor,
  requestedNext: string | string[] | undefined,
): string {
  return (
    normalizeLoginNextPath(requestedNext) ??
    (isStaffActor(actor) ? "/admin" : "/projects")
  );
}
