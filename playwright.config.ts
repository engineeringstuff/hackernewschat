import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./test/e2e",
  retries: 1,
  use: {
    channel: "chromium",
    baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:9001"
  },
  webServer: {
    command: "npm run dev:test",
    url: "http://127.0.0.1:9001/api/health",
    reuseExistingServer: false,
    timeout: 120_000
  }
});
