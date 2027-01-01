import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://repomind:repomind@127.0.0.1:54329/repomind_test";

/**
 * E2E runs against the production build (`pnpm build` first) with the fake
 * profile and the separate test database.
 */
export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/integration/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "mobile", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: `pnpm start --port ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    // Live answers on (fake LLM). REGION_CHECK=header (never allowed in production) reads x-test-country,
    // which the specs send; the client IP comes from X-Envoy-External-Address as behind Northflank.
    env: { APP_PROFILE: "fake", DATABASE_URL: TEST_DATABASE_URL, LOG_LEVEL: "warn", LIVE_ASK_ENABLED: "true", REGION_CHECK: "header", TRUSTED_PROXY: "northflank" },
  },
});
