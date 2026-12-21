import { defineConfig } from "prisma/config";

// Prisma 7: the connection URL for the CLI (migrate, db pull, ...) lives here.
// The CLI does not read .env by itself, so load the repo-root .env explicitly
// (silently skipped on CI/Render where real env vars are already set).
try {
  process.loadEnvFile(new URL("../../.env", import.meta.url));
} catch {
  /* no .env file: rely on the process environment */
}

// Supabase: runtime traffic uses the pooled DATABASE_URL (transaction pooler, :6543),
// but MIGRATIONS need a session-capable connection, so the CLI prefers DIRECT_URL
// (direct :5432, or the session-mode pooler :5432). Falls back to DATABASE_URL for
// plain Postgres (local / Neon) where only one URL exists.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.DIRECT_URL || process.env.DATABASE_URL || "" },
});
