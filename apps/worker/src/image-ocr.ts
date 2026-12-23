import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { z } from "zod";

import type { CompletionBlock } from "./file-processing-state.js";

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 30_000;
const OCR_LANGUAGE = "en-US";

export interface ImageOcrLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ImageOcrOutcome =
  | { status: "RECOGNIZED"; language: string; lines: ImageOcrLine[] }
  | { status: "UNAVAILABLE"; reason: string }
  | { status: "FAILED"; reason: string };

export interface ImageOcrInput {
  bytes: Uint8Array;
  mimeType: string;
  timeoutMs?: number;
}

export interface ImageOcrModeEnv {
  platform?: NodeJS.Platform;
  nodeEnv?: string;
  fileAccessMode?: string;
  testDatabaseName?: string;
  testDatabaseMarker?: string;
}

/**
 * WinRT OCR 只在现有 Windows 本机隔离演示模式运行：
 * win32 + 非生产 + FILE_ACCESS_MODE=test + 受控测试库标识（runner 注入）。
 * 普通 Worker（生产式配置、enforce 文件访问模式）不会启动 OCR。
 */
export function isWindowsLocalDemoImageOcrEnabled(
  input: ImageOcrModeEnv,
): boolean {
  const platform = input.platform ?? process.platform;
  if (platform !== "win32") {
    return false;
  }
  if (input.nodeEnv === "production") {
    return false;
  }
  if (input.fileAccessMode !== "test") {
    return false;
  }
  if (
    !input.testDatabaseName?.trim() ||
    !input.testDatabaseMarker?.trim()
  ) {
    return false;
  }
  return true;
}

const ocrResultSchema = z.object({
  language: z.string().min(1).max(40),
  lines: z.array(
    z.object({
      text: z.string(),
      x: z.number().finite(),
      y: z.number().finite(),
      width: z.number().finite(),
      height: z.number().finite(),
    }),
  ),
});

function resolveOcrScriptPath(): string {
  return fileURLToPath(
    new URL("../scripts/win-image-ocr.ps1", import.meta.url),
  );
}

export function buildImageOcrBlocks(
  lines: readonly ImageOcrLine[],
): CompletionBlock[] {
  const blocks: CompletionBlock[] = [];
  for (const line of lines) {
    const text = line.text.replace(/\s+/g, " ").trim();
    if (!text) {
      continue;
    }
    const blockIndex = blocks.length;
    blocks.push({
      pageNumber: 1,
      blockIndex,
      text,
      sourceKind: "IMAGE_OCR",
      sourceRef: `image:ocr:line:${blockIndex}`,
      positionData: {
        x: line.x,
        y: line.y,
        width: line.width,
        height: line.height,
      },
      characterCount: text.length,
    });
  }
  return blocks;
}

/**
 * Windows 本机 OCR（WinRT OcrEngine）。只读取图片像素里的文字，
 * 不依据文件名或任何预置答案；非 Windows 或 OCR 不可用时返回 UNAVAILABLE。
 */
export async function recognizeImageText(
  input: ImageOcrInput,
): Promise<ImageOcrOutcome> {
  if (process.platform !== "win32") {
    return { status: "UNAVAILABLE", reason: "PLATFORM_UNSUPPORTED" };
  }
  const extension = input.mimeType === "image/jpeg" ? ".jpg" : ".png";
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let tempDirectory: string | null = null;
  try {
    tempDirectory = await fs.mkdtemp(
      path.join(os.tmpdir(), "elevator-ocr-"),
    );
    const imagePath = path.join(tempDirectory, `capture${extension}`);
    await fs.writeFile(imagePath, input.bytes);
    const { stdout } = await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        resolveOcrScriptPath(),
        "-ImagePath",
        imagePath,
        "-Language",
        OCR_LANGUAGE,
      ],
      {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      },
    );
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stdout.trim());
    } catch {
      return { status: "FAILED", reason: "OCR_OUTPUT_PARSE_ERROR" };
    }
    const parsed = ocrResultSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return { status: "FAILED", reason: "OCR_OUTPUT_SCHEMA_REJECTED" };
    }
    return {
      status: "RECOGNIZED",
      language: parsed.data.language,
      lines: parsed.data.lines,
    };
  } catch (error) {
    const stderr =
      typeof error === "object" &&
      error !== null &&
      "stderr" in error &&
      typeof (error as { stderr?: unknown }).stderr === "string"
        ? (error as { stderr: string }).stderr
        : "";
    if (stderr.includes("OCR_ENGINE_UNAVAILABLE")) {
      return { status: "UNAVAILABLE", reason: "OCR_ENGINE_UNAVAILABLE" };
    }
    const killed =
      typeof error === "object" &&
      error !== null &&
      "killed" in error &&
      (error as { killed?: unknown }).killed === true;
    if (killed) {
      return { status: "FAILED", reason: "OCR_TIMEOUT" };
    }
    return { status: "FAILED", reason: "OCR_PROCESS_ERROR" };
  } finally {
    if (tempDirectory) {
      await fs
        .rm(tempDirectory, { recursive: true, force: true })
        .catch(() => undefined);
    }
  }
}
