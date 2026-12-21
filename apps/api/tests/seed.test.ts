import { afterAll, describe, expect, it } from "vitest";
import { getPrisma } from "../src/db.js";
import { seedDatabase } from "../src/seed/seed.js";

// Needs a real database. Skipped (and reported as skipped) when DATABASE_URL is unset.
describe.skipIf(!process.env.DATABASE_URL)("seed idempotency (real DB)", () => {
  afterAll(async () => { await getPrisma().$disconnect(); });
  it("running the seed 3 times yields identical counts and no duplicates", async () => {
    const p = getPrisma();
    await seedDatabase(p);
    const first = [await p.restaurant.count(), await p.dish.count()];
    await seedDatabase(p); await seedDatabase(p);
    const after = [await p.restaurant.count(), await p.dish.count()];
    expect(first).toEqual([120, 3000]);
    expect(after).toEqual(first);
    const r = await p.restaurant.findUniqueOrThrow({ where: { id: "R001" } });
    expect(r.name).toBe("Chaat Hub 1");
    const d = await p.dish.findUniqueOrThrow({ where: { id: "D0001" } });
    expect(d.price).toBe(343);
  });
  it("re-seed does not clobber runtime-owned Dish.available", async () => {
    const p = getPrisma();
    await p.dish.update({ where: { id: "D0001" }, data: { available: false } });
    await seedDatabase(p);
    expect((await p.dish.findUniqueOrThrow({ where: { id: "D0001" } })).available).toBe(false);
    await p.dish.update({ where: { id: "D0001" }, data: { available: true } });
  });
});
