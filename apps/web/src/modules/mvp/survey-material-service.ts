import { prisma } from "@/server/prisma";

export interface ProjectSurveyMaterialFacts {
  projectId: string;
  fileCount: number;
  hasFiles: boolean;
}

export async function loadProjectSurveyMaterialFacts(
  projectIds: readonly string[],
): Promise<Map<string, ProjectSurveyMaterialFacts>> {
  const uniqueProjectIds = [
    ...new Set(projectIds.map((projectId) => projectId.trim())),
  ].filter(Boolean);
  const result = new Map<string, ProjectSurveyMaterialFacts>(
    uniqueProjectIds.map((projectId) => [
      projectId,
      { projectId, fileCount: 0, hasFiles: false },
    ]),
  );
  if (uniqueProjectIds.length === 0) {
    return result;
  }

  const files = await prisma.file.findMany({
    where: {
      projectId: { in: uniqueProjectIds },
      status: "ACTIVE",
      currentVersionId: { not: null },
    },
    select: { projectId: true },
  });
  for (const file of files) {
    const current = result.get(file.projectId);
    if (!current) {
      continue;
    }
    result.set(file.projectId, {
      projectId: file.projectId,
      fileCount: current.fileCount + 1,
      hasFiles: true,
    });
  }
  return result;
}
