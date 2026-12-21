import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

let _prisma: PrismaClient | undefined;

/** Lazily created so unit tests that never touch the DB don't need DATABASE_URL. */
export function getPrisma(): PrismaClient {
  if (!_prisma) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set");
    _prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  }
  return _prisma;
}

export type { PrismaClient };
