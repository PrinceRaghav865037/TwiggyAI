import { defineConfig } from "vitest/config";

// Make DB-backed tests see the same root .env as the app (no-op if absent).
try {
  process.loadEnvFile(new URL("../../.env", import.meta.url));
} catch {
  /* no .env */
}

export default defineConfig({ test: { include: ["tests/**/*.test.ts"], testTimeout: 30000, fileParallelism: false } });
