import { resolveProjectListReturnHref } from "@/modules/projects/list-filters";

type ChecklistReadState =
  | {
      state: "AVAILABLE";
      items: readonly { status: string }[];
    }
  | {
      state: "UNAVAILABLE";
    }
  | null;

export function getChecklistUploadHref(input: {
  projectId: string;
  projectStatus: string;
  canReadFiles: boolean;
  canUploadFiles: boolean;
  checklist: ChecklistReadState;
  projectListReturnTo?: string;
}): string | null {
  const hasPendingItem =
    input.checklist?.state === "AVAILABLE" &&
    input.checklist.items.some((item) => item.status === "PENDING");
  if (
    input.projectStatus === "ARCHIVED" ||
    !input.canReadFiles ||
    !input.canUploadFiles ||
    !hasPendingItem
  ) {
    return null;
  }
  const params = new URLSearchParams({
    returnTo: "checklist",
  });
  const projectListHref = resolveProjectListReturnHref(
    input.projectListReturnTo,
  );
  if (projectListHref !== "/projects") {
    params.set("projectListReturnTo", projectListHref);
  }
  return `/projects/${encodeURIComponent(
    input.projectId,
  )}/files?${params.toString()}#file-upload`;
}

export function getChecklistReturnHref(input: {
  projectId: string;
  returnTo: string | string[] | undefined;
  projectListReturnTo?: string | string[];
}): string | null {
  const returnTo = Array.isArray(input.returnTo)
    ? input.returnTo[0]
    : input.returnTo;
  if (returnTo !== "checklist") {
    return null;
  }
  const projectDetailHref =
    `/projects/${encodeURIComponent(input.projectId)}`;
  const projectListHref = resolveProjectListReturnHref(
    input.projectListReturnTo,
  );
  const detailWithListReturn =
    projectListHref === "/projects"
      ? projectDetailHref
      : `${projectDetailHref}?returnTo=${encodeURIComponent(
          projectListHref,
        )}`;
  return `${detailWithListReturn}#survey-checklist`;
}
