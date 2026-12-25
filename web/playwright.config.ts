import { defineConfig } from "@playwright/test";

/**
 * Backend/API & smoke E2E configuration.
 * Tests run strictly against the existing UI and HTTP APIs — never modify frontend files.
 * Start the target server first or override BASE_URL (e.g. `BASE_URL=http://localhost:3000`).
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: process.env.BASE_URL ?? "http://localhost:3000",
    trace: "on-first-retry",
  },
});
