import { deriveDocumentExtractionFields } from "@elevator/contracts";
import { describe, expect, it } from "vitest";

import { buildImageOcrBlocks } from "../src/image-ocr.js";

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
