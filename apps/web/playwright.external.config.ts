import os from "node:os";
import path from "node:path";

import { defineConfig } from "@playwright/test";

const baseURL =
  process.env.E2E_EXTERNAL_BASE_URL ??
  "http://localhost:3396";
const configuredExpectTimeout = Number(
  process.env.PLAYWRIGHT_EXPECT_TIMEOUT_MS ?? "30000",
);
const expectTimeout =
  Number.isFinite(configuredExpectTimeout) &&
  configuredExpectTimeout > 0
    ? configuredExpectTimeout
    : 30_000;
const outputDir = path.resolve(
  process.env.PLAYWRIGHT_OUTPUT_DIR ??
    path.join(os.tmpdir(), "elevator-playwright-external"),
);

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  expect: {
    timeout: expectTimeout,
  },
  use: {
    baseURL,
    channel: "chrome",
    extraHTTPHeaders: {
      Origin: baseURL,
    },
    trace: "retain-on-failure",
  },
});
