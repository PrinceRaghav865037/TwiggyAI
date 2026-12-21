import { defineConfig } from "vitest/config";

// Make DB-backed tests see the same root .env as the app (no-op if absent).
try {
  process.loadEnvFile(new URL("../../.env", import.meta.url));
} catch {
  /* no .env */
}

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 90_000,
    hookTimeout: 90_000,
    fileParallelism: false,
    // Pin the knobs the lifecycle/confirmation tests depend on, whatever .env says.
    env: { SIM_STEP_SECONDS: "20", CONFIRMATION_TTL_SECONDS: "300", ENFORCE_OPEN_HOURS: "false", ENABLE_EVAL_TOKEN: "true" },
  },
});
