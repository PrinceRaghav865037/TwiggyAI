// Idempotent seed: `npm run db:seed` can be run any number of times.
// Strategy: upsert by the dataset's own primary keys (R001, D0001). Re-running
// updates dataset-owned columns and never creates duplicates. Runtime-owned
// columns (e.g. Dish.available) are NOT overwritten on update.

import { getPrisma } from "../db.js";
import { DEFAULT_DATA_DIR, loadDataset } from "./load.js";
import type { PrismaClient } from "../generated/prisma/client.js";

export interface SeedResult {
  restaurants: number;
  dishes: number;
}

const CHUNK = 250;

export async function seedDatabase(
  prisma: PrismaClient = getPrisma(),
  dataDir: string = DEFAULT_DATA_DIR,
): Promise<SeedResult> {
  const { restaurants, dishes } = loadDataset(dataDir);

  for (let i = 0; i < restaurants.length; i += CHUNK) {
    await prisma.$transaction(
      restaurants.slice(i, i + CHUNK).map((r) => {
        const { id, ...data } = r;
        return prisma.restaurant.upsert({ where: { id }, create: r, update: data });
      }),
    );
  }
  for (let i = 0; i < dishes.length; i += CHUNK) {
    await prisma.$transaction(
      dishes.slice(i, i + CHUNK).map((d) => {
        const { id, ...data } = d;
        return prisma.dish.upsert({ where: { id }, create: d, update: data });
      }),
    );
  }
  return { restaurants: restaurants.length, dishes: dishes.length };
}

// CLI entry: `npm run db:seed`
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop()!)) {
  const prisma = getPrisma();
  seedDatabase(prisma)
    .then(async (r) => {
      const [rc, dc] = await Promise.all([prisma.restaurant.count(), prisma.dish.count()]);
      console.log(`Seeded ${r.restaurants} restaurants, ${r.dishes} dishes. DB now holds ${rc} restaurants, ${dc} dishes.`);
    })
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
