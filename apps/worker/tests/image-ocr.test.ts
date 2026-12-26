import { deriveDocumentExtractionFields } from "@elevator/contracts";
import { describe, expect, it } from "vitest";

import {
  buildImageOcrBlocks,
  isWindowsLocalDemoImageOcrEnabled,
} from "../src/image-ocr.js";

describe("buildImageOcrBlocks", () => {
  it("maps OCR lines into positioned blocks, skips blank lines, and feeds ordinary fields", () => {
    const blocks = buildImageOcrBlocks([
      {
        text: "Building use: Residential",
        x: 51,
        y: 150,
        width: 539,
        height: 41,
      },
      { text: "   ", x: 0, y: 0, width: 0, height: 0 },
      { text: "Floors: 8", x: 51, y: 250, width: 188, height: 32 },
    ]);

    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      pageNumber: 1,
      blockIndex: 0,
      text: "Building use: Residential",
      sourceKind: "IMAGE_OCR",
      sourceRef: "image:ocr:line:0",
      characterCount: 25,
    });
    expect(blocks[0]?.positionData).toEqual({
      x: 51,
      y: 150,
      width: 539,
      height: 41,
    });
    expect(blocks[1]).toMatchObject({
      blockIndex: 1,
      text: "Floors: 8",
      sourceRef: "image:ocr:line:1",
    });

    const fields = deriveDocumentExtractionFields(blocks);
    expect(
      fields.find((field) => field.fieldKey === "buildingUse"),
    ).toMatchObject({
      fieldClassification: "ORDINARY",
      initialStatus: "EXTRACTED",
      originalNormalizedValue: "住宅",
      pageNumber: 1,
      sourceRefs: [
        expect.objectContaining({ sourceRef: "image:ocr:line:0" }),
      ],
    });
    expect(
      fields.find((field) => field.fieldKey === "floorCount"),
    ).toMatchObject({
      fieldClassification: "ORDINARY",
      originalNormalizedValue: 8,
    });
    expect(
      fields.some((field) => field.fieldKey === "shaftWidthMm"),
    ).toBe(false);
  });
});

describe("isWindowsLocalDemoImageOcrEnabled", () => {
  const demoEnv = {
    platform: "win32" as NodeJS.Platform,
    nodeEnv: "test",
    fileAccessMode: "test",
    testDatabaseName: "elevator_mvp_preview_demo",
    testDatabaseMarker: "MVP_PREVIEW_R1_MARKER_0123456789ABCDEF",
  };

  it("enables OCR only in the Windows isolated demo mode", () => {
    expect(isWindowsLocalDemoImageOcrEnabled(demoEnv)).toBe(true);
  });

  it("does not start OCR in an ordinary worker configuration", () => {
    expect(
      isWindowsLocalDemoImageOcrEnabled({
        ...demoEnv,
        fileAccessMode: "enforce",
      }),
    ).toBe(false);
    expect(
      isWindowsLocalDemoImageOcrEnabled({
        ...demoEnv,
        testDatabaseName: undefined,
      }),
    ).toBe(false);
    expect(
      isWindowsLocalDemoImageOcrEnabled({
        ...demoEnv,
        testDatabaseMarker: "",
      }),
    ).toBe(false);
    expect(
      isWindowsLocalDemoImageOcrEnabled({
        ...demoEnv,
        nodeEnv: "production",
      }),
    ).toBe(false);
    expect(
      isWindowsLocalDemoImageOcrEnabled({
        ...demoEnv,
        platform: "linux",
      }),
    ).toBe(false);
  });
});
