import {
  PHASE_DEVELOPMENT_SERVER,
  PHASE_PRODUCTION_BUILD,
  PHASE_PRODUCTION_SERVER,
} from "next/constants";
import { afterEach, describe, expect, it } from "vitest";

import nextConfig from "../next.config";

const previousDistDir = process.env.P13_NEXT_DIST_DIR;

afterEach(() => {
  if (previousDistDir === undefined) {
    delete process.env.P13_NEXT_DIST_DIR;
  } else {
    process.env.P13_NEXT_DIST_DIR = previousDistDir;
  }
});

describe("isolated preview Next config", () => {
  it("disables mcpServer only in development and keeps preview dist dirs separate", () => {
    process.env.P13_NEXT_DIST_DIR = ".p13-releases/deepseek-preview-a";
    const previewA = nextConfig(PHASE_DEVELOPMENT_SERVER);

    process.env.P13_NEXT_DIST_DIR = ".p13-releases/deepseek-preview-b";
    const previewB = nextConfig(PHASE_DEVELOPMENT_SERVER);

    expect(previewA.distDir).toBe(".p13-releases/deepseek-preview-a");
    expect(previewB.distDir).toBe(".p13-releases/deepseek-preview-b");
    expect(previewB.distDir).not.toBe(previewA.distDir);
    expect(previewA.experimental).toEqual({ mcpServer: false });
    expect(previewB.experimental).toEqual({ mcpServer: false });

    const productionBuild = nextConfig(PHASE_PRODUCTION_BUILD);
    const productionServer = nextConfig(PHASE_PRODUCTION_SERVER);

    expect(productionBuild.distDir).toBe(
      ".p13-releases/deepseek-preview-b",
    );
    expect(productionBuild).not.toHaveProperty("experimental");
    expect(productionServer).not.toHaveProperty("experimental");
  });
});
