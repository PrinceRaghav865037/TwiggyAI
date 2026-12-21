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

// Set-based upsert: ONE statement per table (INSERT ... ON CONFLICT (id) DO UPDATE)
// instead of one round trip per row. Over a remote DB (Supabase) 3,000 individual
// upserts exceed Prisma's transaction timeout; this takes a couple of round trips.
// Rows are passed as a single JSON parameter (never string-built SQL).
// Runtime-owned columns (Dish.available) are intentionally NOT in the UPDATE set.

export async function seedDatabase(
  prisma: PrismaClient = getPrisma(),
  dataDir: string = DEFAULT_DATA_DIR,
): Promise<SeedResult> {
  const { restaurants, dishes } = loadDataset(dataDir);
  const rJson = JSON.stringify(restaurants);
  const dJson = JSON.stringify(dishes);

  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`
        INSERT INTO "Restaurant" (id, name, city, cuisine, description, lat, lng, rating, "openHours", "isOpen", "priceBand")
        SELECT id, name, city, cuisine, description, lat, lng, rating, "openHours", "isOpen", "priceBand"
        FROM jsonb_to_recordset(${rJson}::jsonb) AS t(
          id text, name text, city text, cuisine text, description text, lat double precision,
          lng double precision, rating double precision, "openHours" text, "isOpen" boolean, "priceBand" integer)
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name, city = EXCLUDED.city, cuisine = EXCLUDED.cuisine,
          description = EXCLUDED.description, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
          rating = EXCLUDED.rating, "openHours" = EXCLUDED."openHours",
          "isOpen" = EXCLUDED."isOpen", "priceBand" = EXCLUDED."priceBand"`;

      await tx.$executeRaw`
        INSERT INTO "Dish" (id, "restaurantId", name, "vegType", "jainFriendly", "spiceLevel", allergens, price, "prepMinutes", rating)
        SELECT id, "restaurantId", name, "vegType"::"VegType", "jainFriendly", "spiceLevel", allergens, price, "prepMinutes", rating
        FROM jsonb_to_recordset(${dJson}::jsonb) AS t(
          id text, "restaurantId" text, name text, "vegType" text, "jainFriendly" boolean,
          "spiceLevel" integer, allergens text[], price integer, "prepMinutes" integer, rating double precision)
        ON CONFLICT (id) DO UPDATE SET
          "restaurantId" = EXCLUDED."restaurantId", name = EXCLUDED.name, "vegType" = EXCLUDED."vegType",
          "jainFriendly" = EXCLUDED."jainFriendly", "spiceLevel" = EXCLUDED."spiceLevel",
          allergens = EXCLUDED.allergens, price = EXCLUDED.price,
          "prepMinutes" = EXCLUDED."prepMinutes", rating = EXCLUDED.rating`;
    },
    { timeout: 120_000, maxWait: 30_000 },
  );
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
