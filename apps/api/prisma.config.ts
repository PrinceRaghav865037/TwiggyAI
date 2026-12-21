import { defineConfig } from "prisma/config";

// Prisma 7: connection URL lives here (not in schema.prisma).
// DATABASE_URL is loaded from the repo-root .env via `node --env-file` / tsx --env-file.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: process.env.DATABASE_URL ?? "" },
});
