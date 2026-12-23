import Link from "next/link";

import { StatusBadge } from "@/components/status-badge";
import { PERMISSIONS } from "@/modules/access/permissions";
import { canAccessProject } from "@/modules/access/policy";
import { buildLoginReturnPath } from "@/modules/auth/login-return";
import { requireProjectPageAccess } from "@/modules/auth/page-session";
import { listProjectFiles } from "@/modules/files/file-query-service";
import {
  getFileIntegrityPresentation,
  getFileRecognitionPresentation,
  getFileScanPresentation,
  getFileValidationPresentation,
} from "@/modules/files/file-status-presentation";
import {
  getChecklistFileDetailHref,
  getChecklistReturnHref,
  parseChecklistNavigationContext,
} from "@/modules/files/checklist-upload-navigation";

import { FileUploadForm } from "./file-upload-form";

export const dynamic = "force-dynamic";

function formatSize(sizeBytes: string | undefined): string {
  if (!sizeBytes) {
    return "无版本";
  }

  const bytes = Number(sizeBytes);
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
    : `${Math.ceil(bytes / 1024)} KiB`;
}

export default async function ProjectFilesPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams?: Promise<{
    returnTo?: string | string[];
    returnQ?: string | string[];
    returnStatus?: string | string[];
    projectListReturnTo?: string | string[];
  }>;
}) {
  const { projectId } = await params;
  const query = searchParams ? await searchParams : {};
  const checklistContext = parseChecklistNavigationContext(query);
  const checklistReturnHref = getChecklistReturnHref({
    projectId,
    returnTo: query.returnTo,
    returnQ: query.returnQ,
    returnStatus: query.returnStatus,
    projectListReturnTo: query.projectListReturnTo,
  });
  const authNextPath = buildLoginReturnPath(
    `/projects/${encodeURIComponent(projectId)}/files`,
    query,
    [
      "returnTo",
      "returnQ",
      "returnStatus",
      "projectListReturnTo",
    ],
  );
  const { actor } = await requireProjectPageAccess(
    projectId,
    PERMISSIONS.FILE_READ,
    authNextPath,
  );
  const canUpload = canAccessProject(
    actor,
    projectId,
    PERMISSIONS.FILE_UPLOAD,
  );
  const files = await listProjectFiles(projectId);

  return (
    <main className="mx-auto min-h-screen w-full max-w-6xl px-6 py-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-cyan-800">项目资料</p>
          <h1 className="mt-2 text-3xl font-semibold">文件与版本</h1>
          <p className="mt-2 text-slate-600">
            仅展示数据库记录的安全状态。未扫描文件不会显示为已清洁。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {checklistReturnHref ? (
            <Link
              className="admin-button-secondary max-sm:inline-flex max-sm:min-h-11 max-sm:items-center"
              href={checklistReturnHref}
            >
              返回待补清单
            </Link>
          ) : null}
          <Link
            className="admin-button-secondary"
            href={`/projects/${projectId}/files/diff`}
          >
            两版 PDF 差异核对
          </Link>
          <Link
            className="text-sm text-cyan-800"
            href={`/admin/projects/${projectId}`}
          >
            返回项目详情
          </Link>
        </div>
      </header>

      {canUpload ? (
        <FileUploadForm
          mobileTouchTarget={Boolean(checklistReturnHref)}
          projectId={projectId}
        />
      ) : null}

      <section className="mt-8 overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {files.length === 0 ? (
          <p className="p-6 text-slate-500" data-file-list-empty="NO_FILES">
            当前项目尚无文件。
          </p>
        ) : (
          <>
            <div className="divide-y divide-slate-100 md:hidden">
              {files.map((file) => {
                const validation = getFileValidationPresentation(
                  file.currentVersion?.validationStatus,
                );
                const scan = getFileScanPresentation(
                  file.currentVersion?.malwareScanStatus,
                );
                const integrity = getFileIntegrityPresentation(
                  file.currentVersion?.integrityStatus,
                );
                const recognition = getFileRecognitionPresentation(
                  file.currentVersion?.recognitionStatus,
                );

                return (
                  <article
                    className="min-w-0 p-5"
                    data-file-id={file.id}
                    data-mobile-file-card
                    key={file.id}
                  >
                    <Link
                      className="block min-w-0 break-words font-semibold leading-6 text-cyan-800 [overflow-wrap:anywhere]"
                      data-file-detail-link
                      href={
                        checklistContext
                          ? getChecklistFileDetailHref(
                              projectId,
                              file.id,
                              checklistContext,
                            )
                          : `/projects/${projectId}/files/${file.id}`
                      }
                    >
                      {file.displayName}
                    </Link>
                    <p className="mt-1 text-xs text-slate-500">
                      {file.dataClassification}
                    </p>
                    <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                      <div>
                        <dt className="text-xs text-slate-500">当前版本</dt>
                        <dd className="mt-1 font-medium">
                          {file.currentVersion
                            ? `v${file.currentVersion.versionNumber}`
                            : "无"}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-500">大小</dt>
                        <dd className="mt-1 font-medium">
                          {formatSize(file.currentVersion?.sizeBytes)}
                        </dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="text-xs text-slate-500">识别状态</dt>
                        <dd
                          className="mt-1"
                          data-file-recognition-status
                        >
                          <StatusBadge {...recognition} />
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-500">基础校验</dt>
                        <dd className="mt-1" data-file-validation-status>
                          <StatusBadge {...validation} />
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-slate-500">病毒扫描</dt>
                        <dd className="mt-1" data-file-scan-status>
                          <StatusBadge {...scan} />
                        </dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="text-xs text-slate-500">完整性</dt>
                        <dd className="mt-1" data-file-integrity-status>
                          <StatusBadge {...integrity} />
                        </dd>
                      </div>
                    </dl>
                    <Link
                      className="admin-button mt-4 inline-flex min-h-11 items-center"
                      href={
                        checklistContext
                          ? getChecklistFileDetailHref(
                              projectId,
                              file.id,
                              checklistContext,
                            )
                          : `/projects/${projectId}/files/${file.id}`
                      }
                    >
                      打开文件详情
                    </Link>
                  </article>
                );
              })}
            </div>
            <div className="hidden overflow-x-auto md:block" data-file-table>
              <table className="w-full min-w-[1000px] text-left text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-3">文件名</th>
                    <th className="px-4 py-3">当前版本</th>
                    <th className="px-4 py-3">大小</th>
                    <th className="px-4 py-3">基础校验</th>
                    <th className="px-4 py-3">病毒扫描</th>
                    <th className="px-4 py-3">完整性</th>
                    <th className="px-4 py-3">识别状态</th>
                    <th className="px-4 py-3">版本数</th>
                  </tr>
                </thead>
                <tbody>
                  {files.map((file) => {
                    const validation = getFileValidationPresentation(
                      file.currentVersion?.validationStatus,
                    );
                    const scan = getFileScanPresentation(
                      file.currentVersion?.malwareScanStatus,
                    );
                    const integrity = getFileIntegrityPresentation(
                      file.currentVersion?.integrityStatus,
                    );
                    const recognition = getFileRecognitionPresentation(
                      file.currentVersion?.recognitionStatus,
                    );

                    return (
                      <tr
                        className="border-t border-slate-100"
                        data-file-id={file.id}
                        key={file.id}
                      >
                        <td className="px-4 py-3">
                          <Link
                            className="break-words font-medium text-cyan-800 [overflow-wrap:anywhere]"
                            data-file-detail-link
                            href={
                              checklistContext
                                ? getChecklistFileDetailHref(
                                    projectId,
                                    file.id,
                                    checklistContext,
                                  )
                                : `/projects/${projectId}/files/${file.id}`
                            }
                          >
                            {file.displayName}
                          </Link>
                          <p className="mt-1 text-xs text-slate-500">
                            {file.dataClassification}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          {file.currentVersion
                            ? `v${file.currentVersion.versionNumber}`
                            : "无"}
                        </td>
                        <td className="px-4 py-3">
                          {formatSize(file.currentVersion?.sizeBytes)}
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge {...validation} />
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge {...scan} />
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge {...integrity} />
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge {...recognition} />
                        </td>
                        <td className="px-4 py-3">{file._count.versions}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </main>
  );
}
