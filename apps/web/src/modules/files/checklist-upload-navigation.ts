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
  return (
    `/projects/${encodeURIComponent(input.projectId)}/files` +
    "?returnTo=checklist#file-upload"
  );
}

export function getChecklistReturnHref(input: {
  projectId: string;
  returnTo: string | string[] | undefined;
}): string | null {
  const returnTo = Array.isArray(input.returnTo)
    ? input.returnTo[0]
    : input.returnTo;
  if (returnTo !== "checklist") {
    return null;
  }
  return `/projects/${encodeURIComponent(input.projectId)}#survey-checklist`;
}
