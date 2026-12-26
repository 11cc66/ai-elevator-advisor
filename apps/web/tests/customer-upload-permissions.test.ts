import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(process.cwd(), "../..");

function read(relativePath: string): string {
  return fs.readFileSync(
    path.join(repositoryRoot, relativePath),
    "utf8",
  );
}

describe("customer project upload candidate", () => {
  it("grants only the project CUSTOMER role read and upload file permissions", () => {
    const seed = read("apps/web/scripts/seed-mvp-roles.ts");
    const customerRole = seed.match(
      /code:\s*"CUSTOMER"[\s\S]*?\n  \{/,
    )?.[0];

    expect(customerRole).toBeDefined();
    expect(customerRole).toContain("PERMISSIONS.FILE_READ");
    expect(customerRole).toContain("PERMISSIONS.FILE_UPLOAD");
    expect(customerRole).not.toContain("PERMISSIONS.FILE_PROCESS");
    expect(customerRole).not.toContain(
      "PERMISSIONS.FILE_UNSCANNED_TEST_ACCESS",
    );
  });

  it("reuses the persisted idempotency key and upload intent", () => {
    const form =
      read(
        "apps/web/src/app/projects/[projectId]/files/file-upload-form.tsx",
      ) +
      "\n" +
      read("apps/web/src/modules/files/web-upload-client.ts");

    expect(form).toContain("sessionStorage");
    expect(form).toContain(
      '"Idempotency-Key": input.idempotencyKey',
    );
    expect(form).toContain(
      "idempotencyKey: draft.idempotencyKey",
    );
    expect(form).toContain("draft.intent!.uploadPath");
    expect(form).not.toContain("Date.parse(draft.intent.expiresAt)");
    expect(form).toContain(
      'uploadError.code !== "UPLOAD_INTENT_RESTART_REQUIRED"',
    );
  });

  it("claims enqueue only from an explicit queue confirmation", () => {
    const form =
      read(
        "apps/web/src/app/projects/[projectId]/files/file-upload-form.tsx",
      ) +
      "\n" +
      read("apps/web/src/modules/files/web-upload-client.ts");

    expect(form).toContain(
      'uploaded.recognitionQueue.status === "CONFIRMED"',
    );
    expect(form).toContain("识别任务已确认入队");
    expect(form).toContain(
      "文件 ${uploaded.fileVersion.fileId}",
    );
    expect(form).not.toContain(
      "文件版本 ${uploaded.fileVersion.fileId}",
    );
    expect(form).not.toContain(
      'uploaded.fileVersion.recognitionStatus === "QUEUED"',
    );
  });
});
