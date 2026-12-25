// After a removal or a clear, the cart response must keep reporting the limit that applies (the customer's stated
// ₹250 over the ₹400 profile budget), not silently fall back to the profile budget.
//
// DB-free by design: the Prisma client is replaced with a small in-memory stand-in at the db module boundary, so
// these tests exercise the real cart service code (viewCart / addToCart / removeFromCart / clearCart) but NOT a real
// database. They prove the limit is passed through; they do not prove SQL behaviour.
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ db: null as any }));
vi.mock("../src/db.js", () => ({ getPrisma: () => holder.db, TX_OPTIONS: {} }));

import { addToCart, clearCart, removeFromCart, viewCart } from "../src/services/cart.js";

const user = { id: "u1", email: "a@b.co", name: "Asha", city: "Pune" as const, diet: "veg" as const, allergens: [] as string[], defaultBudget: 400 };

const restaurant = { id: "R001", name: "Spice Route", city: "Pune", isOpen: true, openHours: "09:00-23:00" };
const dish = (id: string, price: number) => ({ id, name: `Dish ${id}`, price, restaurantId: "R001", available: true, vegType: "veg", jainFriendly: true, allergens: [] as string[], spiceLevel: 1, prepMinutes: 10, restaurant });

/** In-memory stand-in for the few Prisma calls the cart service makes. */
function makeDb(lines: { id: string; price: number; qty: number }[]) {
  const cart: any = { id: "c1", userId: "u1", restaurantId: "R001", version: 1 };
  const rows: any[] = lines.map((l, i) => ({ id: `row${i}`, cartId: "c1", dishId: l.id, quantity: l.qty, dish: dish(l.id, l.price) }));
  const tx = {
    cart: {
      upsert: async () => cart, findUnique: async () => cart,
      update: async ({ data }: any) => { if ("restaurantId" in data) cart.restaurantId = data.restaurantId; if (data.version) cart.version += 1; return cart; },
    },
    cartItem: {
      findMany: async () => rows.map((r) => ({ ...r })),
      delete: async ({ where }: any) => { rows.splice(rows.findIndex((r) => r.id === where.id), 1); },
      deleteMany: async () => { rows.length = 0; },
    },
    restaurant: { findUnique: async () => restaurant },
    orderConfirmation: { updateMany: async () => ({ count: 0 }) },
    dish: { findUnique: async ({ where }: any) => rows.map((r) => r.dish).find((d) => d.id === where.id) ?? null },
  };
  return { ...tx, $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
}

// A ₹50 dish and a ₹230 dish. Removing the cheap one leaves ₹230 of food:
// 230 + ₹25 delivery + 5% GST (11.5, rounded to ₹12) = ₹267 -> over a stated ₹250, but under the ₹400 profile budget.
const twoItems = () => [{ id: "D0001", price: 50, qty: 1 }, { id: "D0002", price: 230, qty: 1 }];

describe("removal keeps reporting the stricter stated limit", () => {
  beforeEach(() => { holder.db = makeDb(twoItems()); });

  it("removeFromCart with a stated limit: budget is the stated ₹250 and the cart is over it by ₹17", async () => {
    const r = await removeFromCart(user, "D0001", 250);
    expect(r.items.map((i) => i.dish_id)).toEqual(["D0002"]);
    expect(r.totals.total).toBe(267);
    expect(r.budget).toEqual({ budget: 250, over_budget: true, over_by: 17, high_value: false, source: "stated" });
  });

  it("the same removal through add_to_cart (quantity 0), as the agent and MCP clients do it", async () => {
    const r = await addToCart(user, { dish_id: "D0001", quantity: 0, mode: "set", max_total: 250 });
    expect(r.budget).toEqual({ budget: 250, over_budget: true, over_by: 17, high_value: false, source: "stated" });
  });

  it("without a stated limit the profile budget is reported, as before", async () => {
    const r = await removeFromCart(user, "D0001");
    expect(r.budget).toEqual({ budget: 400, over_budget: false, over_by: 0, high_value: false, source: "profile" });
  });

  it("a stated limit ABOVE the profile budget can never loosen it", async () => {
    const r = await removeFromCart(user, "D0001", 900);
    expect(r.budget.budget).toBe(400);
    expect(r.budget.source).toBe("profile");
  });

  it("removal is never blocked by the limit, even when the remainder is over it", async () => {
    await expect(removeFromCart(user, "D0001", 250)).resolves.toBeTruthy();
  });
});

describe("clear keeps reporting the stricter stated limit", () => {
  beforeEach(() => { holder.db = makeDb(twoItems()); });

  it("clearCart with a stated limit", async () => {
    const r = await clearCart(user, 250);
    expect(r.items).toEqual([]);
    expect(r.restaurant).toBeNull();
    expect(r.budget).toEqual({ budget: 250, over_budget: false, over_by: 0, high_value: false, source: "stated" });
  });
  it("clearCart without a limit reports the profile budget", async () => {
    const r = await clearCart(user);
    expect(r.budget).toEqual({ budget: 400, over_budget: false, over_by: 0, high_value: false, source: "profile" });
  });
});

describe("viewCart (the already-correct path) agrees with removal and clear", () => {
  it("reports the same effective budget for the same cart", async () => {
    holder.db = makeDb([{ id: "D0002", price: 230, qty: 1 }]);
    const v = await viewCart(user, holder.db, 250);
    expect(v.budget).toEqual({ budget: 250, over_budget: true, over_by: 17, high_value: false, source: "stated" });
  });
});
