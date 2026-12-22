import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

let _prisma: PrismaClient | undefined;

/** Lazily created so unit tests that never touch the DB don't need DATABASE_URL. */
export function getPrisma(): PrismaClient {
  if (!_prisma) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set");
    _prisma = new PrismaClient({
      adapter: new PrismaPg({
        connectionString,
        max: 10,
        // Supabase's pooler drops idle connections: recycle ours first so we never reuse a dead one.
        idleTimeoutMillis: 10_000,
        keepAlive: true,
        connectionTimeoutMillis: 15_000, // fail fast instead of hanging when the DB is unreachable
        query_timeout: 25_000, // client-side cap so one stuck query can't hang a request forever
      }),
    });
  }
  return _prisma;
}

/**
 * Interactive transactions default to a 5 s limit, which a remote database can exceed under
 * normal latency (observed: 7.9 s). Be explicit: wait up to 10 s for a connection, run up to 30 s.
 */
export const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

export type { PrismaClient };
