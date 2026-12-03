import { defineConfig } from "@playwright/test";

const baseURL =
  process.env.E2E_EXTERNAL_BASE_URL ??
  "http://localhost:3396";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: {
    baseURL,
    channel: "chrome",
    extraHTTPHeaders: {
      Origin: baseURL,
    },
    trace: "retain-on-failure",
  },
});
