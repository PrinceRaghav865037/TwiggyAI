import { defineConfig, devices } from "@playwright/test";

const API = "http://localhost:4010", WEB = "http://localhost:3100";

// Real browser (installed Chrome), real Next.js app, real Express API + MCP + Postgres.
// Only the LLM is a deterministic script (apps/api/tests/e2e/e2e-server.ts).
export default defineConfig({
  testDir: "./e2e", timeout: 120_000, expect: { timeout: 20_000 }, workers: 1, retries: 0, reporter: [["list"]],
  globalSetup: "./e2e/global-setup.ts", globalTeardown: "./e2e/global-teardown.ts",
  use: { baseURL: WEB, channel: "chrome", trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [{ name: "desktop", use: { ...devices["Desktop Chrome"], channel: "chrome", viewport: { width: 1440, height: 900 } } }],
  webServer: [
    { command: "npx tsx --env-file=../../.env tests/e2e/e2e-server.ts", cwd: "../api", url: `${API}/health`, reuseExistingServer: false, timeout: 60_000, env: { PORT: "4010", CORS_ORIGINS: WEB } },
    { command: "npx next dev -p 3100", url: WEB, reuseExistingServer: false, timeout: 120_000, env: { NEXT_PUBLIC_API_URL: API } },
  ],
});
